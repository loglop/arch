pub mod export;

#[cfg(feature = "fs")]
pub use export::write_export_dir;
pub use export::{
    build_export_bundle, build_export_bundle_with_issues, export_single_markdown_with_issues,
    export_zip_bytes, sanitize_slug, ExportBundle, ExportFile, ExportNavGroup, ExportNavItem,
    ExportOptions, ExportStats,
};

#[cfg(feature = "fs")]
use anyhow::{Context, Result};
#[cfg(feature = "fs")]
use arch_compiler::compile_workspace_dir;
#[cfg(feature = "fs")]
use arch_ir::CommentResolution;
use arch_ir::{
    BoardIr, CommentEntry, CommentTarget, CommentsStore, DecisionValue, IssueEntry, IssuesStore,
    MetricSpecIr, RefTarget, SourceSpan, UiIr, UiNodeIr, WorkspaceIr, WorkspaceState,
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
    #[serde(default)]
    pub issues: IssuesStore,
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
    let issues = load_sidecar::<IssuesStore>(ws_dir, "issues.json").unwrap_or_default();
    let metrics = compute_all_view_metrics_with_issues(&ir, &state.decisions, &issues);

    Ok(WorkspaceBundle {
        ir,
        state,
        comments,
        issues,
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
pub fn save_issues(ws_dir: &Path, store: &IssuesStore) -> Result<()> {
    save_sidecar(ws_dir, "issues.json", store)
}

/// Merge declarative DSL seed items in a `BoardIr` with live sidecar entries in `.arch/issues.json`.
/// Any sidecar entry with the same `id` overrides the seed item; new sidecar entries are appended.
pub fn effective_board_issues(
    board: &BoardIr,
    store: &IssuesStore,
    decisions: &BTreeMap<String, DecisionValue>,
) -> Vec<IssueEntry> {
    let mut by_id: BTreeMap<String, IssueEntry> = BTreeMap::new();
    let mut order: Vec<String> = Vec::new();
    for seed in &board.items {
        if !seed.when.as_ref().is_none_or(|w| w.evaluate(decisions)) {
            continue;
        }
        order.push(seed.id.clone());
        by_id.insert(
            seed.id.clone(),
            IssueEntry {
                id: seed.id.clone(),
                board_id: board.id.clone(),
                title: seed.title.clone(),
                column: seed.column.clone(),
                priority: seed.priority.clone(),
                tags: seed.tags.clone(),
                description: seed.description.clone(),
                repro_steps: seed.repro_steps.clone(),
                target: seed.target.clone(),
                author: None,
                created_at: String::new(),
                updated_at: String::new(),
                resolution: None,
            },
        );
    }
    for entry in &store.issues {
        if entry.board_id != board.id {
            continue;
        }
        if !by_id.contains_key(&entry.id) {
            order.push(entry.id.clone());
        }
        by_id.insert(entry.id.clone(), entry.clone());
    }
    order
        .into_iter()
        .filter_map(|id| by_id.remove(&id))
        .collect()
}

#[derive(Debug, Clone, Default)]
pub struct CreateIssueInput {
    pub board_id: String,
    pub title: String,
    pub column: Option<String>,
    pub priority: Option<String>,
    pub tags: Vec<String>,
    pub description: String,
    pub repro_steps: Option<String>,
    pub target: Option<RefTarget>,
    pub author: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct UpdateIssuePatch {
    pub title: Option<String>,
    pub board_id: Option<String>,
    pub column: Option<String>,
    pub priority: Option<String>,
    pub tags: Option<Vec<String>>,
    pub add_tags: Vec<String>,
    pub remove_tags: Vec<String>,
    pub description: Option<String>,
    pub repro_steps: Option<Option<String>>,
    pub target: Option<Option<RefTarget>>,
    pub resolution: Option<Option<String>>,
}

#[cfg(feature = "fs")]
fn next_issue_id(prefix: &str, existing: &[IssueEntry], seed_ids: &[String]) -> String {
    let norm_prefix = if prefix.trim().is_empty() {
        "ISS"
    } else {
        prefix.trim()
    };
    let head = format!("{norm_prefix}-");
    let mut max_num: u32 = 0;
    for id in existing.iter().map(|i| i.id.as_str()).chain(seed_ids.iter().map(|s| s.as_str())) {
        if let Some(rest) = id.strip_prefix(&head)
            && let Ok(n) = rest.parse::<u32>()
        {
            max_num = max_num.max(n);
        }
    }
    format!("{norm_prefix}-{:03}", max_num + 1)
}

#[cfg(feature = "fs")]
fn resolve_board_column(ir: &WorkspaceIr, board_id: &str, col: &str) -> Result<String> {
    let Some(board) = ir
        .boards
        .iter()
        .find(|b| b.id.eq_ignore_ascii_case(board_id))
    else {
        return Ok(col.to_string());
    };
    if board.columns.is_empty() {
        return Ok(col.to_string());
    }
    if let Some(found) = board
        .columns
        .iter()
        .find(|c| c.id.eq_ignore_ascii_case(col))
    {
        return Ok(found.id.clone());
    }
    let avail: Vec<&str> = board.columns.iter().map(|c| c.id.as_str()).collect();
    anyhow::bail!(
        "Invalid column '{}' for board '{}'. Available columns: {}",
        col,
        board.id,
        avail.join(", ")
    );
}

#[cfg(feature = "fs")]
pub fn add_issue(ws_dir: &Path, ir: &WorkspaceIr, input: CreateIssueInput) -> Result<IssueEntry> {
    let mut store = load_sidecar_strict::<IssuesStore>(ws_dir, "issues.json")?.unwrap_or_default();
    let board = ir
        .boards
        .iter()
        .find(|b| b.id.eq_ignore_ascii_case(&input.board_id))
        .or_else(|| ir.boards.first());
    let board_id = board
        .map(|b| b.id.clone())
        .unwrap_or_else(|| input.board_id.clone());
    let default_col = board
        .and_then(|b| b.columns.first().map(|c| c.id.clone()))
        .unwrap_or_else(|| "open".into());
    let column = match input.column {
        Some(c) => resolve_board_column(ir, &board_id, &c)?,
        None => default_col,
    };
    let prefix = board.map(|b| b.prefix.as_str()).unwrap_or("ISS");
    let seed_ids: Vec<String> = board
        .map(|b| b.items.iter().map(|i| i.id.clone()).collect())
        .unwrap_or_default();
    let id = next_issue_id(prefix, &store.issues, &seed_ids);
    let now = Utc::now().to_rfc3339();
    let entry = IssueEntry {
        id,
        board_id,
        title: input.title,
        column,
        priority: input.priority.unwrap_or_else(|| "P2".into()),
        tags: input.tags,
        description: input.description,
        repro_steps: input.repro_steps,
        target: input.target,
        author: input.author,
        created_at: now.clone(),
        updated_at: now,
        resolution: None,
    };
    store.issues.push(entry.clone());
    save_issues(ws_dir, &store)?;
    Ok(entry)
}

#[cfg(feature = "fs")]
pub fn update_issue(
    ws_dir: &Path,
    ir: &WorkspaceIr,
    issue_id: &str,
    patch: UpdateIssuePatch,
) -> Result<Option<IssueEntry>> {
    let mut store = load_sidecar_strict::<IssuesStore>(ws_dir, "issues.json")?.unwrap_or_default();
    let now = Utc::now().to_rfc3339();
    let mut idx = store
        .issues
        .iter()
        .position(|i| i.id.eq_ignore_ascii_case(issue_id));
    if idx.is_none() {
        // Materialize DSL seed item into sidecar on first edit/move
        for b in &ir.boards {
            if let Some(seed) = b
                .items
                .iter()
                .find(|it| it.id.eq_ignore_ascii_case(issue_id))
            {
                store.issues.push(IssueEntry {
                    id: seed.id.clone(),
                    board_id: b.id.clone(),
                    title: seed.title.clone(),
                    column: seed.column.clone(),
                    priority: seed.priority.clone(),
                    tags: seed.tags.clone(),
                    description: seed.description.clone(),
                    repro_steps: seed.repro_steps.clone(),
                    target: seed.target.clone(),
                    author: None,
                    created_at: now.clone(),
                    updated_at: now.clone(),
                    resolution: None,
                });
                idx = Some(store.issues.len() - 1);
                break;
            }
        }
    }
    let Some(i) = idx else {
        return Ok(None);
    };

    // 校验跨看板迁移与目标列合法性（防止拼写错误将卡片送入幽灵列）
    let mut target_board_id = store.issues[i].board_id.clone();
    let mut board_changed = false;
    if let Some(ref bid) = patch.board_id {
        if let Some(found_board) = ir.boards.iter().find(|b| b.id.eq_ignore_ascii_case(bid)) {
            if !found_board.id.eq_ignore_ascii_case(&target_board_id) {
                board_changed = true;
            }
            target_board_id = found_board.id.clone();
        } else {
            let avail: Vec<&str> = ir.boards.iter().map(|b| b.id.as_str()).collect();
            anyhow::bail!(
                "Invalid board '{}'. Available boards: {}",
                bid,
                avail.join(", ")
            );
        }
    }

    let resolved_column = if let Some(ref c) = patch.column {
        Some(resolve_board_column(ir, &target_board_id, c)?)
    } else if board_changed {
        // 切换看板但未显式指定列时，若原列在新看板不存在则回落至新看板首列
        let cur_col = &store.issues[i].column;
        if resolve_board_column(ir, &target_board_id, cur_col).is_err() {
            ir.boards
                .iter()
                .find(|b| b.id == target_board_id)
                .and_then(|b| b.columns.first().map(|c| c.id.clone()))
        } else {
            None
        }
    } else {
        None
    };

    let item = &mut store.issues[i];
    item.board_id = target_board_id;
    if let Some(t) = patch.title {
        item.title = t;
    }
    if let Some(c) = resolved_column {
        item.column = c;
    }
    if let Some(p) = patch.priority {
        item.priority = p;
    }
    if let Some(tags) = patch.tags {
        item.tags = tags;
    }
    for tag in patch.add_tags {
        let t = tag.trim();
        if !t.is_empty() && !item.tags.iter().any(|x| x.eq_ignore_ascii_case(t)) {
            item.tags.push(t.to_string());
        }
    }
    if !patch.remove_tags.is_empty() {
        item.tags.retain(|existing| {
            !patch
                .remove_tags
                .iter()
                .any(|rem| existing.eq_ignore_ascii_case(rem.trim()))
        });
    }
    if let Some(d) = patch.description {
        item.description = d;
    }
    if let Some(steps) = patch.repro_steps {
        item.repro_steps = steps;
    }
    if let Some(target) = patch.target {
        item.target = target;
    }
    if let Some(res) = patch.resolution {
        item.resolution = res;
    }
    item.updated_at = now;
    let updated = item.clone();
    save_issues(ws_dir, &store)?;
    Ok(Some(updated))
}

#[cfg(feature = "fs")]
pub fn delete_issue(ws_dir: &Path, issue_id: &str) -> Result<bool> {
    let mut store = load_sidecar_strict::<IssuesStore>(ws_dir, "issues.json")?.unwrap_or_default();
    let before = store.issues.len();
    store
        .issues
        .retain(|i| !i.id.eq_ignore_ascii_case(issue_id));
    if store.issues.len() != before {
        save_issues(ws_dir, &store)?;
        return Ok(true);
    }
    Ok(false)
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
        if c.id.eq_ignore_ascii_case(comment_id) {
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
            if let Some(ui) = ir.uis.iter().find(|u| u.id == *diagram) {
                if let Some(screen) = ui.find_screen(id) {
                    return screen.span.clone().or_else(|| ui.span.clone());
                }
                if let Some(node) = ui.find_node(id) {
                    return node.span.clone().or_else(|| ui.span.clone());
                }
                return ui.span.clone();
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
                    .or_else(|| {
                        ir.uis
                            .iter()
                            .find(|u| u.id == *diagram)
                            .and_then(|u| u.span.clone())
                    })
            }
        }
    }
}

pub fn compute_all_view_metrics(
    ir: &WorkspaceIr,
    decisions: &BTreeMap<String, DecisionValue>,
) -> BTreeMap<String, Vec<ComputedMetric>> {
    compute_all_view_metrics_with_issues(ir, decisions, &IssuesStore::default())
}

pub fn compute_all_view_metrics_with_issues(
    ir: &WorkspaceIr,
    decisions: &BTreeMap<String, DecisionValue>,
    issues: &IssuesStore,
) -> BTreeMap<String, Vec<ComputedMetric>> {
    let mut out = BTreeMap::new();
    for view in &ir.views {
        let vals = view
            .metrics
            .iter()
            .map(|m| ComputedMetric {
                label: m.label.clone(),
                value: eval_metric(ir, m, decisions, issues),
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
    issues: &IssuesStore,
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
            if let Some(id) = m.diagram_id.as_deref() {
                if let Some(g) = ir.graphs.iter().find(|g| g.id == id) {
                    return g
                        .nodes
                        .iter()
                        .filter(|n| n.when.as_ref().is_none_or(|w| w.evaluate(decisions)))
                        .filter(|n| match (m.filter_field.as_deref(), m.filter_value.as_deref()) {
                            (Some("badge"), Some(v)) => n.badges.iter().any(|b| b == v),
                            _ => true,
                        })
                        .count();
                }
                if let Some(ui) = ir.uis.iter().find(|u| u.id == id) {
                    return count_active_ui_nodes(
                        ui,
                        decisions,
                        m.filter_field.as_deref(),
                        m.filter_value.as_deref(),
                    );
                }
                return 0;
            }
            if let Some(g) = ir.graphs.first() {
                return g
                    .nodes
                    .iter()
                    .filter(|n| n.when.as_ref().is_none_or(|w| w.evaluate(decisions)))
                    .filter(|n| match (m.filter_field.as_deref(), m.filter_value.as_deref()) {
                        (Some("badge"), Some(v)) => n.badges.iter().any(|b| b == v),
                        _ => true,
                    })
                    .count();
            }
            if let Some(ui) = ir.uis.first() {
                return count_active_ui_nodes(
                    ui,
                    decisions,
                    m.filter_field.as_deref(),
                    m.filter_value.as_deref(),
                );
            }
            0
        }
        "active_screens" | "screens" => {
            let ui_opt = m
                .diagram_id
                .as_deref()
                .and_then(|id| ir.uis.iter().find(|u| u.id == id))
                .or_else(|| ir.uis.first());
            let Some(ui) = ui_opt else { return 0 };
            ui.screens
                .iter()
                .filter(|s| s.when.as_ref().is_none_or(|w| w.evaluate(decisions)))
                .filter(|s| match (m.filter_field.as_deref(), m.filter_value.as_deref()) {
                    (Some("badge"), Some(v)) => s.badges.iter().any(|b| b == v),
                    (Some("device"), Some(v)) => s.device == v,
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
                .filter(|r| match (m.filter_field.as_deref(), m.filter_value.as_deref()) {
                    (Some("badge"), Some(v)) => {
                        let token = format!("[{v}]");
                        r.cells.iter().any(|c| c.contains(&token))
                    }
                    _ => true,
                })
                .count()
        }
        "items" | "issues" => {
            let b_opt = m
                .diagram_id
                .as_deref()
                .and_then(|id| ir.boards.iter().find(|b| b.id == id))
                .or_else(|| ir.boards.first());
            let Some(b) = b_opt else { return 0 };
            let effective = effective_board_issues(b, issues, decisions);
            effective
                .iter()
                .filter(|it| match (m.filter_field.as_deref(), m.filter_value.as_deref()) {
                    (Some("column") | Some("status"), Some(v)) => it.column == v,
                    (Some("priority") | Some("severity"), Some(v)) => it.priority == v,
                    (Some("tag"), Some(v)) => it.tags.iter().any(|t| t == v),
                    (Some("open"), Some(v)) => {
                        let is_terminal = b
                            .columns
                            .iter()
                            .find(|c| c.id == it.column)
                            .is_some_and(|c| c.terminal);
                        if v == "true" { !is_terminal } else { is_terminal }
                    }
                    _ => true,
                })
                .count()
        }
        _ => 0,
    }
}

fn count_active_ui_nodes(
    ui: &UiIr,
    decisions: &BTreeMap<String, DecisionValue>,
    filter_field: Option<&str>,
    filter_value: Option<&str>,
) -> usize {
    fn walk_nodes(
        nodes: &[UiNodeIr],
        decisions: &BTreeMap<String, DecisionValue>,
        filter_field: Option<&str>,
        filter_value: Option<&str>,
    ) -> usize {
        let mut count = 0usize;
        for n in nodes {
            if !n.when.as_ref().is_none_or(|w| w.evaluate(decisions)) {
                continue;
            }
            let matched = match (filter_field, filter_value) {
                (Some("badge"), Some(v)) => n.badges.iter().any(|b| b == v),
                (Some("kind"), Some(v)) => n.kind == v,
                (Some("device"), Some(_)) => false,
                _ => true,
            };
            if matched {
                count += 1;
            }
            count += walk_nodes(&n.children, decisions, filter_field, filter_value);
        }
        count
    }

    let mut total = 0usize;
    for screen in &ui.screens {
        if !screen.when.as_ref().is_none_or(|w| w.evaluate(decisions)) {
            continue;
        }
        let screen_matched = match (filter_field, filter_value) {
            (Some("badge"), Some(v)) => screen.badges.iter().any(|b| b == v),
            (Some("kind"), Some(v)) => v == "screen",
            (Some("device"), Some(v)) => screen.device == v,
            _ => true,
        };
        if screen_matched {
            total += 1;
        }
        if filter_field != Some("device") {
            total += walk_nodes(&screen.children, decisions, filter_field, filter_value);
        }
    }
    total
}

pub fn export_markdown(
    ir: &WorkspaceIr,
    decisions: &BTreeMap<String, DecisionValue>,
    comments: &CommentsStore,
) -> String {
    export::export_single_markdown(ir, decisions, comments)
}

pub fn export_markdown_with_issues(
    ir: &WorkspaceIr,
    decisions: &BTreeMap<String, DecisionValue>,
    comments: &CommentsStore,
    issues: &IssuesStore,
) -> String {
    export::export_single_markdown_with_issues(ir, decisions, comments, issues)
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

    #[test]
    fn board_issues_lifecycle_and_metrics_work() {
        let dir = std::env::temp_dir().join(format!("arch_board_test_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("workspace.arch"),
            r#"
workspace "Board Test" {
  badge Done { color: green }
  badge Todo { color: amber }
}
board bug_board "Bug Board" {
  kind: bug
  prefix: "BUG"
  columns {
    open "Open" { color: red }
    done "Done" { color: green, terminal: true }
  }
  item BUG-001 "Seed bug" {
    column: open
    priority: P1
    tags: [ui]
  }
}
table progress "Progress" {
  columns: [Item, Status]
  | Task A | [Done] | #T1
  | Task B | [Todo] | #T2
}
view main "Main" {
  metrics {
    "Open Bugs" = count(bug_board.items where open == true)
    "Done Tasks" = count(progress.active_rows where badge == Done)
  }
  layout: grid(cols: "1fr", gap: 12) {
    panel board(bug_board) { at: [1, 1] }
  }
}
"#,
        )
        .unwrap();

        let bundle = load_workspace_bundle(&dir).unwrap();
        assert!(!bundle.ir.has_errors(), "diags: {:?}", bundle.ir.diagnostics);
        assert_eq!(bundle.metrics["main"][0].value, 1);
        assert_eq!(bundle.metrics["main"][1].value, 1);

        let created = add_issue(
            &dir,
            &bundle.ir,
            CreateIssueInput {
                board_id: "bug_board".into(),
                title: "Runtime crash".into(),
                column: None,
                priority: Some("P0".into()),
                tags: vec!["core".into()],
                description: "Details".into(),
                repro_steps: Some("Step 1".into()),
                target: None,
                author: None,
            },
        )
        .unwrap();
        assert_eq!(created.id, "BUG-002");

        let bundle2 = load_workspace_bundle(&dir).unwrap();
        assert_eq!(bundle2.metrics["main"][0].value, 2);

        let moved = update_issue(
            &dir,
            &bundle2.ir,
            "BUG-001",
            UpdateIssuePatch {
                column: Some("done".into()),
                resolution: Some(Some("Fixed".into())),
                ..Default::default()
            },
        )
        .unwrap()
        .unwrap();
        assert_eq!(moved.column, "done");

        let bundle3 = load_workspace_bundle(&dir).unwrap();
        assert_eq!(bundle3.metrics["main"][0].value, 1);

        // 非法列名应直接拦截报错（防止卡片落入幽灵列）
        let bad_col = update_issue(
            &dir,
            &bundle3.ir,
            "bug-002",
            UpdateIssuePatch {
                column: Some("ghost_col".into()),
                ..Default::default()
            },
        );
        assert!(bad_col.is_err());

        // 大小写不敏感匹配 + 增量标签增删 + 清除结论
        let tagged = update_issue(
            &dir,
            &bundle3.ir,
            "bug-002",
            UpdateIssuePatch {
                add_tags: vec!["ui".into(), "CORE".into()],
                remove_tags: vec!["core".into()],
                ..Default::default()
            },
        )
        .unwrap()
        .unwrap();
        assert_eq!(tagged.tags, vec!["ui".to_string()]);

        // 评审评论 resolve -> reopen 双向状态切换
        let cmt = add_comment(
            &dir,
            CommentTarget::Decision { id: "d1".into() },
            "Need check".into(),
            Some("tester".into()),
            BTreeMap::new(),
        )
        .unwrap();
        let resolved = update_comment(&dir, &cmt.id, Some("resolved".into()), None, Some("ok".into()))
            .unwrap()
            .unwrap();
        assert_eq!(resolved.status, "resolved");
        assert!(resolved.resolution.is_some());
        let reopened = update_comment(&dir, &cmt.id.to_uppercase(), Some("open".into()), None, None)
            .unwrap()
            .unwrap();
        assert_eq!(reopened.status, "open");
        assert!(reopened.resolution.is_none());

        assert!(delete_issue(&dir, "bug-002").unwrap());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn ui_comment_spans_metrics_and_markdown_export_work() {
        let dir = std::env::temp_dir().join(format!("arch_ui_runtime_test_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("workspace.arch"),
            r#"
workspace "UI Runtime Test" {
  badge 新开发 { color: red }
  badge 复用   { color: green }
}
decision mode "模式" {
  default: unified
  options {
    unified "统一"
    split   "分账"
  }
}
ui order_ui "订单工作台原型" {
  screen workbench "订单列表" [复用] {
    device: desktop
    note: "主工作台，详见 @order_ui#create_drawer"
    header {
      heading "订单管理"
      button create_btn "新建订单" [新开发] { variant: primary, go: #create_drawer }
    }
    choice mode {
      option unified {
        stat unified_stat "今日订单" "128" [复用]
      }
      option split {
        stat split_stat "分账笔数" "64" [新开发]
      }
    }
    table order_tbl "订单明细" {
      columns: [订单号, 状态]
      | ORD-1001 | 待发货 |
    }
  }
  screen create_drawer "新建订单抽屉" [新开发] {
    device: drawer
    input customer_name "客户名称" { required, placeholder: "请输入" }
    button submit_btn "提交" { variant: primary, go: #workbench }
  }
}
view main "主屏" {
  metrics {
    "新开发UI" = count(order_ui.active_nodes where badge == 新开发)
    "按钮数"   = count(order_ui.active_nodes where kind == button)
    "抽屉屏"   = count(order_ui.active_nodes where device == drawer)
    "总屏数"   = count(order_ui.active_screens)
  }
  layout: grid(cols: "1fr", gap: 12) {
    panel ui(order_ui) { at: [1, 1] }
  }
}
"#,
        )
        .unwrap();

        let bundle = load_workspace_bundle(&dir).unwrap();
        assert!(!bundle.ir.has_errors(), "diags: {:?}", bundle.ir.diagnostics);

        // Metrics with default mode = unified:
        // badge == 新开发: create_btn (node) + create_drawer (screen) = 2
        assert_eq!(bundle.metrics["main"][0].value, 2);
        // kind == button: create_btn + submit_btn = 2
        assert_eq!(bundle.metrics["main"][1].value, 2);
        // device == drawer: create_drawer = 1
        assert_eq!(bundle.metrics["main"][2].value, 1);
        // active_screens: workbench + create_drawer = 2
        assert_eq!(bundle.metrics["main"][3].value, 2);

        // Switching mode = split activates split_stat [新开发] -> count becomes 3
        let mut split_decisions = bundle.state.decisions.clone();
        split_decisions.insert("mode".into(), DecisionValue::String("split".into()));
        let split_metrics = compute_all_view_metrics(&bundle.ir, &split_decisions);
        assert_eq!(split_metrics["main"][0].value, 3);

        // Comment span lookup for screen, nested node, and fallback to ui span
        let c1 = add_comment(
            &dir,
            CommentTarget::Node {
                diagram: "order_ui".into(),
                id: "create_drawer".into(),
            },
            "抽屉宽度建议 520px".into(),
            Some("ux".into()),
            BTreeMap::new(),
        )
        .unwrap();
        let c2 = add_comment(
            &dir,
            CommentTarget::Node {
                diagram: "order_ui".into(),
                id: "create_btn".into(),
            },
            "主按钮文案调整".into(),
            Some("pm".into()),
            BTreeMap::new(),
        )
        .unwrap();
        let c3 = add_comment(
            &dir,
            CommentTarget::Node {
                diagram: "order_ui".into(),
                id: "nonexistent_elem".into(),
            },
            "兜底定位到 ui 块".into(),
            None,
            BTreeMap::new(),
        )
        .unwrap();

        let reloaded = load_workspace_bundle(&dir).unwrap();
        let enriched = enrich_comments(&reloaded.ir, &reloaded.comments, true);
        let span_of = |cid: &str| {
            enriched
                .iter()
                .find(|c| c.entry.id == cid)
                .and_then(|c| c.source_span.as_ref())
                .cloned()
        };
        let s_drawer = span_of(&c1.id).expect("drawer screen span");
        let s_btn = span_of(&c2.id).expect("button node span");
        let s_fallback = span_of(&c3.id).expect("fallback ui span");
        assert!(s_btn.line < s_drawer.line);
        assert!(s_fallback.line < s_btn.line);

        // Single Markdown + ZIP bundle export
        let single_md = export_markdown_with_issues(
            &reloaded.ir,
            &reloaded.state.decisions,
            &reloaded.comments,
            &reloaded.issues,
        );
        assert!(single_md.contains("订单工作台原型"));
        assert!(single_md.contains("`desktop`"));
        assert!(single_md.contains("`drawer`"));
        assert!(single_md.contains("| 订单号 | 状态 |"));
        assert!(single_md.contains("| ORD-1001 | 待发货 |"));
        assert!(single_md.contains("页面流转导航"));
        assert!(single_md.contains("新建订单"));
        assert!(single_md.contains("抽屉宽度建议 520px"));

        let exp = build_export_bundle(
            &reloaded.ir,
            &reloaded.state.decisions,
            &reloaded.comments,
            &ExportOptions::default(),
        );
        assert!(exp.files.iter().any(|f| f.rel_path.ends_with("/order_ui.md")));
        let zip_bytes = export_zip_bytes(&exp).expect("zip bytes");
        assert!(!zip_bytes.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }
}
