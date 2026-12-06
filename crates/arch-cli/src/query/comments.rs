//! 评审评论（`arch comments`）条件过滤与分页模块。

use crate::query::{comment_target_diagram, comment_target_element, paginate};
use arch_runtime::{enrich_comments, EnrichedComment, WorkspaceBundle};

#[derive(Debug, Clone, Default)]
pub struct CommentFilter {
    pub open: bool,
    pub resolved: bool,
    pub diagrams: Vec<String>,
    pub target: Option<String>,
    pub query: Option<String>,
    pub offset: usize,
    pub limit: Option<usize>,
}

/// 过滤并分页评审评论，返回 `(当前页评论列表, 分页前总命中数)`。
pub fn filter_comments(
    bundle: &WorkspaceBundle,
    filter: &CommentFilter,
) -> (Vec<EnrichedComment>, usize) {
    // 若仅指定 --open，复用 enrich_comments 的 open 过滤；否则拉全量后再按条件筛
    let raw = enrich_comments(&bundle.ir, &bundle.comments, filter.open && !filter.resolved);
    let target_lc = filter
        .target
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_lowercase);
    let query_lc = filter
        .query
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_lowercase);

    let mut matched = Vec::new();
    for item in raw {
        if filter.open && item.entry.status != "open" {
            continue;
        }
        if filter.resolved && item.entry.status != "resolved" {
            continue;
        }
        if !filter.diagrams.is_empty() {
            let diag = comment_target_diagram(&item.entry.target);
            if !filter.diagrams.iter().any(|d| d.eq_ignore_ascii_case(diag)) {
                continue;
            }
        }
        if let Some(ref tgt) = target_lc {
            let el = comment_target_element(&item.entry.target)
                .unwrap_or_default()
                .to_lowercase();
            let diag = comment_target_diagram(&item.entry.target).to_lowercase();
            if !el.contains(tgt) && !format!("{diag}#{el}").contains(tgt) {
                continue;
            }
        }
        if let Some(ref q) = query_lc {
            let hit = item.entry.id.to_lowercase().contains(q)
                || item.entry.body.to_lowercase().contains(q)
                || item
                    .entry
                    .author
                    .as_deref()
                    .is_some_and(|a| a.to_lowercase().contains(q))
                || item
                    .entry
                    .resolution
                    .as_ref()
                    .and_then(|r| r.note.as_deref())
                    .is_some_and(|n| n.to_lowercase().contains(q));
            if !hit {
                continue;
            }
        }
        matched.push(item);
    }

    let total = matched.len();
    (paginate(matched, filter.offset, filter.limit), total)
}
