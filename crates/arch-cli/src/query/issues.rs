//! 看板任务（`arch issues list/get/stats`）条件查询、精简摘要与统计聚合。

use crate::query::{matches_ref_filter, paginate, priority_rank};
use arch_ir::{IssueEntry, RefTarget};
use arch_runtime::{effective_board_issues, WorkspaceBundle};
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Debug, Clone, Default)]
pub struct IssueListFilter {
    pub boards: Vec<String>,
    pub columns: Vec<String>,
    pub exclude_columns: Vec<String>,
    pub priorities: Vec<String>,
    pub tags: Vec<String>,
    pub tag_all: bool,
    pub query: Option<String>,
    pub target_ref: Option<String>,
    pub author: Option<String>,
    pub since: Option<String>,
    pub open: bool,
    pub closed: bool,
    pub sort: Option<String>,
    pub desc: bool,
    pub offset: usize,
    pub limit: Option<usize>,
}

/// `--compact --json` 精简卡片结构，省略长正文与复现步骤，大幅节省 Agent 上下文。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactIssue {
    pub id: String,
    pub board_id: String,
    pub column: String,
    pub priority: String,
    pub title: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<RefTarget>,
    pub updated_at: String,
}

impl From<&IssueEntry> for CompactIssue {
    fn from(it: &IssueEntry) -> Self {
        Self {
            id: it.id.clone(),
            board_id: it.board_id.clone(),
            column: it.column.clone(),
            priority: it.priority.clone(),
            title: it.title.clone(),
            tags: it.tags.clone(),
            target: it.target.clone(),
            updated_at: it.updated_at.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardStatsEntry {
    pub board_id: String,
    pub title: String,
    pub total: usize,
    pub open: usize,
    pub closed: usize,
    pub by_column: BTreeMap<String, usize>,
    pub by_priority: BTreeMap<String, usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueStatsSummary {
    pub total: usize,
    pub open: usize,
    pub closed: usize,
    pub boards: Vec<BoardStatsEntry>,
}

/// 按多维度条件过滤、排序并分页返回看板卡片（同时返回分页前总命中数）。
pub fn filter_issues(bundle: &WorkspaceBundle, filter: &IssueListFilter) -> (Vec<IssueEntry>, usize) {
    let mut matched = Vec::new();
    let query_lc = filter.query.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_lowercase);
    let author_lc = filter.author.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_lowercase);
    let since_str = filter.since.as_deref().map(str::trim).filter(|s| !s.is_empty());

    for bd in &bundle.ir.boards {
        if !filter.boards.is_empty()
            && !filter.boards.iter().any(|b| b.eq_ignore_ascii_case(&bd.id))
        {
            continue;
        }
        for it in effective_board_issues(bd, &bundle.issues, &bundle.state.decisions) {
            if !filter.columns.is_empty()
                && !filter
                    .columns
                    .iter()
                    .any(|c| c.eq_ignore_ascii_case(&it.column))
            {
                continue;
            }
            if !filter.exclude_columns.is_empty()
                && filter
                    .exclude_columns
                    .iter()
                    .any(|c| c.eq_ignore_ascii_case(&it.column))
            {
                continue;
            }
            if !filter.priorities.is_empty()
                && !filter
                    .priorities
                    .iter()
                    .any(|p| p.eq_ignore_ascii_case(&it.priority))
            {
                continue;
            }
            let is_term = bd
                .columns
                .iter()
                .find(|c| c.id == it.column)
                .is_some_and(|c| c.terminal);
            if filter.open && is_term {
                continue;
            }
            if filter.closed && !is_term {
                continue;
            }
            if !filter.tags.is_empty() {
                let tag_hit = if filter.tag_all {
                    filter
                        .tags
                        .iter()
                        .all(|want| it.tags.iter().any(|t| t.eq_ignore_ascii_case(want)))
                } else {
                    filter
                        .tags
                        .iter()
                        .any(|want| it.tags.iter().any(|t| t.eq_ignore_ascii_case(want)))
                };
                if !tag_hit {
                    continue;
                }
            }
            if let Some(ref rf) = filter.target_ref
                && !matches_ref_filter(it.target.as_ref(), rf)
            {
                continue;
            }
            if let Some(ref au) = author_lc {
                let hit = it
                    .author
                    .as_deref()
                    .is_some_and(|a| a.to_lowercase().contains(au));
                if !hit {
                    continue;
                }
            }
            if let Some(since) = since_str {
                // ISO-8601 / RFC3339 按字典序比较，支持 YYYY-MM-DD 前缀
                if it.updated_at.as_str() < since {
                    continue;
                }
            }
            if let Some(ref q) = query_lc {
                let hit = it.id.to_lowercase().contains(q)
                    || it.title.to_lowercase().contains(q)
                    || it.description.to_lowercase().contains(q)
                    || it
                        .repro_steps
                        .as_deref()
                        .is_some_and(|s| s.to_lowercase().contains(q))
                    || it
                        .resolution
                        .as_deref()
                        .is_some_and(|s| s.to_lowercase().contains(q))
                    || it.tags.iter().any(|t| t.to_lowercase().contains(q));
                if !hit {
                    continue;
                }
            }
            matched.push(it);
        }
    }

    if let Some(ref sort_key) = filter.sort {
        let key = sort_key.trim().to_ascii_lowercase();
        matched.sort_by(|a, b| {
            let ord = match key.as_str() {
                "priority" | "prio" => priority_rank(&a.priority)
                    .cmp(&priority_rank(&b.priority))
                    .then_with(|| a.id.cmp(&b.id)),
                "updated" | "updated_at" | "updatedat" => {
                    a.updated_at.cmp(&b.updated_at).then_with(|| a.id.cmp(&b.id))
                }
                "created" | "created_at" | "createdat" => {
                    a.created_at.cmp(&b.created_at).then_with(|| a.id.cmp(&b.id))
                }
                "column" | "col" => a.column.cmp(&b.column).then_with(|| a.id.cmp(&b.id)),
                _ => a.id.cmp(&b.id),
            };
            if filter.desc {
                ord.reverse()
            } else {
                ord
            }
        });
    } else if filter.desc {
        matched.reverse();
    }

    let total_matched = matched.len();
    let paged = paginate(matched, filter.offset, filter.limit);
    (paged, total_matched)
}

/// 按 ID（大小写不敏感）精确检索单张卡片详情。
pub fn find_issue_by_id(bundle: &WorkspaceBundle, issue_id: &str) -> Option<IssueEntry> {
    let want = issue_id.trim();
    for bd in &bundle.ir.boards {
        for it in effective_board_issues(bd, &bundle.issues, &bundle.state.decisions) {
            if it.id.eq_ignore_ascii_case(want) {
                return Some(it);
            }
        }
    }
    None
}

/// 汇总各看板按列与优先级的统计分布。
pub fn compute_issue_stats(bundle: &WorkspaceBundle, boards_filter: &[String]) -> IssueStatsSummary {
    let mut boards = Vec::new();
    let mut total = 0usize;
    let mut open = 0usize;
    let mut closed = 0usize;

    for bd in &bundle.ir.boards {
        if !boards_filter.is_empty()
            && !boards_filter
                .iter()
                .any(|b| b.eq_ignore_ascii_case(&bd.id))
        {
            continue;
        }
        let mut by_column = BTreeMap::new();
        for col in &bd.columns {
            by_column.insert(col.id.clone(), 0usize);
        }
        let mut by_priority = BTreeMap::new();
        let mut b_total = 0usize;
        let mut b_open = 0usize;
        let mut b_closed = 0usize;

        for it in effective_board_issues(bd, &bundle.issues, &bundle.state.decisions) {
            b_total += 1;
            let is_term = bd
                .columns
                .iter()
                .find(|c| c.id == it.column)
                .is_some_and(|c| c.terminal);
            if is_term {
                b_closed += 1;
            } else {
                b_open += 1;
            }
            *by_column.entry(it.column).or_insert(0) += 1;
            *by_priority.entry(it.priority).or_insert(0) += 1;
        }

        total += b_total;
        open += b_open;
        closed += b_closed;
        boards.push(BoardStatsEntry {
            board_id: bd.id.clone(),
            title: bd.title.clone(),
            total: b_total,
            open: b_open,
            closed: b_closed,
            by_column,
            by_priority,
        });
    }

    IssueStatsSummary {
        total,
        open,
        closed,
        boards,
    }
}
