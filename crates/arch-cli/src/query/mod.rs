//! `arch` CLI 统一查询、过滤、排序、分页与聚合统计模块。
//!
//! 覆盖看板任务（`arch issues`）、评审评论（`arch comments`）及表格行检索（`arch query`），
//! 为人工终端与 AI Agent 提供低 token、高精度的条件查询能力。

pub mod comments;
pub mod issues;
pub mod tables;

#[cfg(test)]
mod tests;

use arch_ir::{CommentTarget, RefTarget};

/// 解析逗号分隔的多值参数（去空白、去空串）。
pub fn split_csv(raw: Option<&str>) -> Vec<String> {
    raw.unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .collect()
}

/// 标准化单元格/状态徽章文本：去除首尾空白及单层 `[...]` 徽章方括号。
pub fn normalize_badge(raw: &str) -> &str {
    let s = raw.trim();
    if let Some(inner) = s.strip_prefix('[').and_then(|v| v.strip_suffix(']')) {
        let inner = inner.trim();
        if !inner.is_empty() && !inner.contains('[') && !inner.contains(']') {
            return inner;
        }
    }
    s
}

/// 将优先级标签映射为排序权重（`P0` 最前，未识别标签放最后）。
pub fn priority_rank(priority: &str) -> u8 {
    match priority.trim().to_ascii_uppercase().as_str() {
        "P0" | "CRITICAL" | "BLOCKER" => 0,
        "P1" | "HIGH" => 1,
        "P2" | "MEDIUM" => 2,
        "P3" | "LOW" => 3,
        "P4" => 4,
        _ => 9,
    }
}

/// 格式化跨图引用（`@diagram` 或 `@diagram#element`）。
pub fn format_ref_target(target: &RefTarget) -> String {
    match &target.element {
        Some(el) if !el.is_empty() => format!("@{}#{}", target.diagram, el),
        _ => format!("@{}", target.diagram),
    }
}

/// 判断跨图引用是否匹配过滤表达式（支持 `@diagram`、`diagram`、`@diagram#el`、`diagram#el`）。
pub fn matches_ref_filter(target: Option<&RefTarget>, filter: &str) -> bool {
    let Some(t) = target else {
        return false;
    };
    let needle = filter.trim().trim_start_matches('@');
    if needle.is_empty() {
        return true;
    }
    let needle_lc = needle.to_ascii_lowercase();
    if let Some((diag, el)) = needle_lc.split_once('#') {
        t.diagram.eq_ignore_ascii_case(diag)
            && t.element
                .as_deref()
                .is_some_and(|e| e.to_ascii_lowercase().contains(el))
    } else {
        t.diagram.eq_ignore_ascii_case(&needle_lc)
            || t.element
                .as_deref()
                .is_some_and(|e| e.eq_ignore_ascii_case(&needle_lc))
    }
}

/// 提取评论目标所属的图/表/文档/决策 ID。
pub fn comment_target_diagram(target: &CommentTarget) -> &str {
    match target {
        CommentTarget::Node { diagram, .. }
        | CommentTarget::Edge { diagram, .. }
        | CommentTarget::Group { diagram, .. }
        | CommentTarget::Canvas { diagram, .. } => diagram.as_str(),
        CommentTarget::TableRow { table, .. } => table.as_str(),
        CommentTarget::DocBlock { doc, .. } => doc.as_str(),
        CommentTarget::Decision { id } => id.as_str(),
    }
}

/// 提取评论目标的细粒度元素标识（节点/边/行/块 ID）。
pub fn comment_target_element(target: &CommentTarget) -> Option<String> {
    match target {
        CommentTarget::Node { id, .. }
        | CommentTarget::Group { id, .. }
        | CommentTarget::Decision { id } => Some(id.clone()),
        CommentTarget::Edge { from, to, .. } => Some(format!("{from}->{to}")),
        CommentTarget::TableRow { row_id, .. } => Some(row_id.clone()),
        CommentTarget::DocBlock { block_id, .. } => Some(block_id.clone()),
        CommentTarget::Canvas { group, .. } => group.clone(),
    }
}

/// 原地分页切片（应用 `offset` 与可选 `limit`）。
pub fn paginate<T>(mut items: Vec<T>, offset: usize, limit: Option<usize>) -> Vec<T> {
    if offset >= items.len() {
        return Vec::new();
    }
    if offset > 0 {
        items.drain(0..offset);
    }
    if let Some(lim) = limit {
        items.truncate(lim);
    }
    items
}
