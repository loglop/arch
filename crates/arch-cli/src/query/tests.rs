use super::comments::{filter_comments, CommentFilter};
use super::issues::{
    compute_issue_stats, filter_issues, find_issue_by_id, CompactIssue, IssueListFilter,
};
use super::tables::{
    compute_table_group_stats, list_tables, query_table_rows, TableQueryFilter, WhereClause,
};
use super::{normalize_badge, split_csv};
use arch_ir::{
    BoardColumnIr, BoardIr, CommentEntry, CommentTarget, CommentsStore, ConditionExpr,
    DecisionValue, IssueEntry, IssuesStore, RefTarget, TableIr, TableRowIr, WorkspaceIr,
    WorkspaceState,
};
use arch_runtime::WorkspaceBundle;
use std::collections::BTreeMap;

fn sample_bundle() -> WorkspaceBundle {
    let mut ir = WorkspaceIr::default();
    ir.boards.push(BoardIr {
        id: "bug_board".into(),
        title: "缺陷看板".into(),
        kind: "bug".into(),
        prefix: "BUG".into(),
        columns: vec![
            BoardColumnIr { id: "open".into(), title: "待处理".into(), color: String::new(), terminal: false },
            BoardColumnIr { id: "verify".into(), title: "待验收".into(), color: String::new(), terminal: false },
            BoardColumnIr { id: "done".into(), title: "已完成".into(), color: String::new(), terminal: true },
        ],
        priorities: vec!["P0".into(), "P1".into(), "P2".into()],
        tags: vec!["map".into(), "ui".into(), "audio".into()],
        items: vec![],
        span: None,
    });
    ir.tables.push(TableIr {
        id: "parity_maps".into(),
        title: "地图对齐清单".into(),
        columns: vec!["分类".into(), "ROM ID".into(), "名称".into(), "状态".into()],
        rows: vec![
            TableRowIr {
                id: "MAP_01".into(),
                cells: vec!["城镇主图".into(), "0x01".into(), "拉多镇".into(), "[已对齐]".into()],
                when: None,
                refs: vec![],
                code: vec![],
                code_refs: vec![],
                span: None,
            },
            TableRowIr {
                id: "MAP_2A".into(),
                cells: vec!["城镇室内".into(), "0x2A".into(), "罗克镇 · 旅馆".into(), "[部分]".into()],
                when: None,
                refs: vec![],
                code: vec![],
                code_refs: vec![],
                span: None,
            },
            TableRowIr {
                id: "MAP_99".into(),
                cells: vec!["迷宫地宫".into(), "0x99".into(), "沙漠地宫".into(), "[缺失]".into()],
                when: Some(ConditionExpr::Eq {
                    name: "mode".into(),
                    value: DecisionValue::String("full".into()),
                }),
                refs: vec![],
                code: vec![],
                code_refs: vec![],
                span: None,
            },
        ],
        span: None,
    });

    let issues = IssuesStore {
        schema_version: 1,
        issues: vec![
            IssueEntry {
                id: "BUG-001".into(),
                board_id: "bug_board".into(),
                title: "门碰撞卡死".into(),
                column: "open".into(),
                priority: "P0".into(),
                tags: vec!["map".into(), "physics".into()],
                description: "拉多镇木门触发卡住".into(),
                repro_steps: Some("走到门前按确认".into()),
                target: Some(RefTarget { diagram: "parity_maps".into(), element: Some("MAP_01".into()) }),
                author: Some("poppy".into()),
                created_at: "2026-12-01T10:00:00Z".into(),
                updated_at: "2026-12-04T10:00:00Z".into(),
                resolution: None,
            },
            IssueEntry {
                id: "BUG-002".into(),
                board_id: "bug_board".into(),
                title: "暗色主题对比度".into(),
                column: "verify".into(),
                priority: "P1".into(),
                tags: vec!["ui".into()],
                description: "看板头部颜色偏亮".into(),
                repro_steps: None,
                target: None,
                author: Some("alice".into()),
                created_at: "2026-12-02T10:00:00Z".into(),
                updated_at: "2026-12-05T10:00:00Z".into(),
                resolution: Some("已替换为 slate-900 token".into()),
            },
            IssueEntry {
                id: "BUG-003".into(),
                board_id: "bug_board".into(),
                title: "BGM 音轨错位".into(),
                column: "done".into(),
                priority: "P2".into(),
                tags: vec!["audio".into(), "map".into()],
                description: "已对齐 Bank 29".into(),
                repro_steps: None,
                target: None,
                author: Some("poppy".into()),
                created_at: "2026-12-03T10:00:00Z".into(),
                updated_at: "2026-12-06T10:00:00Z".into(),
                resolution: Some("已修复".into()),
            },
        ],
    };

    let comments = CommentsStore {
        schema_version: 1,
        comments: vec![
            CommentEntry {
                id: "cmt_01".into(),
                status: "open".into(),
                created_at: "2026-12-05T01:00:00Z".into(),
                author: Some("poppy".into()),
                active_decisions: BTreeMap::new(),
                target: CommentTarget::TableRow { table: "parity_maps".into(), row_id: "MAP_2A".into() },
                body: "旅馆名称需要核对".into(),
                resolution: None,
            },
            CommentEntry {
                id: "cmt_02".into(),
                status: "resolved".into(),
                created_at: "2026-12-05T02:00:00Z".into(),
                author: Some("poppy".into()),
                active_decisions: BTreeMap::new(),
                target: CommentTarget::Node { diagram: "overview".into(), id: "N1".into() },
                body: "节点连线已补全".into(),
                resolution: None,
            },
        ],
    };

    let mut decisions = BTreeMap::new();
    decisions.insert("mode".into(), DecisionValue::String("lite".into()));

    WorkspaceBundle {
        ir,
        state: WorkspaceState {
            decisions,
            ..Default::default()
        },
        comments,
        issues,
        metrics: BTreeMap::new(),
    }
}

#[test]
fn issues_multi_filter_sort_compact_and_stats() {
    let bundle = sample_bundle();

    // 多优先级 + 排除列 + 按更新时间倒序
    let (items, total) = filter_issues(
        &bundle,
        &IssueListFilter {
            priorities: split_csv(Some("p0,P1")),
            exclude_columns: vec!["done".into()],
            sort: Some("updated".into()),
            desc: true,
            ..Default::default()
        },
    );
    assert_eq!(total, 2);
    assert_eq!(items[0].id, "BUG-002");
    assert_eq!(items[1].id, "BUG-001");
    assert_eq!(CompactIssue::from(&items[0]).title, "暗色主题对比度");

    // 标签全匹配 + 跨图引用过滤 + 大小写不敏感单卡检索
    let (tag_hits, _) = filter_issues(
        &bundle,
        &IssueListFilter {
            tags: split_csv(Some("map,physics")),
            tag_all: true,
            target_ref: Some("@parity_maps#MAP_01".into()),
            ..Default::default()
        },
    );
    assert_eq!(tag_hits.len(), 1);
    assert_eq!(tag_hits[0].id, "BUG-001");
    assert_eq!(find_issue_by_id(&bundle, "bug-002").unwrap().column, "verify");

    // 统计汇总
    let stats = compute_issue_stats(&bundle, &[]);
    assert_eq!((stats.total, stats.open, stats.closed), (3, 2, 1));
    assert_eq!(stats.boards[0].by_column.get("verify"), Some(&1));
}

#[test]
fn comments_diagram_and_keyword_filtering() {
    let bundle = sample_bundle();
    let (hits, total) = filter_comments(
        &bundle,
        &CommentFilter {
            open: true,
            diagrams: vec!["parity_maps".into()],
            query: Some("旅馆".into()),
            ..Default::default()
        },
    );
    assert_eq!(total, 1);
    assert_eq!(hits[0].entry.id, "cmt_01");
}

#[test]
fn table_query_where_status_select_and_group_stats() {
    let bundle = sample_bundle();
    assert_eq!(normalize_badge("[部分]"), "部分");
    assert_eq!(list_tables(&bundle)[0].active_rows, 2);
    assert_eq!(list_tables(&bundle)[0].total_rows, 3);

    // 徽章状态过滤 + 列投影 + 分支控制
    let (rows, total) = query_table_rows(
        &bundle,
        &TableQueryFilter {
            tables: vec!["parity_maps".into()],
            statuses: split_csv(Some("部分,缺失")),
            wheres: vec![WhereClause::parse("名称~罗克").unwrap()],
            select: split_csv(Some("ROM ID,名称")),
            ..Default::default()
        },
    );
    assert_eq!(total, 1);
    assert_eq!(rows[0].row_id, "MAP_2A");
    assert_eq!(rows[0].columns, vec!["ROM ID", "名称"]);
    assert_eq!(rows[0].cells, vec!["0x2A", "罗克镇 · 旅馆"]);

    // 包含未激活分支后做按状态分组统计
    let stats = compute_table_group_stats(
        &bundle,
        &TableQueryFilter {
            tables: vec!["parity_maps".into()],
            include_inactive: true,
            ..Default::default()
        },
        "状态",
    );
    assert_eq!(stats.total_rows, 3);
    assert_eq!(stats.groups.get("已对齐"), Some(&1));
    assert_eq!(stats.groups.get("部分"), Some(&1));
    assert_eq!(stats.groups.get("缺失"), Some(&1));
}
