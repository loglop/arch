use crate::fs_browser;
use arch_ir::{DecisionValue, WorkspaceIr};
use arch_runtime::{
    effective_board_issues, enrich_comments, load_registry, load_workspace_bundle,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewArgs {
    #[serde(default)]
    pub workspace: Option<String>,
    #[serde(default)]
    pub view: Option<String>,
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub decisions: Option<BTreeMap<String, Value>>,
}

#[derive(Debug, Clone)]
pub struct WorkspaceListEntry {
    pub path: String,
    pub title: String,
    pub last_opened_at: String,
    pub exists: bool,
    pub active: bool,
}

impl WorkspaceListEntry {
    pub fn to_json(&self) -> Value {
        json!({
            "path": self.path,
            "title": self.title,
            "lastOpenedAt": self.last_opened_at,
            "exists": self.exists,
            "active": self.active,
        })
    }
}

pub fn collect_registered_workspaces(
    data_dir: &Path,
    default_workspace: Option<&Path>,
) -> Vec<WorkspaceListEntry> {
    let reg = load_registry(data_dir);
    let mut seen = HashSet::new();
    let mut items = Vec::new();

    if let Some(def) = default_workspace
        && def.is_dir()
    {
        let canon = fs::canonicalize(def).unwrap_or_else(|_| def.to_path_buf());
        let p = canon.to_string_lossy().to_string();
        let existing = reg.recent.iter().find(|r| r.path == p);
        let title = existing
            .map(|r| r.title.clone())
            .unwrap_or_else(|| {
                canon
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| p.clone())
            });
        let last_opened = existing
            .map(|r| r.last_opened_at.clone())
            .unwrap_or_default();
        seen.insert(p.clone());
        items.push(WorkspaceListEntry {
            path: p,
            title,
            last_opened_at: last_opened,
            exists: true,
            active: true,
        });
    }

    for r in &reg.recent {
        if seen.contains(&r.path) {
            continue;
        }
        seen.insert(r.path.clone());
        let exists = Path::new(&r.path).is_dir();
        let is_active = default_workspace.is_none()
            && reg.active.as_deref() == Some(r.path.as_str());
        items.push(WorkspaceListEntry {
            path: r.path.clone(),
            title: r.title.clone(),
            last_opened_at: r.last_opened_at.clone(),
            exists,
            active: is_active,
        });
    }

    if let Some(active_path) = reg.active.as_ref()
        && !seen.contains(active_path)
    {
        let exists = Path::new(active_path).is_dir();
        let title = Path::new(active_path)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| active_path.clone());
        items.insert(
            0,
            WorkspaceListEntry {
                path: active_path.clone(),
                title,
                last_opened_at: String::new(),
                exists,
                active: default_workspace.is_none(),
            },
        );
    }

    items
}

pub fn resolve_workspace_dir(
    data_dir: &Path,
    default_workspace: Option<&Path>,
    requested: Option<&str>,
) -> Result<Option<PathBuf>, String> {
    let entries = collect_registered_workspaces(data_dir, default_workspace);
    let raw = requested.map(str::trim).unwrap_or("");
    if raw.is_empty() {
        if let Some(def) = default_workspace
            && def.is_dir()
        {
            return Ok(Some(fs::canonicalize(def).unwrap_or_else(|_| def.to_path_buf())));
        }
        if let Some(act) = entries.iter().find(|e| e.active && e.exists) {
            return Ok(Some(PathBuf::from(&act.path)));
        }
        if let Some(first) = entries.iter().find(|e| e.exists) {
            return Ok(Some(PathBuf::from(&first.path)));
        }
        return Ok(None);
    }

    let expanded = fs_browser::expand_tilde_path(raw);
    if expanded.is_dir() {
        return Ok(Some(fs::canonicalize(&expanded).unwrap_or(expanded)));
    }
    if expanded.is_file()
        && let Some(parent) = expanded.parent()
        && parent.is_dir()
    {
        return Ok(Some(fs::canonicalize(parent).unwrap_or_else(|_| parent.to_path_buf())));
    }

    let needle = raw.to_ascii_lowercase();
    if let Some(found) = entries.iter().find(|e| {
        e.exists
            && (e.path.eq_ignore_ascii_case(raw)
                || e.title.eq_ignore_ascii_case(raw)
                || Path::new(&e.path)
                    .file_name()
                    .is_some_and(|n| n.to_string_lossy().eq_ignore_ascii_case(raw)))
    }) {
        return Ok(Some(PathBuf::from(&found.path)));
    }

    let partial: Vec<&WorkspaceListEntry> = entries
        .iter()
        .filter(|e| {
            e.exists
                && (e.title.to_ascii_lowercase().contains(&needle)
                    || e.path.to_ascii_lowercase().contains(&needle))
        })
        .collect();
    if partial.len() == 1 {
        return Ok(Some(PathBuf::from(&partial[0].path)));
    }
    if partial.len() > 1 {
        let names: Vec<String> = partial
            .iter()
            .map(|e| format!("{} ({})", e.title, e.path))
            .collect();
        return Err(format!(
            "Ambiguous workspace '{}'. Matches: {}",
            raw,
            names.join(", ")
        ));
    }

    Err(format!(
        "Workspace '{}' not found as a directory or registered workspace.",
        raw
    ))
}

pub fn build_studio_url(workspace_path: &str, view_id: Option<&str>) -> String {
    let base = std::env::var("ARCH_STUDIO_BASE_URL")
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "https://arch.localhost".to_string());
    let mut qs = vec![format!("workspace={}", percent_encode(workspace_path))];
    if let Some(v) = view_id
        && !v.trim().is_empty()
    {
        qs.push(format!("view={}", percent_encode(v.trim())));
    }
    format!("{base}/?{}", qs.join("&"))
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~' | b'/') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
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

struct ResolvedTarget {
    view_id: Option<String>,
    diagram_kind: Option<String>,
    diagram_id: Option<String>,
    title: String,
}

fn resolve_initial_target(ir: &WorkspaceIr, requested: Option<&str>) -> Option<ResolvedTarget> {
    let req = requested.map(str::trim).filter(|s| !s.is_empty());
    if let Some(id) = req {
        if let Some(v) = ir.views.iter().find(|v| v.id == id) {
            let primary = v.panels.first();
            return Some(ResolvedTarget {
                view_id: Some(v.id.clone()),
                diagram_kind: primary.map(|p| p.kind.clone()),
                diagram_id: primary.map(|p| p.target_id.clone()),
                title: v.title.clone(),
            });
        }
        if let Some((kind, title)) = find_diagram_kind(ir, id) {
            return Some(ResolvedTarget {
                view_id: None,
                diagram_kind: Some(kind.to_string()),
                diagram_id: Some(id.to_string()),
                title,
            });
        }
    }

    if let Some(v) = ir.views.first() {
        let primary = v.panels.first();
        return Some(ResolvedTarget {
            view_id: Some(v.id.clone()),
            diagram_kind: primary.map(|p| p.kind.clone()),
            diagram_id: primary.map(|p| p.target_id.clone()),
            title: v.title.clone(),
        });
    }

    let first_diag = ir
        .graphs
        .first()
        .map(|d| ("graph", d.id.as_str(), d.title.as_str()))
        .or_else(|| ir.sequences.first().map(|d| ("sequence", d.id.as_str(), d.title.as_str())))
        .or_else(|| ir.ers.first().map(|d| ("er", d.id.as_str(), d.title.as_str())))
        .or_else(|| ir.timelines.first().map(|d| ("timeline", d.id.as_str(), d.title.as_str())))
        .or_else(|| ir.tables.first().map(|d| ("table", d.id.as_str(), d.title.as_str())))
        .or_else(|| ir.docs.first().map(|d| ("doc", d.id.as_str(), d.title.as_str())))
        .or_else(|| ir.boards.first().map(|d| ("board", d.id.as_str(), d.title.as_str())))
        .or_else(|| ir.uis.first().map(|d| ("ui", d.id.as_str(), d.title.as_str())));

    first_diag.map(|(kind, id, title)| ResolvedTarget {
        view_id: None,
        diagram_kind: Some(kind.to_string()),
        diagram_id: Some(id.to_string()),
        title: title.to_string(),
    })
}

fn collect_view_summary(ir: &WorkspaceIr) -> Vec<String> {
    let mut out = Vec::new();
    for v in &ir.views {
        out.push(format!("`{}` (view)", v.id));
    }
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

/// 编译并构建轻量级 `arch_preview` 返回（供模型阅读的精简 Markdown + 给 `ui/` MCP 模式的初始定位载荷，严控在 trajectory 1 MiB 限额内）。
pub fn build_preview_result(
    data_dir: &Path,
    default_workspace: Option<&Path>,
    args: &PreviewArgs,
    has_ui: bool,
) -> (String, Value) {
    let workspaces = collect_registered_workspaces(data_dir, default_workspace);
    let workspaces_json: Vec<Value> = workspaces.iter().map(WorkspaceListEntry::to_json).collect();
    let studio_base = std::env::var("ARCH_STUDIO_BASE_URL")
        .ok()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "https://arch.localhost".to_string());

    let ws_dir = match resolve_workspace_dir(data_dir, default_workspace, args.workspace.as_deref())
    {
        Ok(Some(dir)) => dir,
        Ok(None) => {
            let md = format!(
                "No ArchDSL workspace is registered yet.\n\nPass `workspace` (a directory containing `.arch` files) to `arch_preview`, or open a workspace in Arch Studio ({studio_base}/)."
            );
            return (
                md,
                json!({
                    "schemaVersion": 2,
                    "hasUi": has_ui,
                    "empty": true,
                    "workspaces": workspaces_json,
                    "studioUrl": format!("{studio_base}/"),
                }),
            );
        }
        Err(msg) => {
            let md = format!("Arch preview error: {msg}");
            return (
                md,
                json!({
                    "schemaVersion": 2,
                    "hasUi": has_ui,
                    "empty": true,
                    "error": msg,
                    "workspaces": workspaces_json,
                    "studioUrl": format!("{studio_base}/"),
                }),
            );
        }
    };

    let bundle = match load_workspace_bundle(&ws_dir) {
        Ok(b) => b,
        Err(e) => {
            let msg = format!("Failed to compile workspace '{}': {e}", ws_dir.display());
            return (
                msg.clone(),
                json!({
                    "schemaVersion": 2,
                    "hasUi": has_ui,
                    "empty": true,
                    "error": msg,
                    "workspaces": workspaces_json,
                    "studioUrl": format!("{studio_base}/"),
                }),
            );
        }
    };

    let mut effective_decisions = bundle.state.decisions.clone();
    let mut active_preset = bundle.state.active_preset.clone();
    let mut preset_warning: Option<String> = None;

    if let Some(req_preset) = args
        .preset
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Some(p) = bundle.ir.presets.iter().find(|p| p.name == req_preset) {
            for (k, v) in &p.values {
                effective_decisions.insert(k.clone(), v.clone());
            }
            active_preset = Some(p.name.clone());
        } else {
            preset_warning = Some(format!("Preset '{req_preset}' not found in workspace"));
        }
    }

    let mut decision_overrides = BTreeMap::<String, DecisionValue>::new();
    if let Some(overrides) = &args.decisions {
        for (k, raw_v) in overrides {
            if let Some(dv) = json_to_decision_value(raw_v) {
                effective_decisions.insert(k.clone(), dv.clone());
                decision_overrides.insert(k.clone(), dv);
            }
        }
    }

    let target = resolve_initial_target(&bundle.ir, args.view.as_deref());
    let open_comments = enrich_comments(&bundle.ir, &bundle.comments, true);
    let open_comments_count = open_comments.len();

    let mut open_issues_count = 0usize;
    for bd in &bundle.ir.boards {
        for it in effective_board_issues(bd, &bundle.issues, &effective_decisions) {
            let term = bd
                .columns
                .iter()
                .find(|c| c.id == it.column)
                .is_some_and(|c| c.terminal);
            if !term {
                open_issues_count += 1;
            }
        }
    }

    let errors_count = bundle
        .ir
        .diagnostics
        .iter()
        .filter(|d| d.severity == "error")
        .count();
    let warnings_count = bundle
        .ir
        .diagnostics
        .iter()
        .filter(|d| d.severity == "warning")
        .count();

    let ws_path_str = ws_dir.to_string_lossy().to_string();
    let studio_url = build_studio_url(
        &ws_path_str,
        target
            .as_ref()
            .and_then(|t| t.diagram_id.as_deref().or(t.view_id.as_deref())),
    );

    let mut md_lines = vec![format!(
        "### Arch Preview: {} (`{}`)",
        bundle.ir.meta.title, ws_path_str
    )];
    if let Some(sel) = &target {
        let label_id = sel
            .diagram_id
            .as_deref()
            .or(sel.view_id.as_deref())
            .unwrap_or("default");
        let kind = sel.diagram_kind.as_deref().unwrap_or("view");
        md_lines.push(format!(
            "- **Active View**: {} (`{}` · {})",
            sel.title, label_id, kind
        ));
    }
    if let Some(preset) = &active_preset {
        md_lines.push(format!("- **Preset**: {preset}"));
    }
    if let Some(warn) = &preset_warning {
        md_lines.push(format!("- **Warning**: {warn}"));
    }
    md_lines.push(format!(
        "- **Status**: {} errors, {} warnings · {} open comments · {} open issues",
        errors_count, warnings_count, open_comments_count, open_issues_count
    ));
    md_lines.push(format!("- **Arch Studio**: {studio_url}"));

    if !has_ui {
        if !bundle.ir.decisions.is_empty() {
            let dec_summary: Vec<String> = bundle
                .ir
                .decisions
                .iter()
                .map(|d| {
                    let val = effective_decisions
                        .get(&d.id)
                        .and_then(|v| serde_json::to_string(v).ok())
                        .unwrap_or_else(|| "unset".to_string());
                    format!("`{}`={val}", d.id)
                })
                .collect();
            md_lines.push(format!("- **Decisions**: {}", dec_summary.join(", ")));
        }
        let summary_views = collect_view_summary(&bundle.ir);
        if !summary_views.is_empty() {
            md_lines.push(format!(
                "- **Available Views**: {}",
                summary_views.into_iter().take(12).collect::<Vec<_>>().join(", ")
            ));
        }
    }

    let structured = json!({
        "schemaVersion": 2,
        "hasUi": has_ui,
        "empty": false,
        "warning": preset_warning,
        "workspace": {
            "path": ws_path_str,
            "title": bundle.ir.meta.title,
            "hash": bundle.ir.hash,
        },
        "initialView": target.as_ref().and_then(|t| t.view_id.clone()),
        "initialDiagramKind": target.as_ref().and_then(|t| t.diagram_kind.clone()),
        "initialDiagramId": target.as_ref().and_then(|t| t.diagram_id.clone()),
        "initialPreset": args.preset.as_deref().map(str::trim).filter(|s| !s.is_empty()),
        "decisionOverrides": decision_overrides,
        "studioUrl": studio_url,
        "revision": bundle.ir.hash,
        "counts": {
            "errors": errors_count,
            "warnings": warnings_count,
            "openComments": open_comments_count,
            "openIssues": open_issues_count,
        },
    });

    (md_lines.join("\n"), structured)
}
