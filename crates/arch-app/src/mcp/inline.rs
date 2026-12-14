use crate::fs_browser;
use crate::mcp::dsl_check::format_diagnostic_lines;
use arch_ir::{CommentsStore, DecisionValue, IssuesStore, WorkspaceIr, WorkspaceState};
use arch_runtime::{compute_all_view_metrics_with_issues, WorkspaceBundle};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

/// 单个内联 `.arch` 源文件大小上限（512 KiB）。
pub(crate) const MAX_INLINE_SOURCE_BYTES: usize = 512 * 1024;
/// `CallToolResult.structuredContent` 序列化字节上限（留足余量，严控在 Antigravity 1 MiB trajectory 限额内）。
const MAX_INLINE_STRUCTURED_BYTES: usize = 850 * 1024;
const DEFAULT_INLINE_HEIGHT: u32 = 540;
const MIN_INLINE_HEIGHT: u32 = 280;
const MAX_INLINE_HEIGHT: u32 = 780;

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InlineArgs {
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub file: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub view: Option<String>,
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub decisions: Option<BTreeMap<String, Value>>,
    #[serde(default)]
    pub height: Option<u32>,
    #[serde(default)]
    pub allow_errors: bool,
}

fn json_to_decision_value(v: &Value) -> Option<DecisionValue> {
    match v {
        Value::Bool(b) => Some(DecisionValue::Bool(*b)),
        Value::String(s) => Some(DecisionValue::String(s.clone())),
        Value::Array(arr) => Some(DecisionValue::List(
            arr.iter()
                .filter_map(|x| x.as_str().map(str::to_string))
                .collect(),
        )),
        _ => None,
    }
}

fn find_diagram_kind(ir: &WorkspaceIr, id: &str) -> Option<(&'static str, String)> {
    if let Some(d) = ir.graphs.iter().find(|d| d.id == id) {
        return Some(("graph", d.title.clone()));
    }
    if let Some(d) = ir.sequences.iter().find(|d| d.id == id) {
        return Some(("sequence", d.title.clone()));
    }
    if let Some(d) = ir.ers.iter().find(|d| d.id == id) {
        return Some(("er", d.title.clone()));
    }
    if let Some(d) = ir.timelines.iter().find(|d| d.id == id) {
        return Some(("timeline", d.title.clone()));
    }
    if let Some(d) = ir.tables.iter().find(|d| d.id == id) {
        return Some(("table", d.title.clone()));
    }
    if let Some(d) = ir.docs.iter().find(|d| d.id == id) {
        return Some(("doc", d.title.clone()));
    }
    if let Some(d) = ir.boards.iter().find(|d| d.id == id) {
        return Some(("board", d.title.clone()));
    }
    if let Some(d) = ir.uis.iter().find(|d| d.id == id) {
        return Some(("ui", d.title.clone()));
    }
    None
}

fn resolve_initial_diagram(
    ir: &WorkspaceIr,
    requested: Option<&str>,
) -> Option<(String, String, String)> {
    let req = requested.map(str::trim).filter(|s| !s.is_empty());
    if let Some(id) = req {
        if let Some(v) = ir.views.iter().find(|v| v.id == id)
            && let Some(p) = v.panels.first()
        {
            return Some((p.kind.clone(), p.target_id.clone(), v.title.clone()));
        }
        if let Some((kind, title)) = find_diagram_kind(ir, id) {
            return Some((kind.to_string(), id.to_string(), title));
        }
    }
    if let Some(v) = ir.views.first()
        && let Some(p) = v.panels.first()
    {
        return Some((p.kind.clone(), p.target_id.clone(), v.title.clone()));
    }
    if let Some(d) = ir.graphs.first() {
        return Some(("graph".to_string(), d.id.clone(), d.title.clone()));
    }
    if let Some(d) = ir.sequences.first() {
        return Some(("sequence".to_string(), d.id.clone(), d.title.clone()));
    }
    if let Some(d) = ir.ers.first() {
        return Some(("er".to_string(), d.id.clone(), d.title.clone()));
    }
    if let Some(d) = ir.timelines.first() {
        return Some(("timeline".to_string(), d.id.clone(), d.title.clone()));
    }
    if let Some(d) = ir.tables.first() {
        return Some(("table".to_string(), d.id.clone(), d.title.clone()));
    }
    if let Some(d) = ir.docs.first() {
        return Some(("doc".to_string(), d.id.clone(), d.title.clone()));
    }
    if let Some(d) = ir.boards.first() {
        return Some(("board".to_string(), d.id.clone(), d.title.clone()));
    }
    if let Some(d) = ir.uis.first() {
        return Some(("ui".to_string(), d.id.clone(), d.title.clone()));
    }
    None
}

pub(crate) fn collect_diagram_catalog(ir: &WorkspaceIr) -> Vec<String> {
    let mut out = Vec::new();
    for d in &ir.graphs {
        out.push(format!("`{}` (graph)", d.id));
    }
    for d in &ir.sequences {
        out.push(format!("`{}` (sequence)", d.id));
    }
    for d in &ir.ers {
        out.push(format!("`{}` (er)", d.id));
    }
    for d in &ir.timelines {
        out.push(format!("`{}` (timeline)", d.id));
    }
    for d in &ir.tables {
        out.push(format!("`{}` (table)", d.id));
    }
    for d in &ir.docs {
        out.push(format!("`{}` (doc)", d.id));
    }
    for d in &ir.boards {
        out.push(format!("`{}` (board)", d.id));
    }
    for d in &ir.uis {
        out.push(format!("`{}` (ui)", d.id));
    }
    out
}

/// 零落盘内存编译单份 ArchDSL 文本或单个 `.arch` 文件，输出自包含内联面板载荷。
pub fn build_inline_result(args: &InlineArgs) -> Result<(String, Value), String> {
    let raw_source = args.source.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let raw_file = args.file.as_deref().map(str::trim).filter(|s| !s.is_empty());

    let (source_text, rel_filename, virtual_ws_dir, source_file): (
        String,
        String,
        String,
        Option<String>,
    ) = if let Some(src) = raw_source {
        if src.len() > MAX_INLINE_SOURCE_BYTES {
            return Err(format!(
                "Inline ArchDSL source exceeds {} KiB limit; save it to a workspace and use arch_preview instead.",
                MAX_INLINE_SOURCE_BYTES / 1024
            ));
        }
        (
            args.source.clone().unwrap_or_default(),
            "inline.arch".to_string(),
            "inline://arch".to_string(),
            None,
        )
    } else if let Some(file_arg) = raw_file {
        let expanded = fs_browser::expand_tilde_path(file_arg);
        if !expanded.is_file() {
            return Err(format!("Arch file not found: '{}'", file_arg));
        }
        let canon = fs::canonicalize(&expanded).unwrap_or(expanded);
        let meta = fs::metadata(&canon)
            .map_err(|e| format!("Failed to stat '{}': {e}", canon.display()))?;
        if meta.len() as usize > MAX_INLINE_SOURCE_BYTES {
            return Err(format!(
                "File '{}' exceeds {} KiB inline limit; use arch_preview for large workspaces.",
                canon.display(),
                MAX_INLINE_SOURCE_BYTES / 1024
            ));
        }
        let content = fs::read_to_string(&canon)
            .map_err(|e| format!("Failed to read '{}': {e}", canon.display()))?;
        let fname = canon
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "inline.arch".to_string());
        let parent_dir = canon
            .parent()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|| "inline://arch".to_string());
        (content, fname, parent_dir, Some(canon.to_string_lossy().to_string()))
    } else {
        return Err("Provide either 'source' (raw ArchDSL text) or 'file' (path to a single .arch file).".to_string());
    };

    let mut ir = arch_compiler::compile_sources(
        &virtual_ws_dir,
        &[(rel_filename.clone(), source_text.clone())],
    );

    // 若 DSL 未显式声明 `workspace "..."`，优先使用调用方传入的 title 或文件名 stem
    let has_explicit_workspace_title = source_text.contains("workspace ");
    if !has_explicit_workspace_title {
        if let Some(custom_title) = args.title.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            ir.meta.title = custom_title.to_string();
        } else if let Some(stem) = Path::new(&rel_filename).file_stem().and_then(|s| s.to_str())
            && stem != "inline"
        {
            ir.meta.title = stem.to_string();
        } else {
            ir.meta.title = "Arch Inline Diagram".to_string();
        }
    }

    let mut decisions = ir.default_decision_map();
    let mut active_preset: Option<String> = None;
    let mut warning: Option<String> = None;

    if let Some(req_preset) = args.preset.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(p) = ir.presets.iter().find(|p| p.name == req_preset) {
            for (k, v) in &p.values {
                decisions.insert(k.clone(), v.clone());
            }
            active_preset = Some(p.name.clone());
        } else {
            warning = Some(format!("Preset '{req_preset}' not found in inline ArchDSL"));
        }
    }

    if let Some(overrides) = &args.decisions {
        for (k, raw_v) in overrides {
            if let Some(dv) = json_to_decision_value(raw_v) {
                decisions.insert(k.clone(), dv);
            }
        }
    }

    // 确认态决策保持锁定一致
    for d in &ir.decisions {
        if d.status == "confirmed"
            && let Some(val) = d.default_value.as_ref()
        {
            decisions.insert(d.id.clone(), val.clone());
        }
    }

    let state = WorkspaceState {
        decisions,
        active_preset,
        ..Default::default()
    };
    let comments = CommentsStore::default();
    let issues = IssuesStore::default();
    let metrics = compute_all_view_metrics_with_issues(&ir, &state.decisions, &issues);

    let initial = resolve_initial_diagram(&ir, args.view.as_deref());
    let errors_count = ir.diagnostics.iter().filter(|d| d.severity == "error").count();
    let warnings_count = ir.diagnostics.iter().filter(|d| d.severity == "warning").count();

    // 默认 fail-closed：编译出错或无可渲染图谱时拒绝返回渲染载荷，避免宿主在对话中挂载废卡片
    if !args.allow_errors {
        if errors_count > 0 {
            let mut lines = vec![format!(
                "ArchDSL compilation failed with {} error(s) ({} warning(s)); inline render aborted to avoid showing a broken card. Fix the errors (call `arch_dsl` / `arch_check` first) or pass `allowErrors: true` to force preview:",
                errors_count, warnings_count
            )];
            lines.extend(format_diagnostic_lines(&ir.diagnostics, true, 20));
            return Err(lines.join("\n"));
        }
        if initial.is_none() {
            return Err(
                "No renderable diagram found in inline ArchDSL (expected at least one graph, sequence, er, timeline, table, doc, board, or ui block). Call `arch_dsl` to inspect syntax or pass `allowErrors: true` to force preview."
                    .to_string(),
            );
        }
    }

    let height = args
        .height
        .unwrap_or(DEFAULT_INLINE_HEIGHT)
        .clamp(MIN_INLINE_HEIGHT, MAX_INLINE_HEIGHT);

    let catalog = collect_diagram_catalog(&ir);
    let mut md_lines = vec![format!("### Arch Inline: {}", ir.meta.title)];
    if let Some(sf) = &source_file {
        md_lines.push(format!("- **File**: `{sf}`"));
    }
    if let Some((kind, id, title)) = &initial {
        md_lines.push(format!("- **Diagram**: {title} (`{id}` · {kind})"));
    }
    if catalog.len() > 1 {
        md_lines.push(format!("- **Diagrams**: {}", catalog.join(", ")));
    }
    if let Some(warn) = &warning {
        md_lines.push(format!("- **Warning**: {warn}"));
    }
    md_lines.push(format!(
        "- **Diagnostics**: {} errors, {} warnings",
        errors_count, warnings_count
    ));
    if errors_count > 0 {
        for d in ir.diagnostics.iter().filter(|d| d.severity == "error").take(12) {
            md_lines.push(format!("  - `{}:{}:{}`: {}", d.file, d.line, d.col, d.message));
        }
    }

    let bundle = WorkspaceBundle {
        ir,
        state,
        comments,
        issues,
        metrics,
    };

    let mut structured = json!({
        "schemaVersion": 1,
        "mode": "inline",
        "filename": rel_filename,
        "source": source_text,
        "sourceFile": source_file,
        "height": height,
        "initialDiagramKind": initial.as_ref().map(|(k, _, _)| k.as_str()),
        "initialDiagramId": initial.as_ref().map(|(_, id, _)| id.as_str()),
        "warning": warning,
        "bundle": bundle,
    });

    // 确保整体载荷严格控制在 trajectory 1 MiB 上限以内
    let mut approx_size = serde_json::to_vec(&structured).map(|v| v.len()).unwrap_or(0);
    if approx_size > MAX_INLINE_STRUCTURED_BYTES {
        if let Some(obj) = structured.as_object_mut() {
            obj.remove("source");
        }
        approx_size = serde_json::to_vec(&structured).map(|v| v.len()).unwrap_or(0);
        if approx_size > MAX_INLINE_STRUCTURED_BYTES {
            return Err(format!(
                "Compiled inline diagram payload ({} KiB) exceeds inline trajectory budget ({} KiB). Save to a workspace directory and use arch_preview instead.",
                approx_size / 1024,
                MAX_INLINE_STRUCTURED_BYTES / 1024
            ));
        }
    }

    Ok((md_lines.join("\n"), structured))
}
