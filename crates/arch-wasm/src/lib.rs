use arch_ir::{
    CommentEntry, CommentsStore, DecisionValue, IssueEntry, IssuesStore, WorkspaceIr,
    WorkspaceState,
};
use arch_runtime::{
    build_export_bundle_with_issues, export_markdown_with_issues, export_zip_bytes, sanitize_slug,
    ExportOptions,
};
use base64::Engine as _;
use serde::Deserialize;
use serde_json::json;
use std::collections::BTreeMap;
use wasm_bindgen::prelude::*;

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ZipExportOptsInput {
    #[serde(default = "default_true")]
    include_svg: bool,
    #[serde(default)]
    preset: Option<String>,
}

fn default_true() -> bool {
    true
}

fn error_json(msg: impl Into<String>) -> String {
    json!({ "error": msg.into() }).to_string()
}

fn parse_state_decisions(
    ir: &WorkspaceIr,
    state_json: &str,
) -> Result<(BTreeMap<String, DecisionValue>, Option<String>), String> {
    let trimmed = state_json.trim();
    if trimmed.is_empty() || trimmed == "null" || trimmed == "{}" {
        return Ok((ir.default_decision_map(), None));
    }

    let raw: serde_json::Value =
        serde_json::from_str(trimmed).map_err(|e| format!("Invalid state_json: {e}"))?;

    let (mut decisions, active_preset) = if raw.get("decisions").is_some() {
        let st: WorkspaceState =
            serde_json::from_value(raw).map_err(|e| format!("Invalid WorkspaceState: {e}"))?;
        (st.decisions, st.active_preset)
    } else if raw.is_object() {
        let map: BTreeMap<String, DecisionValue> =
            serde_json::from_value(raw).map_err(|e| format!("Invalid decisions map: {e}"))?;
        (map, None)
    } else {
        return Err("state_json must be a WorkspaceState or decisions object".to_string());
    };

    // Fill any missing decision keys with defaults so exports are always complete.
    for (k, v) in ir.default_decision_map() {
        decisions.entry(k).or_insert(v);
    }

    Ok((decisions, active_preset))
}

fn parse_comments_store(comments_json: &str) -> Result<CommentsStore, String> {
    let trimmed = comments_json.trim();
    if trimmed.is_empty() || trimmed == "null" || trimmed == "{}" || trimmed == "[]" {
        return Ok(CommentsStore::default());
    }
    let raw: serde_json::Value =
        serde_json::from_str(trimmed).map_err(|e| format!("Invalid comments_json: {e}"))?;
    if raw.is_array() {
        let comments: Vec<CommentEntry> =
            serde_json::from_value(raw).map_err(|e| format!("Invalid comments array: {e}"))?;
        Ok(CommentsStore {
            comments,
            ..Default::default()
        })
    } else {
        serde_json::from_value(raw).map_err(|e| format!("Invalid CommentsStore: {e}"))
    }
}

fn parse_issues_store(issues_json: Option<&str>) -> Result<IssuesStore, String> {
    let Some(raw_str) = issues_json else {
        return Ok(IssuesStore::default());
    };
    let trimmed = raw_str.trim();
    if trimmed.is_empty() || trimmed == "null" || trimmed == "{}" || trimmed == "[]" {
        return Ok(IssuesStore::default());
    }
    let raw: serde_json::Value =
        serde_json::from_str(trimmed).map_err(|e| format!("Invalid issues_json: {e}"))?;
    if raw.is_array() {
        let issues: Vec<IssueEntry> =
            serde_json::from_value(raw).map_err(|e| format!("Invalid issues array: {e}"))?;
        Ok(IssuesStore {
            issues,
            ..Default::default()
        })
    } else {
        serde_json::from_value(raw).map_err(|e| format!("Invalid IssuesStore: {e}"))
    }
}

/// Compile an in-memory ArchDSL workspace (`files_json` is a JSON array of `[rel_path, content]`)
/// and return the serialized `WorkspaceIr` JSON.
#[wasm_bindgen]
pub fn compile_workspace_json(workspace_name: &str, files_json: &str) -> String {
    let mut files: Vec<(String, String)> = match serde_json::from_str(files_json) {
        Ok(v) => v,
        Err(e) => return error_json(format!("Invalid files_json: {e}")),
    };

    files.sort_by(|a, b| {
        let a_ws = a.0 == "workspace.arch";
        let b_ws = b.0 == "workspace.arch";
        b_ws.cmp(&a_ws).then_with(|| a.0.cmp(&b.0))
    });

    let ir = arch_compiler::compile_sources(workspace_name, &files);
    serde_json::to_string(&ir).unwrap_or_else(|e| error_json(format!("Failed serializing IR: {e}")))
}

/// Export the active decision state of a compiled `WorkspaceIr` as a single standard Markdown file.
/// Returns `{"filename": "...", "markdown": "..."}`.
#[wasm_bindgen]
pub fn export_markdown_json(
    ir_json: &str,
    state_json: &str,
    comments_json: &str,
    issues_json: Option<String>,
) -> String {
    let ir: WorkspaceIr = match serde_json::from_str(ir_json) {
        Ok(v) => v,
        Err(e) => return error_json(format!("Invalid ir_json: {e}")),
    };
    let (decisions, _) = match parse_state_decisions(&ir, state_json) {
        Ok(v) => v,
        Err(e) => return error_json(e),
    };
    let comments = match parse_comments_store(comments_json) {
        Ok(v) => v,
        Err(e) => return error_json(e),
    };
    let issues = match parse_issues_store(issues_json.as_deref()) {
        Ok(v) => v,
        Err(e) => return error_json(e),
    };

    let markdown = export_markdown_with_issues(&ir, &decisions, &comments, &issues);
    let filename = format!("{}.md", sanitize_slug(&ir.meta.title));
    json!({
        "filename": filename,
        "markdown": markdown,
    })
    .to_string()
}

/// Export a complete offline ZIP bundle (GFM Markdown tree + static SVGs + zero-dependency HTML shell).
/// `opts_json` accepts `{"includeSvg": true, "preset": "..."}`.
/// Returns `{"filename", "base64", "docCount", "svgCount", "totalFiles", "fallbackDiagrams"}`.
#[wasm_bindgen]
pub fn export_zip_json(
    ir_json: &str,
    state_json: &str,
    comments_json: &str,
    opts_json: &str,
    issues_json: Option<String>,
) -> String {
    let ir: WorkspaceIr = match serde_json::from_str(ir_json) {
        Ok(v) => v,
        Err(e) => return error_json(format!("Invalid ir_json: {e}")),
    };
    let (mut decisions, mut preset_name) = match parse_state_decisions(&ir, state_json) {
        Ok(v) => v,
        Err(e) => return error_json(e),
    };
    let comments = match parse_comments_store(comments_json) {
        Ok(v) => v,
        Err(e) => return error_json(e),
    };
    let issues = match parse_issues_store(issues_json.as_deref()) {
        Ok(v) => v,
        Err(e) => return error_json(e),
    };
    let opts_in: ZipExportOptsInput = if opts_json.trim().is_empty() {
        ZipExportOptsInput::default()
    } else {
        match serde_json::from_str(opts_json) {
            Ok(v) => v,
            Err(e) => return error_json(format!("Invalid opts_json: {e}")),
        }
    };

    if let Some(pname) = opts_in.preset.as_deref() {
        if let Some(p) = ir.presets.iter().find(|p| p.name == pname) {
            for (k, v) in &p.values {
                decisions.insert(k.clone(), v.clone());
            }
            preset_name = Some(p.name.clone());
        } else {
            return error_json(format!("Preset '{pname}' not found"));
        }
    }

    let export_opts = ExportOptions {
        include_svg: opts_in.include_svg,
        include_html_shell: true,
        include_comments: true,
        preset_name,
    };
    let bundle = build_export_bundle_with_issues(&ir, &decisions, &comments, &issues, &export_opts);
    match export_zip_bytes(&bundle) {
        Ok(bytes) => {
            let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
            json!({
                "filename": bundle.zip_filename,
                "base64": encoded,
                "docCount": bundle.stats.doc_count,
                "svgCount": bundle.stats.svg_count,
                "totalFiles": bundle.stats.total_files,
                "fallbackDiagrams": bundle.stats.fallback_diagrams,
            })
            .to_string()
        }
        Err(e) => error_json(format!("Failed generating ZIP archive: {e}")),
    }
}

/// Generate the starter workspace files as a JSON array of `[rel_path, content]`,
/// matching `arch_assets::scaffold_starter_workspace`.
#[wasm_bindgen]
pub fn scaffold_starter_files_json(title: &str) -> String {
    let files = arch_ir::starter_workspace_files(title);
    serde_json::to_string(&files)
        .unwrap_or_else(|e| error_json(format!("Failed serializing starter files: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wasm_pipeline_scaffolds_compiles_and_exports_md_and_zip() {
        let files_json = scaffold_starter_files_json("Order Studio");
        let files: Vec<(String, String)> = serde_json::from_str(&files_json).unwrap();
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].0, "workspace.arch");

        let ir_json = compile_workspace_json("order-studio", &files_json);
        let ir: WorkspaceIr = serde_json::from_str(&ir_json).unwrap();
        assert!(!ir.has_errors(), "diagnostics: {:?}", ir.diagnostics);
        assert_eq!(ir.meta.title, "Order Studio");

        let state_json = json!({
            "decisions": { "mode": "full_rebuild" },
            "activePreset": null,
            "activeView": "main"
        })
        .to_string();

        let md_resp_str = export_markdown_json(&ir_json, &state_json, "{}", None);
        let md_resp: serde_json::Value = serde_json::from_str(&md_resp_str).unwrap();
        assert_eq!(md_resp["filename"], "Order-Studio.md");
        assert!(md_resp["markdown"].as_str().unwrap().contains("Order Studio"));

        let zip_resp_str = export_zip_json(
            &ir_json,
            &state_json,
            "{}",
            r#"{"includeSvg":true}"#,
            Some("{}".to_string()),
        );
        let zip_resp: serde_json::Value = serde_json::from_str(&zip_resp_str).unwrap();
        assert!(zip_resp.get("error").is_none(), "zip error: {zip_resp}");
        assert_eq!(zip_resp["filename"], "Order-Studio-export.zip");
        assert!(zip_resp["docCount"].as_u64().unwrap() >= 2);
        assert!(zip_resp["svgCount"].as_u64().unwrap() >= 1);
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(zip_resp["base64"].as_str().unwrap())
            .unwrap();
        assert!(decoded.starts_with(b"PK\x03\x04"), "must be valid PKZIP header");
    }
}
