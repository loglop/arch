use arch_ir::{CommentEntry, CommentResolution, CommentTarget, CommentsStore};
use arch_runtime::export::{DIR_ASSETS, DIR_DOCS, DIR_GRAPHS, DIR_MODELS};
use arch_runtime::{
    build_export_bundle, export_zip_bytes, load_workspace_bundle, ExportOptions,
};
use std::collections::{BTreeMap, BTreeSet};
use std::io::Cursor;
use std::path::PathBuf;

fn showcase_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../examples/order-platform-showcase")
}

fn sample_comments() -> CommentsStore {
    CommentsStore {
        schema_version: 1,
        comments: vec![
            CommentEntry {
                id: "c_open_01".into(),
                status: "open".into(),
                created_at: "2026-12-03T10:00:00Z".into(),
                author: Some("Reviewer A".into()),
                active_decisions: BTreeMap::new(),
                target: CommentTarget::Node {
                    diagram: "checkout_flow".into(),
                    id: "N_ORD".into(),
                },
                body: "请补充订单状态机幂等异常分支说明".into(),
                resolution: None,
            },
            CommentEntry {
                id: "c_done_02".into(),
                status: "resolved".into(),
                created_at: "2026-12-02T09:30:00Z".into(),
                author: Some("Reviewer B".into()),
                active_decisions: BTreeMap::new(),
                target: CommentTarget::TableRow {
                    table: "task_catalog".into(),
                    row_id: "T_ORD".into(),
                },
                body: "核对订单核心服务落库清单".into(),
                resolution: Some(CommentResolution {
                    resolved_at: "2026-12-02T14:20:00Z".into(),
                    note: Some("已对齐 orders / order_items 主表契约".into()),
                }),
            },
        ],
    }
}

#[test]
fn export_showcase_plan_b_zip_matches_outline_and_roundtrips() {
    let loaded = load_workspace_bundle(&showcase_dir()).expect("load showcase");
    let comments = sample_comments();
    let opts = ExportOptions {
        include_svg: true,
        include_html_shell: true,
        include_comments: true,
        preset_name: Some("推荐演进基线".into()),
    };

    let bundle = build_export_bundle(&loaded.ir, &loaded.state.decisions, &comments, &opts);
    let paths: BTreeSet<&str> = bundle.files.iter().map(|f| f.rel_path.as_str()).collect();

    // Exact StudioSidebar hierarchy
    let expected = [
        "index.html",
        "README.md",
        &format!("{DIR_GRAPHS}/checkout_flow.md"),
        &format!("{DIR_GRAPHS}/batch_dag.md"),
        &format!("{DIR_MODELS}/daily_schedule.md"),
        &format!("{DIR_MODELS}/release_roadmap.md"),
        &format!("{DIR_MODELS}/er_model.md"),
        &format!("{DIR_MODELS}/checkout_seq.md"),
        &format!("{DIR_MODELS}/order_console.md"),
        &format!("{DIR_DOCS}/task_catalog.md"),
        &format!("{DIR_DOCS}/delivery_board.md"),
        &format!("{DIR_DOCS}/arch_notes.md"),
        &format!("{DIR_DOCS}/delivery_summary.md"),
        &format!("{DIR_ASSETS}/checkout_flow.svg"),
        &format!("{DIR_ASSETS}/order_core_detail.svg"),
        &format!("{DIR_ASSETS}/batch_dag.svg"),
        &format!("{DIR_ASSETS}/daily_schedule.svg"),
        &format!("{DIR_ASSETS}/release_roadmap.svg"),
        &format!("{DIR_ASSETS}/er_model.svg"),
        &format!("{DIR_ASSETS}/checkout_seq.svg"),
        &format!("{DIR_ASSETS}/arch_notes__preset_effort.svg"),
        &format!("{DIR_ASSETS}/arch_notes__decision_effort.svg"),
        &format!("{DIR_ASSETS}/delivery_summary__scope_status.svg"),
        &format!("{DIR_ASSETS}/delivery_summary__board_status.svg"),
        &format!("{DIR_ASSETS}/delivery_summary__overall_parity.svg"),
        &format!("{DIR_ASSETS}/media/media/service-icons.svg"),
    ];
    for p in expected {
        assert!(paths.contains(p), "missing exported file: {p}");
    }
    assert_eq!(bundle.stats.svg_count, 12);
    assert!(bundle.stats.fallback_diagrams.is_empty());

    // Verify README includes both open and resolved comments
    let readme = std::str::from_utf8(
        &bundle
            .files
            .iter()
            .find(|f| f.rel_path == "README.md")
            .unwrap()
            .content,
    )
    .unwrap();
    assert!(readme.contains("c_open_01"));
    assert!(readme.contains("请补充订单状态机幂等异常分支说明"));
    assert!(readme.contains("c_done_02"));
    assert!(readme.contains("已对齐 orders / order_items 主表契约"));
    assert!(readme.contains("./01-架构与拓扑图/checkout_flow.md"));

    // Verify graph MD embeds standard Markdown image + relative cross-doc link
    let graph_md = std::str::from_utf8(
        &bundle
            .files
            .iter()
            .find(|f| f.rel_path == format!("{DIR_GRAPHS}/checkout_flow.md"))
            .unwrap()
            .content,
    )
    .unwrap();
    assert!(graph_md.contains("![订单履约核心架构演进](../assets/checkout_flow.svg)"));
    assert!(graph_md.contains("子图:"));
    assert!(graph_md.contains("./order_core_detail.md"));
    assert!(graph_md.contains("../02-时间轴与模型/er_model.md#orders"));
    assert!(graph_md.contains("c_open_01"));

    let sub_md = std::str::from_utf8(
        &bundle
            .files
            .iter()
            .find(|f| f.rel_path == format!("{DIR_GRAPHS}/order_core_detail.md"))
            .unwrap()
            .content,
    )
    .unwrap();
    assert!(sub_md.contains("所属上级节点"));
    assert!(sub_md.contains("./checkout_flow.md#n_ord"));

    // Verify doc MD converts callouts into standard blockquotes (no proprietary [!NOTE] syntax)
    let doc_md = std::str::from_utf8(
        &bundle
            .files
            .iter()
            .find(|f| f.rel_path == format!("{DIR_DOCS}/arch_notes.md"))
            .unwrap()
            .content,
    )
    .unwrap();
    assert!(doc_md.contains("> **[说明]"));
    assert!(!doc_md.contains("[!NOTE]"));
    assert!(doc_md.contains("../01-架构与拓扑图/checkout_flow.md#n_ord"));

    // Verify UI prototype MD renders device badges, hierarchy, embedded GFM table, and navigation flow
    let ui_md = std::str::from_utf8(
        &bundle
            .files
            .iter()
            .find(|f| f.rel_path == format!("{DIR_MODELS}/order_console.md"))
            .unwrap()
            .content,
    )
    .unwrap();
    assert!(ui_md.contains("# 订单与履约控制台 UI 原型"));
    assert!(ui_md.contains("`desktop`"));
    assert!(ui_md.contains("`drawer`"));
    assert!(ui_md.contains("`modal`"));
    assert!(ui_md.contains("`mobile`"));
    assert!(ui_md.contains("| 订单号 |"));
    assert!(ui_md.contains("## 页面流转导航"));
    assert!(ui_md.contains("../01-架构与拓扑图/checkout_flow.md#n_ord"));

    // Verify every SVG is valid well-formed XML wrapper & graph/er SVGs use rounded orthogonal routing
    for f in bundle
        .files
        .iter()
        .filter(|f| f.rel_path.ends_with(".svg"))
    {
        let svg = std::str::from_utf8(&f.content).unwrap();
        assert!(svg.starts_with("<svg "), "bad svg header in {}", f.rel_path);
        assert!(svg.trim_end().ends_with("</svg>"), "bad svg footer in {}", f.rel_path);
        if f.rel_path.ends_with("checkout_flow.svg")
            || f.rel_path.ends_with("batch_dag.svg")
            || f.rel_path.ends_with("er_model.svg")
        {
            assert!(
                svg.contains(r#"stroke-linejoin="round""#),
                "expected orthogonal rounded edges in {}",
                f.rel_path
            );
            assert!(
                !svg.contains(" C "),
                "legacy cubic bezier edge still present in {}",
                f.rel_path
            );
        }
    }

    // Verify HTML shell embeds payload cleanly without unescaped </script>
    let html = std::str::from_utf8(
        &bundle
            .files
            .iter()
            .find(|f| f.rel_path == "index.html")
            .unwrap()
            .content,
    )
    .unwrap();
    assert!(html.contains("window.__ARCH_EXPORT__"));
    assert!(html.contains("01-架构与拓扑图/checkout_flow.md"));

    // Verify ZIP roundtrip with UTF-8 Chinese directory paths
    let zip_bytes = export_zip_bytes(&bundle).expect("zip bytes");
    let mut archive = zip::ZipArchive::new(Cursor::new(zip_bytes)).expect("read zip");
    assert_eq!(archive.len(), bundle.files.len());
    let mut archived_names = BTreeSet::new();
    for i in 0..archive.len() {
        let entry = archive.by_index(i).unwrap();
        archived_names.insert(entry.name().expect("valid utf-8 entry name").into_owned());
    }
    assert!(archived_names.contains(&format!(
        "{}/{DIR_GRAPHS}/checkout_flow.md",
        bundle.root_dir_name
    )));
    assert!(archived_names.contains(&format!("{}/index.html", bundle.root_dir_name)));
}

#[test]
fn export_plan_a_fallback_omits_assets_and_keeps_pure_gfm() {
    let loaded = load_workspace_bundle(&showcase_dir()).expect("load showcase");
    let opts = ExportOptions {
        include_svg: false,
        include_html_shell: true,
        include_comments: true,
        preset_name: None,
    };
    let bundle = build_export_bundle(&loaded.ir, &loaded.state.decisions, &loaded.comments, &opts);
    assert_eq!(bundle.stats.svg_count, 0);
    assert_eq!(bundle.stats.fallback_diagrams.len(), 7);
    assert!(bundle
        .files
        .iter()
        .all(|f| !f.rel_path.starts_with(DIR_ASSETS)));

    let graph_md = std::str::from_utf8(
        &bundle
            .files
            .iter()
            .find(|f| f.rel_path == format!("{DIR_GRAPHS}/checkout_flow.md"))
            .unwrap()
            .content,
    )
    .unwrap();
    assert!(!graph_md.contains("../assets/"));
    assert!(graph_md.contains("## 阶段与节点清单"));
    assert!(graph_md.contains("## 依赖与流转关系"));
}
