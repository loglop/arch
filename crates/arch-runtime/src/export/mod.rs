pub mod archive;
pub mod html_shell;
pub mod markdown;
pub mod svg;

#[cfg(feature = "fs")]
use arch_ir::parse_inline_media_refs;
use arch_ir::{CommentsStore, DecisionValue, IssuesStore, WorkspaceIr};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

pub const DIR_GRAPHS: &str = "01-架构与拓扑图";
pub const DIR_MODELS: &str = "02-时间轴与模型";
pub const DIR_DOCS: &str = "03-联动表与文档";
pub const DIR_ASSETS: &str = "assets";

pub use archive::export_zip_bytes;
#[cfg(feature = "fs")]
pub use archive::write_export_dir;
pub use markdown::{export_single_markdown, export_single_markdown_with_issues};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportOptions {
    /// Prefer Plan B (static SVG diagrams embedded via standard Markdown image syntax).
    /// When false, or when a specific diagram cannot be rendered, gracefully falls back to Plan A (pure GFM).
    pub include_svg: bool,
    /// Include self-contained zero-CORS offline `index.html` viewer shell.
    pub include_html_shell: bool,
    /// Include review comments (both open and resolved).
    pub include_comments: bool,
    /// Optional active preset name for metadata header.
    pub preset_name: Option<String>,
}

impl Default for ExportOptions {
    fn default() -> Self {
        Self {
            include_svg: true,
            include_html_shell: true,
            include_comments: true,
            preset_name: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportNavItem {
    pub id: String,
    pub kind: String,
    pub title: String,
    /// Relative path from export root, e.g. `01-架构与拓扑图/checkout_flow.md`
    pub path: String,
    pub has_svg: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportNavGroup {
    pub title: String,
    pub items: Vec<ExportNavItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportStats {
    pub doc_count: usize,
    pub svg_count: usize,
    pub total_files: usize,
    pub fallback_diagrams: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct ExportFile {
    /// Relative path inside the export root directory (POSIX forward slashes)
    pub rel_path: String,
    pub content: Vec<u8>,
    pub is_markdown: bool,
}

#[derive(Debug, Clone)]
pub struct ExportBundle {
    pub root_dir_name: String,
    pub zip_filename: String,
    pub files: Vec<ExportFile>,
    pub nav_groups: Vec<ExportNavGroup>,
    pub stats: ExportStats,
}

#[derive(Debug, Clone)]
pub(crate) struct DiagramRoute {
    pub title: String,
    pub rel_md_path: String,
}

pub fn sanitize_slug(input: &str) -> String {
    let mut out = String::new();
    let mut prev_sep = false;
    for ch in input.chars() {
        if ch.is_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch);
            prev_sep = false;
        } else if !prev_sep && !out.is_empty() {
            out.push('-');
            prev_sep = true;
        }
    }
    let trimmed = out.trim_matches(['-', '_']).to_string();
    if trimmed.is_empty() {
        "arch-export".to_string()
    } else {
        trimmed
    }
}

fn try_render_svg<F>(enabled: bool, f: F) -> Option<String>
where
    F: FnOnce() -> Option<String>,
{
    if !enabled {
        return None;
    }
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)).ok().flatten()?;
    let trimmed = res.trim();
    if trimmed.starts_with("<svg") && trimmed.contains("</svg>") {
        Some(res)
    } else {
        None
    }
}

/// Build the complete export bundle (standard GFM tree + optional static SVGs + offline HTML shell).
pub fn build_export_bundle(
    ir: &WorkspaceIr,
    decisions: &BTreeMap<String, DecisionValue>,
    comments: &CommentsStore,
    opts: &ExportOptions,
) -> ExportBundle {
    build_export_bundle_with_issues(ir, decisions, comments, &IssuesStore::default(), opts)
}

/// Build export bundle including live sidecar board issues from `.arch/issues.json`.
pub fn build_export_bundle_with_issues(
    ir: &WorkspaceIr,
    decisions: &BTreeMap<String, DecisionValue>,
    comments: &CommentsStore,
    issues: &IssuesStore,
    opts: &ExportOptions,
) -> ExportBundle {
    let slug = sanitize_slug(&ir.meta.title);
    let root_dir_name = format!("{slug}-export");
    let zip_filename = format!("{slug}-export.zip");
    let exported_at = Utc::now().format("%Y-%m-%d %H:%M UTC").to_string();

    // 1. Build route table aligning 1:1 with StudioSidebar outline groups
    let mut routes: BTreeMap<String, DiagramRoute> = BTreeMap::new();
    for g in &ir.graphs {
        routes.insert(
            g.id.clone(),
            DiagramRoute {
                title: g.title.clone(),
                rel_md_path: format!("{DIR_GRAPHS}/{}.md", g.id),
            },
        );
    }
    for t in &ir.timelines {
        routes.insert(
            t.id.clone(),
            DiagramRoute {
                title: t.title.clone(),
                rel_md_path: format!("{DIR_MODELS}/{}.md", t.id),
            },
        );
    }
    for e in &ir.ers {
        routes.insert(
            e.id.clone(),
            DiagramRoute {
                title: e.title.clone(),
                rel_md_path: format!("{DIR_MODELS}/{}.md", e.id),
            },
        );
    }
    for s in &ir.sequences {
        routes.insert(
            s.id.clone(),
            DiagramRoute {
                title: s.title.clone(),
                rel_md_path: format!("{DIR_MODELS}/{}.md", s.id),
            },
        );
    }
    for tb in &ir.tables {
        routes.insert(
            tb.id.clone(),
            DiagramRoute {
                title: tb.title.clone(),
                rel_md_path: format!("{DIR_DOCS}/{}.md", tb.id),
            },
        );
    }
    for d in &ir.docs {
        routes.insert(
            d.id.clone(),
            DiagramRoute {
                title: d.title.clone(),
                rel_md_path: format!("{DIR_DOCS}/{}.md", d.id),
            },
        );
    }
    for bd in &ir.boards {
        routes.insert(
            bd.id.clone(),
            DiagramRoute {
                title: bd.title.clone(),
                rel_md_path: format!("{DIR_DOCS}/{}.md", bd.id),
            },
        );
    }
    for u in &ir.uis {
        routes.insert(
            u.id.clone(),
            DiagramRoute {
                title: u.title.clone(),
                rel_md_path: format!("{DIR_MODELS}/{}.md", u.id),
            },
        );
    }

    // 2. Try rendering static SVGs for diagram types (Plan B -> fallback Plan A)
    let mut svg_files: Vec<ExportFile> = Vec::new();
    let mut rendered_svgs: BTreeSet<String> = BTreeSet::new();
    let mut fallback_diagrams: Vec<String> = Vec::new();

    for g in &ir.graphs {
        match try_render_svg(opts.include_svg, || svg::render_graph_svg(ir, g, decisions)) {
            Some(content) => {
                rendered_svgs.insert(g.id.clone());
                svg_files.push(ExportFile {
                    rel_path: format!("{DIR_ASSETS}/{}.svg", g.id),
                    content: content.into_bytes(),
                    is_markdown: false,
                });
            }
            None => fallback_diagrams.push(g.id.clone()),
        }
    }
    for t in &ir.timelines {
        match try_render_svg(opts.include_svg, || svg::render_timeline_svg(ir, t, decisions)) {
            Some(content) => {
                rendered_svgs.insert(t.id.clone());
                svg_files.push(ExportFile {
                    rel_path: format!("{DIR_ASSETS}/{}.svg", t.id),
                    content: content.into_bytes(),
                    is_markdown: false,
                });
            }
            None => fallback_diagrams.push(t.id.clone()),
        }
    }
    for e in &ir.ers {
        match try_render_svg(opts.include_svg, || svg::render_er_svg(ir, e, decisions)) {
            Some(content) => {
                rendered_svgs.insert(e.id.clone());
                svg_files.push(ExportFile {
                    rel_path: format!("{DIR_ASSETS}/{}.svg", e.id),
                    content: content.into_bytes(),
                    is_markdown: false,
                });
            }
            None => fallback_diagrams.push(e.id.clone()),
        }
    }
    for s in &ir.sequences {
        match try_render_svg(opts.include_svg, || svg::render_sequence_svg(ir, s, decisions)) {
            Some(content) => {
                rendered_svgs.insert(s.id.clone());
                svg_files.push(ExportFile {
                    rel_path: format!("{DIR_ASSETS}/{}.svg", s.id),
                    content: content.into_bytes(),
                    is_markdown: false,
                });
            }
            None => fallback_diagrams.push(s.id.clone()),
        }
    }
    let mut doc_has_svg: BTreeSet<String> = BTreeSet::new();
    for d in &ir.docs {
        d.visit_blocks(&mut |b| {
            if b.kind != "chart" {
                return;
            }
            if !b.when.as_ref().is_none_or(|w| w.evaluate(decisions)) {
                return;
            }
            let Some(spec) = &b.chart else {
                return;
            };
            let title = b.title.as_deref().unwrap_or(&b.id);
            let svg_key = format!("{}__{}", d.id, b.id);
            if let Some(content) = try_render_svg(opts.include_svg, || {
                svg::render_doc_chart_svg(ir, title, spec, decisions)
            }) {
                rendered_svgs.insert(svg_key.clone());
                doc_has_svg.insert(d.id.clone());
                svg_files.push(ExportFile {
                    rel_path: format!("{DIR_ASSETS}/{svg_key}.svg"),
                    content: content.into_bytes(),
                    is_markdown: false,
                });
            }
        });
    }

    // 3. Build outline nav groups (identical to StudioSidebar)
    let mut nav_groups: Vec<ExportNavGroup> = Vec::new();
    if !ir.graphs.is_empty() {
        nav_groups.push(ExportNavGroup {
            title: "架构与拓扑图".into(),
            items: ir
                .graphs
                .iter()
                .map(|g| ExportNavItem {
                    id: g.id.clone(),
                    kind: "graph".into(),
                    title: g.title.clone(),
                    path: format!("{DIR_GRAPHS}/{}.md", g.id),
                    has_svg: rendered_svgs.contains(&g.id),
                })
                .collect(),
        });
    }
    if !ir.timelines.is_empty() || !ir.ers.is_empty() || !ir.sequences.is_empty() {
        let mut items = Vec::new();
        for t in &ir.timelines {
            items.push(ExportNavItem {
                id: t.id.clone(),
                kind: "timeline".into(),
                title: t.title.clone(),
                path: format!("{DIR_MODELS}/{}.md", t.id),
                has_svg: rendered_svgs.contains(&t.id),
            });
        }
        for e in &ir.ers {
            items.push(ExportNavItem {
                id: e.id.clone(),
                kind: "er".into(),
                title: e.title.clone(),
                path: format!("{DIR_MODELS}/{}.md", e.id),
                has_svg: rendered_svgs.contains(&e.id),
            });
        }
        for s in &ir.sequences {
            items.push(ExportNavItem {
                id: s.id.clone(),
                kind: "sequence".into(),
                title: s.title.clone(),
                path: format!("{DIR_MODELS}/{}.md", s.id),
                has_svg: rendered_svgs.contains(&s.id),
            });
        }
        nav_groups.push(ExportNavGroup {
            title: "时间轴与模型".into(),
            items,
        });
    }
    if !ir.tables.is_empty() || !ir.docs.is_empty() || !ir.boards.is_empty() {
        let mut items = Vec::new();
        for tb in &ir.tables {
            items.push(ExportNavItem {
                id: tb.id.clone(),
                kind: "table".into(),
                title: tb.title.clone(),
                path: format!("{DIR_DOCS}/{}.md", tb.id),
                has_svg: false,
            });
        }
        for bd in &ir.boards {
            items.push(ExportNavItem {
                id: bd.id.clone(),
                kind: "board".into(),
                title: bd.title.clone(),
                path: format!("{DIR_DOCS}/{}.md", bd.id),
                has_svg: false,
            });
        }
        for d in &ir.docs {
            items.push(ExportNavItem {
                id: d.id.clone(),
                kind: "doc".into(),
                title: d.title.clone(),
                path: format!("{DIR_DOCS}/{}.md", d.id),
                has_svg: doc_has_svg.contains(&d.id),
            });
        }
        nav_groups.push(ExportNavGroup {
            title: "联动表与文档".into(),
            items,
        });
    }
    if !ir.uis.is_empty() {
        nav_groups.push(ExportNavGroup {
            title: "界面原型".into(),
            items: ir
                .uis
                .iter()
                .map(|u| ExportNavItem {
                    id: u.id.clone(),
                    kind: "ui".into(),
                    title: u.title.clone(),
                    path: format!("{DIR_MODELS}/{}.md", u.id),
                    has_svg: false,
                })
                .collect(),
        });
    }

    // 4. Render all standard GFM Markdown files
    let ctx = markdown::MarkdownContext {
        ir,
        decisions,
        comments,
        issues,
        routes: &routes,
        rendered_svgs: &rendered_svgs,
        nav_groups: &nav_groups,
        opts,
        exported_at: &exported_at,
    };

    let mut md_files: Vec<(String, String)> = Vec::new();
    md_files.push(("README.md".into(), markdown::render_readme(&ctx)));

    for g in &ir.graphs {
        let p = format!("{DIR_GRAPHS}/{}.md", g.id);
        md_files.push((p.clone(), markdown::render_graph_md(&ctx, g, &p)));
    }
    for t in &ir.timelines {
        let p = format!("{DIR_MODELS}/{}.md", t.id);
        md_files.push((p.clone(), markdown::render_timeline_md(&ctx, t, &p)));
    }
    for e in &ir.ers {
        let p = format!("{DIR_MODELS}/{}.md", e.id);
        md_files.push((p.clone(), markdown::render_er_md(&ctx, e, &p)));
    }
    for s in &ir.sequences {
        let p = format!("{DIR_MODELS}/{}.md", s.id);
        md_files.push((p.clone(), markdown::render_sequence_md(&ctx, s, &p)));
    }
    for tb in &ir.tables {
        let p = format!("{DIR_DOCS}/{}.md", tb.id);
        md_files.push((p.clone(), markdown::render_table_md(&ctx, tb, &p)));
    }
    for bd in &ir.boards {
        let p = format!("{DIR_DOCS}/{}.md", bd.id);
        md_files.push((p.clone(), markdown::render_board_md(&ctx, bd, &p)));
    }
    for d in &ir.docs {
        let p = format!("{DIR_DOCS}/{}.md", d.id);
        md_files.push((p.clone(), markdown::render_doc_md(&ctx, d, &p)));
    }
    for u in &ir.uis {
        let p = format!("{DIR_MODELS}/{}.md", u.id);
        md_files.push((p.clone(), markdown::render_ui_md(&ctx, u, &p)));
    }

    // 5. Assemble final file list
    let doc_count = md_files.len();
    let svg_count = svg_files.len();

    let mut files: Vec<ExportFile> = Vec::new();
    if opts.include_html_shell {
        let html = html_shell::render_html_shell(
            &ir.meta.title,
            opts.preset_name.as_deref(),
            &exported_at,
            &nav_groups,
            &md_files,
        );
        files.push(ExportFile {
            rel_path: "index.html".into(),
            content: html.into_bytes(),
            is_markdown: false,
        });
    }

    for (rel_path, md) in md_files {
        files.push(ExportFile {
            rel_path,
            content: md.into_bytes(),
            is_markdown: true,
        });
    }
    files.extend(svg_files);

    // 6. Deduplicated static media asset packaging (only referenced assets under declared mounts when include_svg is enabled)
    #[cfg(feature = "fs")]
    if opts.include_svg && !ir.meta.assets.is_empty() && !ir.workspace_dir.is_empty() {
        let ws_dir = std::path::Path::new(&ir.workspace_dir);
        if ws_dir.is_dir() {
            let mut referenced: BTreeSet<(String, String)> = BTreeSet::new();
            for g in &ir.graphs {
                for n in &g.nodes {
                    if let Some(m) = &n.media {
                        referenced.insert((m.mount.clone(), m.path.clone()));
                    }
                    if let Some(a) = &n.audio {
                        referenced.insert((a.mount.clone(), a.path.clone()));
                    }
                }
            }
            for tb in &ir.tables {
                for r in &tb.rows {
                    for cell in &r.cells {
                        for m in parse_inline_media_refs(cell) {
                            referenced.insert((m.mount, m.path));
                        }
                    }
                }
            }
            for d in &ir.docs {
                d.visit_blocks(&mut |b| {
                    for m in parse_inline_media_refs(&b.content) {
                        referenced.insert((m.mount, m.path));
                    }
                });
            }
            for u in &ir.uis {
                for s in &u.screens {
                    if let Some(note) = &s.note {
                        for m in parse_inline_media_refs(note) {
                            referenced.insert((m.mount, m.path));
                        }
                    }
                    s.visit_nodes(&mut |n| {
                        if let Some(m) = &n.media {
                            referenced.insert((m.mount.clone(), m.path.clone()));
                        }
                        if let Some(note) = &n.note {
                            for m in parse_inline_media_refs(note) {
                                referenced.insert((m.mount, m.path));
                            }
                        }
                        if let Some(tbl) = &n.table {
                            for row in &tbl.rows {
                                for cell in row {
                                    for m in parse_inline_media_refs(cell) {
                                        referenced.insert((m.mount, m.path));
                                    }
                                }
                            }
                        }
                    });
                }
            }
            for (mount, rel_path) in referenced {
                if let Some(mount_rel) = ir.meta.assets.get(&mount)
                    && let Ok(canon_mount) = std::fs::canonicalize(ws_dir.join(mount_rel))
                    && let Ok(canon_target) = std::fs::canonicalize(canon_mount.join(&rel_path))
                    && canon_target.starts_with(&canon_mount)
                    && canon_target.is_file()
                    && let Ok(bytes) = std::fs::read(&canon_target)
                {
                    files.push(ExportFile {
                        rel_path: format!("{DIR_ASSETS}/media/{mount}/{rel_path}"),
                        content: bytes,
                        is_markdown: false,
                    });
                }
            }
        }
    }

    let total_files = files.len();
    ExportBundle {
        root_dir_name,
        zip_filename,
        files,
        nav_groups,
        stats: ExportStats {
            doc_count,
            svg_count,
            total_files,
            fallback_diagrams,
        },
    }
}
