//! ArchDSL 表格（`arch query`）条件查询、列裁剪、排序、分页与分组统计模块。

use crate::query::{normalize_badge, paginate};
use anyhow::{bail, Result};
use arch_ir::{RefTarget, SourceSpan, TableIr};
use arch_runtime::WorkspaceBundle;
use serde::Serialize;
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WhereOp {
    Eq,
    Ne,
    Contains,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WhereClause {
    pub column: String,
    pub op: WhereOp,
    pub value: String,
}

impl WhereClause {
    /// 解析 `col=val`、`col!=val`、`col~substr` 三种条件表达式。
    pub fn parse(raw: &str) -> Result<Self> {
        let s = raw.trim();
        if let Some((col, val)) = s.split_once("!=") {
            return Self::build(col, WhereOp::Ne, val);
        }
        if let Some((col, val)) = s.split_once('~') {
            return Self::build(col, WhereOp::Contains, val);
        }
        if let Some((col, val)) = s.split_once('=') {
            return Self::build(col, WhereOp::Eq, val);
        }
        bail!(
            "Invalid --where expression '{}'. Expected <col>=<val>, <col>!=<val>, or <col>~<substr>",
            raw
        );
    }

    fn build(col: &str, op: WhereOp, val: &str) -> Result<Self> {
        let col = col.trim();
        if col.is_empty() {
            bail!("Empty column selector in --where expression");
        }
        Ok(Self {
            column: col.to_string(),
            op,
            value: val.trim().to_string(),
        })
    }
}

#[derive(Debug, Clone, Default)]
pub struct TableQueryFilter {
    pub tables: Vec<String>,
    pub row_ids: Vec<String>,
    pub wheres: Vec<WhereClause>,
    pub statuses: Vec<String>,
    pub query: Option<String>,
    pub select: Vec<String>,
    pub sort: Option<String>,
    pub desc: bool,
    pub include_inactive: bool,
    pub offset: usize,
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableSummary {
    pub id: String,
    pub title: String,
    pub columns: Vec<String>,
    pub active_rows: usize,
    pub total_rows: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableRowMatch {
    pub table_id: String,
    pub table_title: String,
    pub row_id: String,
    pub columns: Vec<String>,
    pub cells: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub refs: Vec<RefTarget>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub span: Option<SourceSpan>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableGroupStats {
    pub column: String,
    pub total_rows: usize,
    pub groups: BTreeMap<String, usize>,
}

/// 将列名（精确匹配 / 唯一子串匹配）或 0-based 列号解析为列索引。
pub fn resolve_column_index(columns: &[String], selector: &str) -> Option<usize> {
    let sel = selector.trim();
    if sel.is_empty() {
        return None;
    }
    if let Ok(idx) = sel.parse::<usize>() {
        return (idx < columns.len()).then_some(idx);
    }
    let sel_lc = sel.to_lowercase();
    if let Some(idx) = columns.iter().position(|c| c.to_lowercase() == sel_lc) {
        return Some(idx);
    }
    let partial: Vec<usize> = columns
        .iter()
        .enumerate()
        .filter_map(|(i, c)| c.to_lowercase().contains(&sel_lc).then_some(i))
        .collect();
    if partial.len() == 1 {
        Some(partial[0])
    } else {
        None
    }
}

/// 列出工作区全部表格及其列头与行数摘要。
pub fn list_tables(bundle: &WorkspaceBundle) -> Vec<TableSummary> {
    bundle
        .ir
        .tables
        .iter()
        .map(|tbl| {
            let active_rows = tbl
                .rows
                .iter()
                .filter(|r| {
                    r.when
                        .as_ref()
                        .is_none_or(|cond| cond.evaluate(&bundle.state.decisions))
                })
                .count();
            TableSummary {
                id: tbl.id.clone(),
                title: tbl.title.clone(),
                columns: tbl.columns.clone(),
                active_rows,
                total_rows: tbl.rows.len(),
            }
        })
        .collect()
}

fn eval_where(tbl: &TableIr, cells: &[String], clause: &WhereClause) -> bool {
    let Some(idx) = resolve_column_index(&tbl.columns, &clause.column) else {
        return false;
    };
    let raw = cells.get(idx).map(String::as_str).unwrap_or("");
    let norm = normalize_badge(raw).to_lowercase();
    let raw_lc = raw.trim().to_lowercase();
    let want = normalize_badge(&clause.value).to_lowercase();
    match clause.op {
        WhereOp::Eq => norm == want || raw_lc == want,
        WhereOp::Ne => norm != want && raw_lc != want,
        WhereOp::Contains => raw_lc.contains(&want) || norm.contains(&want),
    }
}

/// 按多条件检索表格行，返回 `(分页结果, 分页前总命中数)`。
pub fn query_table_rows(
    bundle: &WorkspaceBundle,
    filter: &TableQueryFilter,
) -> (Vec<TableRowMatch>, usize) {
    let mut matched: Vec<(&TableIr, usize, TableRowMatch)> = Vec::new();
    let query_lc = filter
        .query
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_lowercase);
    let norm_row_ids: Vec<String> = filter
        .row_ids
        .iter()
        .map(|id| id.trim().trim_start_matches('#').to_lowercase())
        .collect();
    let norm_statuses: Vec<String> = filter
        .statuses
        .iter()
        .map(|s| normalize_badge(s).to_lowercase())
        .collect();

    for tbl in &bundle.ir.tables {
        if !filter.tables.is_empty()
            && !filter.tables.iter().any(|t| t.eq_ignore_ascii_case(&tbl.id))
        {
            continue;
        }
        for (row_idx, row) in tbl.rows.iter().enumerate() {
            if !filter.include_inactive
                && row
                    .when
                    .as_ref()
                    .is_some_and(|cond| !cond.evaluate(&bundle.state.decisions))
            {
                continue;
            }
            if !norm_row_ids.is_empty() {
                let rid_lc = row.id.trim_start_matches('#').to_lowercase();
                if !norm_row_ids.contains(&rid_lc) {
                    continue;
                }
            }
            if !filter.wheres.iter().all(|w| eval_where(tbl, &row.cells, w)) {
                continue;
            }
            if !norm_statuses.is_empty() {
                let hit = row.cells.iter().any(|cell| {
                    let norm = normalize_badge(cell).to_lowercase();
                    norm_statuses.contains(&norm)
                });
                if !hit {
                    continue;
                }
            }
            if let Some(ref q) = query_lc {
                let hit = row.id.to_lowercase().contains(q)
                    || row.cells.iter().any(|c| c.to_lowercase().contains(q));
                if !hit {
                    continue;
                }
            }

            matched.push((
                tbl,
                row_idx,
                TableRowMatch {
                    table_id: tbl.id.clone(),
                    table_title: tbl.title.clone(),
                    row_id: row.id.clone(),
                    columns: tbl.columns.clone(),
                    cells: row.cells.clone(),
                    refs: row.refs.clone(),
                    span: row.span.clone(),
                },
            ));
        }
    }

    // 排序（先于列投影，避免排序列未被 --select 选中时无法比较）
    if let Some(ref sort_col) = filter.sort {
        let sort_key = sort_col.trim();
        matched.sort_by(|(ta, _, a), (tb, _, b)| {
            let va = if sort_key.eq_ignore_ascii_case("id") || sort_key.eq_ignore_ascii_case("row_id") {
                a.row_id.as_str()
            } else {
                resolve_column_index(&ta.columns, sort_key)
                    .and_then(|i| a.cells.get(i).map(String::as_str))
                    .unwrap_or("")
            };
            let vb = if sort_key.eq_ignore_ascii_case("id") || sort_key.eq_ignore_ascii_case("row_id") {
                b.row_id.as_str()
            } else {
                resolve_column_index(&tb.columns, sort_key)
                    .and_then(|i| b.cells.get(i).map(String::as_str))
                    .unwrap_or("")
            };
            let ord = normalize_badge(va)
                .cmp(normalize_badge(vb))
                .then_with(|| a.row_id.cmp(&b.row_id));
            if filter.desc { ord.reverse() } else { ord }
        });
    } else if filter.desc {
        matched.reverse();
    }

    let total = matched.len();
    let paged = paginate(matched, filter.offset, filter.limit);

    // 列投影（--select）
    let out = paged
        .into_iter()
        .map(|(tbl, _, mut item)| {
            if !filter.select.is_empty() {
                let idxs: Vec<usize> = filter
                    .select
                    .iter()
                    .filter_map(|sel| resolve_column_index(&tbl.columns, sel))
                    .collect();
                if !idxs.is_empty() {
                    item.columns = idxs.iter().map(|&i| tbl.columns[i].clone()).collect();
                    item.cells = idxs
                        .iter()
                        .map(|&i| item.cells.get(i).cloned().unwrap_or_default())
                        .collect();
                }
            }
            item
        })
        .collect();

    (out, total)
}

/// 对命中的表格行按指定列做分组统计（如 `--stats 状态` 或 `--stats 分类`）。
pub fn compute_table_group_stats(
    bundle: &WorkspaceBundle,
    filter: &TableQueryFilter,
    group_col: &str,
) -> TableGroupStats {
    let mut full_filter = filter.clone();
    full_filter.offset = 0;
    full_filter.limit = None;
    full_filter.select.clear();
    let (rows, total) = query_table_rows(bundle, &full_filter);
    let mut groups: BTreeMap<String, usize> = BTreeMap::new();
    for row in rows {
        let key = if group_col.eq_ignore_ascii_case("table") {
            row.table_id
        } else if let Some(idx) = resolve_column_index(&row.columns, group_col) {
            let v = row.cells.get(idx).map(String::as_str).unwrap_or("");
            normalize_badge(v).to_string()
        } else {
            "(未匹配列)".to_string()
        };
        *groups.entry(key).or_insert(0) += 1;
    }
    TableGroupStats {
        column: group_col.to_string(),
        total_rows: total,
        groups,
    }
}
