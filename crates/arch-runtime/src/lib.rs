pub mod export;

#[cfg(feature = "fs")]
pub use export::write_export_dir;
pub use export::{
    build_export_bundle, export_zip_bytes, sanitize_slug, ExportBundle, ExportFile, ExportNavGroup,
    ExportNavItem, ExportOptions, ExportStats,
};

#[cfg(feature = "fs")]
use anyhow::{Context, Result};
#[cfg(feature = "fs")]
use arch_compiler::compile_workspace_dir;
#[cfg(feature = "fs")]
use arch_ir::CommentResolution;
use arch_ir::{
    CommentEntry, CommentTarget, CommentsStore, DecisionValue, MetricSpecIr, SourceSpan,
    WorkspaceIr, WorkspaceState,
};
#[cfg(feature = "fs")]
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
#[cfg(feature = "fs")]
use std::fs;
#[cfg(feature = "fs")]
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRegistry {
    #[serde(default)]
    pub active: Option<String>,
    #[serde(default)]
    pub recent: Vec<RecentWorkspace>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentWorkspace {
    pub path: String,
    pub title: String,
    pub last_opened_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComputedMetric {
    pub label: String,
    pub value: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnrichedComment {
    #[serde(flatten)]
    pub entry: CommentEntry,
    #[serde(default)]
    pub source_span: Option<SourceSpan>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceBundle {
    pub ir: WorkspaceIr,
    pub state: WorkspaceState,
    pub comments: CommentsStore,
    pub metrics: BTreeMap<String, Vec<ComputedMetric>>,
}

#[cfg(feature = "fs")]
pub fn default_data_dir() -> PathBuf {
    if let Ok(d) = std::env::var("ARCH_DATA_DIR")
        && !d.trim().is_empty()
    {
        return PathBuf::from(d);
    }
    let home = std::env::var("HOME").unwrap_or_else(|_| ".".into());
    PathBuf::from(home).join(".arch")
}

#[cfg(feature = "fs")]
pub fn load_registry(data_dir: &Path) -> WorkspaceRegistry {
    let p = data_dir.join("workspaces.json");
    fs::read_to_string(&p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

#[cfg(feature = "fs")]
pub fn save_registry(data_dir: &Path, reg: &WorkspaceRegistry) -> Result<()> {
    fs::create_dir_all(data_dir)?;
    atomic_write_json(&data_dir.join("workspaces.json"), reg)
}

#[cfg(feature = "fs")]
pub fn register_workspace(data_dir: &Path, ws_dir: &Path, title: &str) -> Result<WorkspaceRegistry> {
    let canon = fs::canonicalize(ws_dir).unwrap_or_else(|_| ws_dir.to_path_buf());
    let path_str = canon.to_string_lossy().to_string();
    let mut reg = load_registry(data_dir);
    reg.active = Some(path_str.clone());
    reg.recent.retain(|r| r.path != path_str);
    reg.recent.insert(
        0,
        RecentWorkspace {
            path: path_str,
            title: title.to_string(),
            last_opened_at: Utc::now().to_rfc3339(),
        },
    );
    reg.recent.truncate(20);
    save_registry(data_dir, &reg)?;
    Ok(reg)
}

#[cfg(feature = "fs")]
pub fn load_workspace_bundle(ws_dir: &Path) -> Result<WorkspaceBundle> {
    let ir = compile_workspace_dir(ws_dir)?;
    let mut state = load_sidecar::<WorkspaceState>(ws_dir, "state.json").unwrap_or_default();
    // 补齐新增决策默认值；已定案(confirmed)或选项已失效的枚举决策强制收敛至最新默认值
    let defaults = ir.default_decision_map();
    for dec in &ir.decisions {
        let Some(def_val) = defaults.get(&dec.id) else {
            continue;
        };
        let is_confirmed = dec.status == "confirmed";
        let is_invalid_enum = dec.kind == "enum"
            && match state.decisions.get(&dec.id) {
                Some(arch_ir::DecisionValue::String(s)) => !dec.options.iter().any(|o| o.id == *s),
                Some(_) => true,
                None => true,
            };
        if is_confirmed || is_invalid_enum || !state.decisions.contains_key(&dec.id) {
            state.decisions.insert(dec.id.clone(), def_val.clone());
        }
    }
    if state.active_view.is_none() {
        state.active_view = ir.views.first().map(|v| v.id.clone());
    }
    let comments = load_sidecar::<CommentsStore>(ws_dir, "comments.json").unwrap_or_default();
    let metrics = compute_all_view_metrics(&ir, &state.decisions);

    Ok(WorkspaceBundle {
        ir,
        state,
        comments,
        metrics,
    })
}

#[cfg(feature = "fs")]
pub fn save_state(ws_dir: &Path, state: &WorkspaceState) -> Result<()> {
    save_sidecar(ws_dir, "state.json", state)
}

#[cfg(feature = "fs")]
pub fn save_comments(ws_dir: &Path, store: &CommentsStore) -> Result<()> {
    save_sidecar(ws_dir, "comments.json", store)
}

#[cfg(feature = "fs")]
pub fn add_comment(
    ws_dir: &Path,
    target: CommentTarget,
    body: String,
    author: Option<String>,
    active_decisions: BTreeMap<String, DecisionValue>,
) -> Result<CommentEntry> {
    let mut store = load_sidecar_strict::<CommentsStore>(ws_dir, "comments.json")?.unwrap_or_default();
    let entry = CommentEntry {
        id: format!("c_{}", &uuid::Uuid::new_v4().to_string()[..8]),
        status: "open".into(),
        created_at: Utc::now().to_rfc3339(),
        author,
        active_decisions,
        target,
        body,
        resolution: None,
    };
    store.comments.push(entry.clone());
    save_comments(ws_dir, &store)?;
    Ok(entry)
}

#[cfg(feature = "fs")]
pub fn update_comment(
    ws_dir: &Path,
    comment_id: &str,
    status: Option<String>,
    body: Option<String>,
    resolution_note: Option<String>,
) -> Result<Option<CommentEntry>> {
    let mut store = load_sidecar_strict::<CommentsStore>(ws_dir, "comments.json")?.unwrap_or_default();
    let mut found = None;
    for c in &mut store.comments {
        if c.id == comment_id {
            if let Some(b) = body {
                c.body = b;
            }
            if let Some(st) = status {
                if st == "resolved" {
                    c.status = "resolved".into();
                    c.resolution = Some(CommentResolution {
                        resolved_at: Utc::now().to_rfc3339(),
                        note: resolution_note,
                    });
                } else {
                    c.status = "open".into();
                    c.resolution = None;
                }
            }
            found = Some(c.clone());
            break;
        }
    }
    if found.is_some() {
        save_comments(ws_dir, &store)?;
    }
    Ok(found)
}

#[cfg(feature = "fs")]
pub fn delete_comment(ws_dir: &Path, comment_id: &str) -> Result<bool> {
    let mut store = load_sidecar_strict::<CommentsStore>(ws_dir, "comments.json")?.unwrap_or_default();
    let before = store.comments.len();
    store.comments.retain(|c| c.id != comment_id);
    if store.comments.len() != before {
        save_comments(ws_dir, &store)?;
        return Ok(true);
    }
    Ok(false)
}

pub fn enrich_comments(ir: &WorkspaceIr, store: &CommentsStore, only_open: bool) -> Vec<EnrichedComment> {
    store
        .comments
        .iter()
        .filter(|c| !only_open || c.status == "open")
        .map(|c| EnrichedComment {
            source_span: find_target_span(ir, &c.target),
            entry: c.clone(),
        })
        .collect()
}

fn find_target_span(ir: &WorkspaceIr, target: &CommentTarget) -> Option<SourceSpan> {
    match target {
        CommentTarget::Node { diagram, id } => {
            if let Some(g) = ir.graphs.iter().find(|g| g.id == *diagram) {
                return g.nodes.iter().find(|n| n.id == *id).and_then(|n| n.span.clone());
            }
            if let Some(er) = ir.ers.iter().find(|e| e.id == *diagram) {
                return er
                    .entities
                    .iter()
                    .find(|ent| ent.id == *id)
                    .and_then(|ent| ent.span.clone())
                    .or_else(|| er.span.clone());
            }
            if let Some(tl) = ir.timelines.iter().find(|t| t.id == *diagram) {
                for lane in &tl.lanes {
                    if let Some(bar) = lane.bars.iter().find(|b| b.id == *id) {
                        return bar.span.clone().or_else(|| tl.span.clone());
                    }
                }
                if tl.milestones.iter().any(|m| m.id == *id) {
                    return tl.span.clone();
                }
            }
            if let Some(seq) = ir.sequences.iter().find(|s| s.id == *diagram) {
                if let Some(p) = seq.participants.iter().find(|p| p.id == *id) {
                    return p.span.clone().or_else(|| seq.span.clone());
                }
                if seq.steps.iter().any(|st| match st {
                    arch_ir::SequenceStepIr::Message { id: sid, .. }
                    | arch_ir::SequenceStepIr::Note { id: sid, .. } => sid == id,
                }) {
                    return seq.span.clone();
                }
            }
            None
        }
        CommentTarget::Group { diagram, id } => ir
            .graphs
            .iter()
            .find(|g| g.id == *diagram)
            .and_then(|g| g.groups.iter().find(|gr| gr.id == *id))
            .and_then(|gr| gr.span.clone()),
        CommentTarget::Edge {
            diagram,
            from,
            to,
            edge_index,
        } => {
            if let Some(g) = ir.graphs.iter().find(|g| g.id == *diagram) {
                let mut matched = g.edges.iter().filter(|e| e.from == *from && e.to == *to);
                return matched
                    .nth(*edge_index)
                    .or_else(|| g.edges.iter().find(|e| e.from == *from && e.to == *to))
                    .and_then(|e| e.span.clone());
            }
            if let Some(er) = ir.ers.iter().find(|e| e.id == *diagram)
                && er.relations.iter().any(|r| r.from == *from && r.to == *to)
            {
                return er.span.clone();
            }
            None
        }
        CommentTarget::TableRow { table, row_id } => ir
            .tables
            .iter()
            .find(|t| t.id == *table)
            .and_then(|t| t.rows.iter().find(|r| r.id == *row_id))
            .and_then(|r| r.span.clone()),
        CommentTarget::DocBlock { doc, block_id } => ir
            .docs
            .iter()
            .find(|d| d.id == *doc)
            .and_then(|d| d.find_block(block_id))
            .and_then(|b| b.span.clone()),
        CommentTarget::Decision { id } => ir
            .decisions
            .iter()
            .find(|d| d.id == *id)
            .and_then(|d| d.span.clone()),
        CommentTarget::Canvas { diagram, group, .. } => {
            if let Some(gid) = group {
                ir.graphs
                    .iter()
                    .find(|g| g.id == *diagram)
                    .and_then(|g| g.groups.iter().find(|gr| gr.id == *gid))
                    .and_then(|gr| gr.span.clone())
            } else {
                ir.graphs
                    .iter()
                    .find(|g| g.id == *diagram)
                    .and_then(|g| g.span.clone())
            }
        }
    }
}

pub fn compute_all_view_metrics(
    ir: &WorkspaceIr,
    decisions: &BTreeMap<String, DecisionValue>,
) -> BTreeMap<String, Vec<ComputedMetric>> {
    let mut out = BTreeMap::new();
    for view in &ir.views {
        let vals = view
            .metrics
            .iter()
            .map(|m| ComputedMetric {
                label: m.label.clone(),
                value: eval_metric(ir, m, decisions),
            })
            .collect();
        out.insert(view.id.clone(), vals);
    }
    out
}

fn eval_metric(
    ir: &WorkspaceIr,
    m: &MetricSpecIr,
    decisions: &BTreeMap<String, DecisionValue>,
) -> usize {
    match m.target.as_str() {
        "decisions" => ir
            .decisions
            .iter()
            .filter(|d| match (m.filter_field.as_deref(), m.filter_value.as_deref()) {
                (Some("status"), Some(v)) => d.status == v,
                _ => true,
            })
            .count(),
        "active_nodes" => {
            let g_opt = m
                .diagram_id
                .as_deref()
                .and_then(|id| ir.graphs.iter().find(|g| g.id == id))
                .or_else(|| ir.graphs.first());
            let Some(g) = g_opt else { return 0 };
            g.nodes
                .iter()
                .filter(|n| n.when.as_ref().is_none_or(|w| w.evaluate(decisions)))
                .filter(|n| match (m.filter_field.as_deref(), m.filter_value.as_deref()) {
                    (Some("badge"), Some(v)) => n.badges.iter().any(|b| b == v),
                    _ => true,
                })
                .count()
        }
        "active_rows" => {
            let t_opt = m
                .diagram_id
                .as_deref()
                .and_then(|id| ir.tables.iter().find(|t| t.id == id))
                .or_else(|| ir.tables.first());
            let Some(t) = t_opt else { return 0 };
            t.rows
                .iter()
                .filter(|r| r.when.as_ref().is_none_or(|w| w.evaluate(decisions)))
                .count()
        }
        _ => 0,
    }
}

pub fn export_markdown(
    ir: &WorkspaceIr,
    decisions: &BTreeMap<String, DecisionValue>,
    comments: &CommentsStore,
) -> String {
    export::export_single_markdown(ir, decisions, comments)
}

#[cfg(feature = "fs")]
fn load_sidecar_strict<T: for<'de> Deserialize<'de>>(
    ws_dir: &Path,
    filename: &str,
) -> Result<Option<T>> {
    let p = ws_dir.join(".arch").join(filename);
    match fs::read_to_string(&p) {
        Ok(raw) => {
            let parsed = serde_json::from_str::<T>(&raw)
                .with_context(|| format!("Failed to parse {}: invalid JSON or schema", p.display()))?;
            Ok(Some(parsed))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e).with_context(|| format!("Failed to read {}", p.display())),
    }
}

#[cfg(feature = "fs")]
fn load_sidecar<T: for<'de> Deserialize<'de>>(ws_dir: &Path, filename: &str) -> Option<T> {
    load_sidecar_strict(ws_dir, filename).ok().flatten()
}

#[cfg(feature = "fs")]
fn save_sidecar<T: Serialize>(ws_dir: &Path, filename: &str, data: &T) -> Result<()> {
    let dir = ws_dir.join(".arch");
    fs::create_dir_all(&dir)?;
    atomic_write_json(&dir.join(filename), data)
}

#[cfg(feature = "fs")]
fn atomic_write_json<T: Serialize>(path: &Path, data: &T) -> Result<()> {
    let tmp = path.with_extension("json.tmp");
    let json = serde_json::to_string_pretty(data)?;
    fs::write(&tmp, json).with_context(|| format!("Failed writing {}", tmp.display()))?;
    fs::rename(&tmp, path).with_context(|| format!("Failed renaming {} -> {}", tmp.display(), path.display()))?;
    Ok(())
}

#[cfg(all(test, feature = "fs"))]
mod tests {
    use super::*;

    #[test]
    fn add_comment_refuses_to_overwrite_corrupted_comments_json() {
        let dir = std::env::temp_dir().join(format!("arch_sidecar_guard_{}", uuid::Uuid::new_v4()));
        let arch_dir = dir.join(".arch");
        fs::create_dir_all(&arch_dir).unwrap();
        let comments_path = arch_dir.join("comments.json");
        let broken = "{ invalid json";
        fs::write(&comments_path, broken).unwrap();

        let err = add_comment(
            &dir,
            CommentTarget::TableRow {
                table: "t1".into(),
                row_id: "r1".into(),
            },
            "new note".into(),
            None,
            BTreeMap::new(),
        )
        .unwrap_err();
        assert!(err.to_string().contains("Failed to parse"));
        assert_eq!(fs::read_to_string(&comments_path).unwrap(), broken);

        let _ = fs::remove_dir_all(&dir);
    }
}
