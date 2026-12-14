use super::{svg, DiagramRoute, ExportNavGroup, ExportOptions, DIR_ASSETS};
use crate::effective_board_issues;
use arch_ir::{
    BoardIr, CommentEntry, CommentTarget, CommentsStore, ConditionExpr, DecisionValue, DocBlockIr,
    DocIr, ErIr, GraphIr, IssuesStore, RefTarget, SequenceIr, TableIr, TimelineIr, UiIr, UiNodeIr,
    UiTableDataIr, WorkspaceIr,
};
use std::collections::{BTreeMap, BTreeSet};

pub(crate) struct MarkdownContext<'a> {
    pub ir: &'a WorkspaceIr,
    pub decisions: &'a BTreeMap<String, DecisionValue>,
    pub comments: &'a CommentsStore,
    pub issues: &'a IssuesStore,
    pub routes: &'a BTreeMap<String, DiagramRoute>,
    pub rendered_svgs: &'a BTreeSet<String>,
    pub nav_groups: &'a [ExportNavGroup],
    pub opts: &'a ExportOptions,
    pub exported_at: &'a str,
}

pub(crate) fn escape_cell(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('|', "\\|")
        .replace('\r', "")
        .replace('\n', " ")
        .trim()
        .to_string()
}

pub(crate) fn relative_path(from_file: &str, to_file: &str) -> String {
    let from_parts: Vec<&str> = from_file.split('/').collect();
    let to_parts: Vec<&str> = to_file.split('/').collect();
    let from_dir = &from_parts[..from_parts.len().saturating_sub(1)];
    let to_dir = &to_parts[..to_parts.len().saturating_sub(1)];
    let to_name = to_parts.last().copied().unwrap_or(to_file);

    let mut common = 0usize;
    while common < from_dir.len() && common < to_dir.len() && from_dir[common] == to_dir[common] {
        common += 1;
    }

    let mut out: Vec<String> = Vec::new();
    for _ in common..from_dir.len() {
        out.push("..".into());
    }
    for seg in &to_dir[common..] {
        out.push((*seg).to_string());
    }
    out.push(to_name.to_string());

    let joined = out.join("/");
    if joined.starts_with("../") {
        joined
    } else {
        format!("./{joined}")
    }
}

fn format_ref_link(ctx: &MarkdownContext<'_>, target: &RefTarget, from_file: &str) -> String {
    if let Some(route) = ctx.routes.get(&target.diagram) {
        let rel = relative_path(from_file, &route.rel_md_path);
        match &target.element {
            Some(el) => format!("[{}#{}]({}#{})", route.title, el, rel, el.to_lowercase()),
            None => format!("[{}]({})", route.title, rel),
        }
    } else {
        match &target.element {
            Some(el) => format!("`@{}#{}`", target.diagram, el),
            None => format!("`@{}`", target.diagram),
        }
    }
}

fn format_refs_list(ctx: &MarkdownContext<'_>, refs: &[RefTarget], from_file: &str) -> String {
    if refs.is_empty() {
        return "-".into();
    }
    refs.iter()
        .map(|r| format_ref_link(ctx, r, from_file))
        .collect::<Vec<_>>()
        .join(" / ")
}

fn is_ident_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'-'
}

fn format_code_anchors_md(code_refs: &[arch_ir::CodeAnchorIr], raw_code: &[String]) -> String {
    if !code_refs.is_empty() {
        return code_refs
            .iter()
            .map(|a| escape_cell(&arch_ir::format_code_anchor_markdown(a)))
            .collect::<Vec<_>>()
            .join(", ");
    }
    raw_code
        .iter()
        .map(|c| format!("`{}`", escape_cell(c)))
        .collect::<Vec<_>>()
        .join(", ")
}

/// Rewrite inline `@diagram#element`, `@diagram`, and `@code(...)` references in prose into standard Markdown links.
pub(crate) fn rewrite_inline_refs(
    ctx: &MarkdownContext<'_>,
    text: &str,
    from_file: &str,
) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut i = 0usize;

    while i < bytes.len() {
        if bytes[i] == b'@' {
            let prev_is_ident = i > 0 && (is_ident_char(bytes[i - 1]) || bytes[i - 1] == b'.');
            if !prev_is_ident {
                let d_start = i + 1;
                let mut d_end = d_start;
                while d_end < bytes.len() && is_ident_char(bytes[d_end]) {
                    d_end += 1;
                }
                if d_end > d_start {
                    let diag = &text[d_start..d_end];
                    let is_inline_macro =
                        d_end < bytes.len() && bytes[d_end] == b'(' && matches!(diag, "code" | "img" | "audio");
                    if !is_inline_macro
                        && let Some(route) = ctx.routes.get(diag)
                    {
                        let mut next_i = d_end;
                        let mut elem: Option<&str> = None;
                        if d_end < bytes.len() && bytes[d_end] == b'#' {
                            let e_start = d_end + 1;
                            let mut e_end = e_start;
                            while e_end < bytes.len() && is_ident_char(bytes[e_end]) {
                                e_end += 1;
                            }
                            if e_end > e_start {
                                elem = Some(&text[e_start..e_end]);
                                next_i = e_end;
                            }
                        }
                        let rel = relative_path(from_file, &route.rel_md_path);
                        match elem {
                            Some(el) => out.push_str(&format!(
                                "[{}#{}]({}#{})",
                                route.title,
                                el,
                                rel,
                                el.to_lowercase()
                            )),
                            None => out.push_str(&format!("[{}]({})", route.title, rel)),
                        }
                        i = next_i;
                        continue;
                    }
                }
            }
        }
        let ch = text[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    arch_ir::rewrite_inline_code_refs_markdown(&out, &ctx.ir.meta)
}

fn comment_diagram_id(target: &CommentTarget) -> Option<&str> {
    match target {
        CommentTarget::Node { diagram, .. }
        | CommentTarget::Edge { diagram, .. }
        | CommentTarget::Group { diagram, .. }
        | CommentTarget::Canvas { diagram, .. } => Some(diagram.as_str()),
        CommentTarget::TableRow { table, .. } => Some(table.as_str()),
        CommentTarget::DocBlock { doc, .. } => Some(doc.as_str()),
        CommentTarget::Decision { .. } => None,
    }
}

fn format_comment_target(
    ctx: &MarkdownContext<'_>,
    target: &CommentTarget,
    from_file: &str,
) -> String {
    match target {
        CommentTarget::Node { diagram, id } => format_ref_link(
            ctx,
            &RefTarget {
                diagram: diagram.clone(),
                element: Some(id.clone()),
            },
            from_file,
        ),
        CommentTarget::Group { diagram, id } => format_ref_link(
            ctx,
            &RefTarget {
                diagram: diagram.clone(),
                element: Some(id.clone()),
            },
            from_file,
        ),
        CommentTarget::Edge {
            diagram, from, to, ..
        } => {
            let base = format_ref_link(
                ctx,
                &RefTarget {
                    diagram: diagram.clone(),
                    element: None,
                },
                from_file,
            );
            format!("{base} (`{from} -> {to}`)")
        }
        CommentTarget::TableRow { table, row_id } => format_ref_link(
            ctx,
            &RefTarget {
                diagram: table.clone(),
                element: Some(row_id.clone()),
            },
            from_file,
        ),
        CommentTarget::DocBlock { doc, block_id } => format_ref_link(
            ctx,
            &RefTarget {
                diagram: doc.clone(),
                element: Some(block_id.clone()),
            },
            from_file,
        ),
        CommentTarget::Decision { id } => format!("决策 `{id}`"),
        CommentTarget::Canvas { diagram, group, .. } => {
            let base = format_ref_link(
                ctx,
                &RefTarget {
                    diagram: diagram.clone(),
                    element: group.clone(),
                },
                from_file,
            );
            format!("{base}（画布批注）")
        }
    }
}

fn append_comments_section(
    md: &mut String,
    ctx: &MarkdownContext<'_>,
    list: &[&CommentEntry],
    heading: &str,
    from_file: &str,
    show_empty: bool,
) {
    if !ctx.opts.include_comments {
        return;
    }
    if list.is_empty() && !show_empty {
        return;
    }
    let open: Vec<&CommentEntry> = list.iter().copied().filter(|c| c.status == "open").collect();
    let resolved: Vec<&CommentEntry> = list
        .iter()
        .copied()
        .filter(|c| c.status != "open")
        .collect();

    md.push_str(&format!("## {heading}\n\n"));
    if list.is_empty() {
        md.push_str("暂无评审评论。\n\n");
        return;
    }

    if !open.is_empty() {
        md.push_str(&format!("### 待处理 ({})\n\n", open.len()));
        md.push_str("| 编号 | 关联位置 | 评论内容 | 作者 / 时间 |\n");
        md.push_str("| :--- | :--- | :--- | :--- |\n");
        for c in open {
            let who = c.author.as_deref().unwrap_or("-");
            let meta = format!("{} ({})", who, short_ts(&c.created_at));
            md.push_str(&format!(
                "| `{}` | {} | {} | {} |\n",
                escape_cell(&c.id),
                format_comment_target(ctx, &c.target, from_file),
                escape_cell(&c.body),
                escape_cell(&meta),
            ));
        }
        md.push('\n');
    }

    if !resolved.is_empty() {
        md.push_str(&format!("### 已解决 ({})\n\n", resolved.len()));
        md.push_str("| 编号 | 关联位置 | 评论内容 | 解决说明 | 解决时间 |\n");
        md.push_str("| :--- | :--- | :--- | :--- | :--- |\n");
        for c in resolved {
            let note = c
                .resolution
                .as_ref()
                .and_then(|r| r.note.as_deref())
                .unwrap_or("-");
            let resolved_at = c
                .resolution
                .as_ref()
                .map(|r| short_ts(&r.resolved_at))
                .unwrap_or_else(|| "-".into());
            md.push_str(&format!(
                "| `{}` | {} | {} | {} | {} |\n",
                escape_cell(&c.id),
                format_comment_target(ctx, &c.target, from_file),
                escape_cell(&c.body),
                escape_cell(note),
                escape_cell(&resolved_at),
            ));
        }
        md.push('\n');
    }
}

fn short_ts(ts: &str) -> String {
    ts.get(0..16).unwrap_or(ts).replace('T', " ")
}

fn decision_display_value(
    ir: &WorkspaceIr,
    decision_id: &str,
    val: Option<&DecisionValue>,
) -> String {
    let Some(val) = val else {
        return "-".into();
    };
    let def = ir.decisions.iter().find(|d| d.id == decision_id);
    match val {
        DecisionValue::List(items) => {
            if items.is_empty() {
                return "-".into();
            }
            items
                .iter()
                .map(|id| {
                    def.and_then(|d| d.options.iter().find(|o| &o.id == id))
                        .map(|o| format!("{} (`{}`)", o.label, o.id))
                        .unwrap_or_else(|| format!("`{id}`"))
                })
                .collect::<Vec<_>>()
                .join(", ")
        }
        _ => {
            let raw = val.as_str().unwrap_or("-");
            def.and_then(|d| d.options.iter().find(|o| o.id == raw))
                .map(|o| format!("{} (`{}`)", o.label, o.id))
                .unwrap_or_else(|| format!("`{raw}`"))
        }
    }
}

pub(crate) fn render_readme(ctx: &MarkdownContext<'_>) -> String {
    let mut md = String::new();
    md.push_str(&format!("# {}\n\n", ctx.ir.meta.title));
    if let Some(desc) = &ctx.ir.meta.description
        && !desc.trim().is_empty()
    {
        md.push_str(desc.trim());
        md.push_str("\n\n");
    }

    md.push_str("> ");
    if let Some(preset) = &ctx.opts.preset_name {
        md.push_str(&format!("**当前预设**：`{preset}` · "));
    }
    md.push_str(&format!(
        "**导出时间**：{} · **图形模式**：{}\n\n",
        ctx.exported_at,
        if ctx.opts.include_svg && !ctx.rendered_svgs.is_empty() {
            "标准 Markdown + 静态 SVG 矢量图"
        } else {
            "纯标准 Markdown"
        }
    ));

    // Directory index matching StudioSidebar
    md.push_str("## 项目文档目录\n\n");
    for group in ctx.nav_groups {
        md.push_str(&format!("### {}\n\n", group.title));
        for item in &group.items {
            md.push_str(&format!(
                "- [{}](./{}) (`{}`)\n",
                item.title, item.path, item.id
            ));
        }
        md.push('\n');
    }

    // Active decision state table
    if !ctx.ir.decisions.is_empty() {
        md.push_str("## 当前决策状态\n\n");
        md.push_str("| 确认点 | 当前选择 | 状态 | 责任方 | 说明 |\n");
        md.push_str("| :--- | :--- | :---: | :--- | :--- |\n");
        for d in &ctx.ir.decisions {
            let val_str = decision_display_value(ctx.ir, &d.id, ctx.decisions.get(&d.id));
            md.push_str(&format!(
                "| **{}** (`{}`) | {} | `{}` | {} | {} |\n",
                escape_cell(&d.title),
                escape_cell(&d.id),
                escape_cell(&val_str),
                escape_cell(&d.status),
                escape_cell(d.owner.as_deref().unwrap_or("-")),
                escape_cell(d.note.as_deref().unwrap_or("-")),
            ));
        }
        md.push('\n');
    }

    // All review comments (open + resolved)
    let all_comments: Vec<&CommentEntry> = ctx.comments.comments.iter().collect();
    append_comments_section(&mut md, ctx, &all_comments, "评审评论汇总", "README.md", true);

    md
}

fn format_badges(badges: &[String]) -> String {
    if badges.is_empty() {
        "-".into()
    } else {
        badges
            .iter()
            .map(|b| format!("`{}`", escape_cell(b)))
            .collect::<Vec<_>>()
            .join(" ")
    }
}

fn diagram_comments<'a>(ctx: &'a MarkdownContext<'a>, diagram_id: &str) -> Vec<&'a CommentEntry> {
    ctx.comments
        .comments
        .iter()
        .filter(|c| comment_diagram_id(&c.target) == Some(diagram_id))
        .collect()
}

pub(crate) fn render_graph_md(ctx: &MarkdownContext<'_>, g: &GraphIr, from_file: &str) -> String {
    let mut md = String::new();
    md.push_str(&format!("# {}\n\n", g.title));

    let parent_refs: Vec<RefTarget> = ctx
        .ir
        .graphs
        .iter()
        .flat_map(|pg| {
            pg.nodes.iter().filter_map(move |n| {
                let dd = n.drilldown.as_ref()?;
                if dd.diagram == g.id {
                    Some(RefTarget {
                        diagram: pg.id.clone(),
                        element: Some(n.id.clone()),
                    })
                } else {
                    None
                }
            })
        })
        .collect();
    if !parent_refs.is_empty() {
        md.push_str(&format!(
            "> **所属上级节点**：{}\n\n",
            format_refs_list(ctx, &parent_refs, from_file)
        ));
    }

    if ctx.rendered_svgs.contains(&g.id) {
        let svg_rel = relative_path(from_file, &format!("{DIR_ASSETS}/{}.svg", g.id));
        md.push_str(&format!("![{}]({})\n\n", g.title, svg_rel));
    }

    let active_nodes: Vec<_> = g
        .nodes
        .iter()
        .filter(|n| n.when.as_ref().is_none_or(|w| w.evaluate(ctx.decisions)))
        .collect();
    let active_node_ids: BTreeSet<&str> = active_nodes.iter().map(|n| n.id.as_str()).collect();
    let node_titles: BTreeMap<&str, &str> = active_nodes
        .iter()
        .map(|n| (n.id.as_str(), n.title.as_str()))
        .collect();

    let active_groups: Vec<_> = g
        .groups
        .iter()
        .filter(|gr| gr.when.as_ref().is_none_or(|w| w.evaluate(ctx.decisions)))
        .collect();

    md.push_str("## 阶段与节点清单\n\n");

    let mut rendered_node_ids: BTreeSet<&str> = BTreeSet::new();
    for gr in &active_groups {
        let group_nodes: Vec<_> = active_nodes
            .iter()
            .copied()
            .filter(|n| n.group.as_deref() == Some(gr.id.as_str()))
            .collect();
        if group_nodes.is_empty() {
            continue;
        }
        md.push_str(&format!("### {} (`{}`)\n\n", gr.title, gr.id));
        if let Some(note) = &gr.note {
            md.push_str(&format!(
                "> {}\n\n",
                rewrite_inline_refs(ctx, note.trim(), from_file)
            ));
        }
        append_node_table(&mut md, ctx, &group_nodes, from_file);
        for n in &group_nodes {
            rendered_node_ids.insert(n.id.as_str());
        }
    }

    let ungrouped: Vec<_> = active_nodes
        .iter()
        .copied()
        .filter(|n| !rendered_node_ids.contains(n.id.as_str()))
        .collect();
    if !ungrouped.is_empty() {
        if !active_groups.is_empty() {
            md.push_str("### 独立节点\n\n");
        }
        append_node_table(&mut md, ctx, &ungrouped, from_file);
    }

    let active_edges: Vec<_> = g
        .edges
        .iter()
        .filter(|e| e.kind != "hidden")
        .filter(|e| {
            active_node_ids.contains(e.from.as_str()) && active_node_ids.contains(e.to.as_str())
        })
        .filter(|e| e.when.as_ref().is_none_or(|w| w.evaluate(ctx.decisions)))
        .collect();

    if !active_edges.is_empty() {
        md.push_str("## 依赖与流转关系\n\n");
        md.push_str("| 起点 | 关系 | 终点 | 标签 | 说明 |\n");
        md.push_str("| :--- | :---: | :--- | :--- | :--- |\n");
        for e in active_edges {
            let from_label = node_titles
                .get(e.from.as_str())
                .map(|t| format!("{} (`{}`)", escape_cell(t), escape_cell(&e.from)))
                .unwrap_or_else(|| format!("`{}`", escape_cell(&e.from)));
            let to_label = node_titles
                .get(e.to.as_str())
                .map(|t| format!("{} (`{}`)", escape_cell(t), escape_cell(&e.to)))
                .unwrap_or_else(|| format!("`{}`", escape_cell(&e.to)));
            let rel_sym = match e.kind.as_str() {
                "strong" => "主链 `==>`",
                "dashed" => "弱依赖 `-.->`",
                "both" => "双向 `<->`",
                _ => "流转 `->`",
            };
            let label = e
                .label
                .as_deref()
                .map(escape_cell)
                .unwrap_or_else(|| "-".into());
            let note = e
                .note
                .as_deref()
                .map(|n| escape_cell(&rewrite_inline_refs(ctx, n, from_file)))
                .unwrap_or_else(|| "-".into());
            md.push_str(&format!(
                "| {from_label} | {rel_sym} | {to_label} | {label} | {note} |\n"
            ));
        }
        md.push('\n');
    }

    let cmts = diagram_comments(ctx, &g.id);
    append_comments_section(&mut md, ctx, &cmts, "相关评审评论", from_file, false);
    md
}

fn append_node_table(
    md: &mut String,
    ctx: &MarkdownContext<'_>,
    nodes: &[&arch_ir::NodeIr],
    from_file: &str,
) {
    md.push_str("| ID | 节点名称 | 标签 | 说明与风险 | 代码 / 工单 / 关联 |\n");
    md.push_str("| :--- | :--- | :--- | :--- | :--- |\n");
    for n in nodes {
        let mut desc_parts: Vec<String> = Vec::new();
        if let Some(sub) = &n.sub {
            desc_parts.push(escape_cell(&rewrite_inline_refs(ctx, sub, from_file)));
        }
        for item in &n.meta {
            desc_parts.push(format!(
                "**{}**：{}",
                escape_cell(&item.key),
                escape_cell(&rewrite_inline_refs(ctx, &item.value, from_file))
            ));
        }
        if let Some(note) = &n.note {
            desc_parts.push(format!(
                "**说明**：{}",
                escape_cell(&rewrite_inline_refs(ctx, note, from_file))
            ));
        }
        if let Some(risk) = &n.risk {
            desc_parts.push(format!(
                "**风险**：{}",
                escape_cell(&rewrite_inline_refs(ctx, risk, from_file))
            ));
        }
        if let Some(impact) = &n.impact {
            desc_parts.push(format!(
                "**影响**：{}",
                escape_cell(&rewrite_inline_refs(ctx, impact, from_file))
            ));
        }
        let desc = if desc_parts.is_empty() {
            "-".into()
        } else {
            desc_parts.join("；")
        };

        let mut extra_parts: Vec<String> = Vec::new();
        if let Some(dd) = &n.drilldown {
            extra_parts.push(format!(
                "子图: {}",
                format_refs_list(ctx, std::slice::from_ref(dd), from_file)
            ));
        }
        if !n.code.is_empty() || !n.code_refs.is_empty() {
            let codes = format_code_anchors_md(&n.code_refs, &n.code);
            extra_parts.push(format!("代码: {codes}"));
        }
        if !n.jira.is_empty() {
            let jiras = n
                .jira
                .iter()
                .map(|j| format!("`{}`", escape_cell(j)))
                .collect::<Vec<_>>()
                .join(", ");
            extra_parts.push(format!("工单: {jiras}"));
        }
        if !n.links.is_empty() {
            extra_parts.push(format!(
                "关联: {}",
                format_refs_list(ctx, &n.links, from_file)
            ));
        }
        let extra = if extra_parts.is_empty() {
            "-".into()
        } else {
            extra_parts.join("；")
        };

        md.push_str(&format!(
            "| `{}` | **{}** | {} | {} | {} |\n",
            escape_cell(&n.id),
            escape_cell(&n.title),
            format_badges(&n.badges),
            desc,
            extra,
        ));
    }
    md.push('\n');
}

pub(crate) fn render_timeline_md(
    ctx: &MarkdownContext<'_>,
    t: &TimelineIr,
    from_file: &str,
) -> String {
    let mut md = String::new();
    md.push_str(&format!("# {}\n\n", t.title));
    md.push_str(&format!(
        "> **时间轴范围**：`{}` ~ `{}`{}\n\n",
        t.axis_start,
        t.axis_end,
        t.tick
            .as_deref()
            .map(|tk| format!(" · **刻度**：`{tk}`"))
            .unwrap_or_default()
    ));

    if ctx.rendered_svgs.contains(&t.id) {
        let svg_rel = relative_path(from_file, &format!("{DIR_ASSETS}/{}.svg", t.id));
        md.push_str(&format!("![{}]({})\n\n", t.title, svg_rel));
    }

    md.push_str("## 泳道任务计划\n\n");
    for lane in &t.lanes {
        let active_bars: Vec<_> = lane
            .bars
            .iter()
            .filter(|b| b.when.as_ref().is_none_or(|w| w.evaluate(ctx.decisions)))
            .collect();
        if active_bars.is_empty() {
            continue;
        }
        md.push_str(&format!("### {}\n\n", lane.title));
        md.push_str("| ID | 任务名称 | 时间窗口 | 标签 | 说明 | 关联 |\n");
        md.push_str("| :--- | :--- | :---: | :--- | :--- | :--- |\n");
        for b in active_bars {
            let window = if b.start == b.end {
                format!(
                    "`{}` (定点{})",
                    escape_cell(&b.start),
                    if b.tentative { "·暂定" } else { "" }
                )
            } else {
                format!(
                    "`{}` ~ `{}`{}",
                    escape_cell(&b.start),
                    escape_cell(&b.end),
                    if b.tentative { " *(暂定)*" } else { "" }
                )
            };
            let mut note_parts = Vec::new();
            if let Some(n) = &b.note {
                note_parts.push(escape_cell(&rewrite_inline_refs(ctx, n, from_file)));
            }
            if let Some(r) = &b.risk {
                note_parts.push(format!(
                    "**风险/待定**：{}",
                    escape_cell(&rewrite_inline_refs(ctx, r, from_file))
                ));
            }
            if !b.code.is_empty() || !b.code_refs.is_empty() {
                note_parts.push(format!(
                    "**代码**：{}",
                    format_code_anchors_md(&b.code_refs, &b.code)
                ));
            }
            let note = if note_parts.is_empty() {
                "-".into()
            } else {
                note_parts.join("<br>")
            };
            md.push_str(&format!(
                "| `{}` | **{}** | {} | {} | {} | {} |\n",
                escape_cell(&b.id),
                escape_cell(&b.title),
                window,
                format_badges(&b.badges),
                note,
                format_refs_list(ctx, &b.links, from_file),
            ));
        }
        md.push('\n');
    }

    let active_ms: Vec<_> = t
        .milestones
        .iter()
        .filter(|m| m.when.as_ref().is_none_or(|w| w.evaluate(ctx.decisions)))
        .collect();
    if !active_ms.is_empty() {
        md.push_str("## 关键里程碑\n\n");
        md.push_str("| 时间点 | 里程碑 | 标签 | 说明 |\n");
        md.push_str("| :---: | :--- | :--- | :--- |\n");
        for m in active_ms {
            let note = m
                .note
                .as_deref()
                .map(|s| escape_cell(&rewrite_inline_refs(ctx, s, from_file)))
                .unwrap_or_else(|| "-".into());
            md.push_str(&format!(
                "| `{}` | **{}** (`{}`) | {} | {} |\n",
                escape_cell(&m.at),
                escape_cell(&m.title),
                escape_cell(&m.id),
                format_badges(&m.badges),
                note,
            ));
        }
        md.push('\n');
    }

    let cmts = diagram_comments(ctx, &t.id);
    append_comments_section(&mut md, ctx, &cmts, "相关评审评论", from_file, false);
    md
}

pub(crate) fn render_er_md(ctx: &MarkdownContext<'_>, er: &ErIr, from_file: &str) -> String {
    let mut md = String::new();
    md.push_str(&format!("# {}\n\n", er.title));

    if ctx.rendered_svgs.contains(&er.id) {
        let svg_rel = relative_path(from_file, &format!("{DIR_ASSETS}/{}.svg", er.id));
        md.push_str(&format!("![{}]({})\n\n", er.title, svg_rel));
    }

    let active_entities: Vec<_> = er
        .entities
        .iter()
        .filter(|e| e.when.as_ref().is_none_or(|w| w.evaluate(ctx.decisions)))
        .collect();
    let active_ids: BTreeSet<&str> = active_entities.iter().map(|e| e.id.as_str()).collect();

    md.push_str("## 实体与字段定义\n\n");
    for ent in &active_entities {
        md.push_str(&format!("### {}\n\n", ent.id));
        let mut meta_parts: Vec<String> = Vec::new();
        if ent.title != ent.id {
            meta_parts.push(format!("**表名**：{}", ent.title));
        }
        if !ent.badges.is_empty() {
            meta_parts.push(format!("**标签**：{}", format_badges(&ent.badges)));
        }
        if let Some(note) = &ent.note {
            meta_parts.push(format!(
                "**说明**：{}",
                rewrite_inline_refs(ctx, note.trim(), from_file)
            ));
        }
        if !ent.code.is_empty() || !ent.code_refs.is_empty() {
            meta_parts.push(format!(
                "**代码**：{}",
                format_code_anchors_md(&ent.code_refs, &ent.code)
            ));
        }
        if !meta_parts.is_empty() {
            md.push_str(&format!("> {}\n\n", meta_parts.join(" · ")));
        }

        let active_fields: Vec<_> = ent
            .fields
            .iter()
            .filter(|f| f.when.as_ref().is_none_or(|w| w.evaluate(ctx.decisions)))
            .collect();
        if !active_fields.is_empty() {
            md.push_str("| 字段名 | 类型 | 标记 | 说明 |\n");
            md.push_str("| :--- | :--- | :--- | :--- |\n");
            for f in active_fields {
                let tags = if f.tags.is_empty() {
                    "-".into()
                } else {
                    f.tags
                        .iter()
                        .map(|t| format!("`{}`", escape_cell(t)))
                        .collect::<Vec<_>>()
                        .join(" ")
                };
                let note = f
                    .note
                    .as_deref()
                    .map(|s| escape_cell(&rewrite_inline_refs(ctx, s, from_file)))
                    .unwrap_or_else(|| "-".into());
                md.push_str(&format!(
                    "| `{}` | `{}` | {} | {} |\n",
                    escape_cell(&f.name),
                    escape_cell(&f.field_type),
                    tags,
                    note,
                ));
            }
            md.push('\n');
        }
    }

    let active_rels: Vec<_> = er
        .relations
        .iter()
        .filter(|r| active_ids.contains(r.from.as_str()) && active_ids.contains(r.to.as_str()))
        .filter(|r| r.when.as_ref().is_none_or(|w| w.evaluate(ctx.decisions)))
        .collect();
    if !active_rels.is_empty() {
        md.push_str("## 实体关系\n\n");
        md.push_str("| 源实体 | 基数 | 目标实体 | 说明 |\n");
        md.push_str("| :--- | :---: | :--- | :--- |\n");
        for r in active_rels {
            let label = r
                .label
                .as_deref()
                .map(escape_cell)
                .unwrap_or_else(|| "-".into());
            md.push_str(&format!(
                "| [`{0}`](#{1}) | `{2}` | [`{3}`](#{4}) | {5} |\n",
                escape_cell(&r.from),
                r.from.to_lowercase(),
                escape_cell(&r.cardinality),
                escape_cell(&r.to),
                r.to.to_lowercase(),
                label,
            ));
        }
        md.push('\n');
    }

    let cmts = diagram_comments(ctx, &er.id);
    append_comments_section(&mut md, ctx, &cmts, "相关评审评论", from_file, false);
    md
}

pub(crate) fn render_sequence_md(
    ctx: &MarkdownContext<'_>,
    seq: &SequenceIr,
    from_file: &str,
) -> String {
    let mut md = String::new();
    md.push_str(&format!("# {}\n\n", seq.title));

    if ctx.rendered_svgs.contains(&seq.id) {
        let svg_rel = relative_path(from_file, &format!("{DIR_ASSETS}/{}.svg", seq.id));
        md.push_str(&format!("![{}]({})\n\n", seq.title, svg_rel));
    }

    let p_titles: BTreeMap<&str, &str> = seq
        .participants
        .iter()
        .map(|p| (p.id.as_str(), p.title.as_str()))
        .collect();

    if !seq.participants.is_empty() {
        md.push_str("## 参与方\n\n");
        md.push_str("| ID | 名称 | 标签 | 关联 |\n");
        md.push_str("| :--- | :--- | :--- | :--- |\n");
        for p in &seq.participants {
            let mut rel_parts: Vec<String> = Vec::new();
            if !p.links.is_empty() {
                rel_parts.push(format_refs_list(ctx, &p.links, from_file));
            }
            if !p.code.is_empty() || !p.code_refs.is_empty() {
                rel_parts.push(format!(
                    "代码: {}",
                    format_code_anchors_md(&p.code_refs, &p.code)
                ));
            }
            let rel_cell = if rel_parts.is_empty() {
                "-".into()
            } else {
                rel_parts.join("；")
            };
            md.push_str(&format!(
                "| `{}` | **{}** | {} | {} |\n",
                escape_cell(&p.id),
                escape_cell(&p.title),
                format_badges(&p.badges),
                rel_cell,
            ));
        }
        md.push('\n');
    }

    let active_steps: Vec<_> = seq
        .steps
        .iter()
        .filter(|s| match s {
            arch_ir::SequenceStepIr::Message { when, .. }
            | arch_ir::SequenceStepIr::Note { when, .. } => {
                when.as_ref().is_none_or(|w| w.evaluate(ctx.decisions))
            }
        })
        .collect();

    if !active_steps.is_empty() {
        md.push_str("## 交互步骤\n\n");
        md.push_str("| 序号 | 发送方 | 方式 | 接收方 | 说明 |\n");
        md.push_str("| :---: | :--- | :---: | :--- | :--- |\n");
        for (idx, step) in active_steps.iter().enumerate() {
            match step {
                arch_ir::SequenceStepIr::Message {
                    from,
                    to,
                    arrow,
                    label,
                    note,
                    code,
                    code_refs,
                    ..
                } => {
                    let from_str = p_titles
                        .get(from.as_str())
                        .map(|t| format!("{} (`{}`)", escape_cell(t), escape_cell(from)))
                        .unwrap_or_else(|| format!("`{}`", escape_cell(from)));
                    let to_str = p_titles
                        .get(to.as_str())
                        .map(|t| format!("{} (`{}`)", escape_cell(t), escape_cell(to)))
                        .unwrap_or_else(|| format!("`{}`", escape_cell(to)));
                    let kind = match arrow.as_str() {
                        "sync" => "同步 `->>`",
                        "async" => "异步 `-->>`",
                        _ => "消息 `->`",
                    };
                    let mut text = escape_cell(&rewrite_inline_refs(ctx, label, from_file));
                    if let Some(n) = note {
                        text.push_str(&format!(
                            "（{}）",
                            escape_cell(&rewrite_inline_refs(ctx, n, from_file))
                        ));
                    }
                    if !code.is_empty() || !code_refs.is_empty() {
                        text.push_str(&format!(
                            " · 代码: {}",
                            format_code_anchors_md(code_refs, code)
                        ));
                    }
                    md.push_str(&format!(
                        "| {} | {} | {} | {} | {} |\n",
                        idx + 1,
                        from_str,
                        kind,
                        to_str,
                        text
                    ));
                }
                arch_ir::SequenceStepIr::Note { over, text, .. } => {
                    let scope = over
                        .iter()
                        .map(|id| format!("`{}`", escape_cell(id)))
                        .collect::<Vec<_>>()
                        .join(", ");
                    md.push_str(&format!(
                        "| {} | {} | 批注 | - | {} |\n",
                        idx + 1,
                        scope,
                        escape_cell(&rewrite_inline_refs(ctx, text, from_file)),
                    ));
                }
            }
        }
        md.push('\n');
    }

    let cmts = diagram_comments(ctx, &seq.id);
    append_comments_section(&mut md, ctx, &cmts, "相关评审评论", from_file, false);
    md
}

pub(crate) fn render_table_md(
    ctx: &MarkdownContext<'_>,
    tb: &TableIr,
    from_file: &str,
) -> String {
    let mut md = String::new();
    md.push_str(&format!("# {}\n\n", tb.title));

    let active_rows: Vec<_> = tb
        .rows
        .iter()
        .filter(|r| r.when.as_ref().is_none_or(|w| w.evaluate(ctx.decisions)))
        .collect();
    let has_refs = active_rows.iter().any(|r| !r.refs.is_empty());
    let has_code = active_rows
        .iter()
        .any(|r| !r.code.is_empty() || !r.code_refs.is_empty());

    if !tb.columns.is_empty() {
        let mut headers: Vec<String> = tb.columns.iter().map(|c| escape_cell(c)).collect();
        if has_code {
            headers.push("代码".into());
        }
        if has_refs {
            headers.push("关联".into());
        }
        md.push_str(&format!("| {} |\n", headers.join(" | ")));
        md.push_str(&format!(
            "| {} |\n",
            headers.iter().map(|_| ":---").collect::<Vec<_>>().join(" | ")
        ));
        for r in active_rows {
            let mut cells: Vec<String> = r
                .cells
                .iter()
                .map(|c| escape_cell(&rewrite_inline_refs(ctx, c, from_file)))
                .collect();
            while cells.len() < tb.columns.len() {
                cells.push("-".into());
            }
            if has_code {
                cells.push(if !r.code.is_empty() || !r.code_refs.is_empty() {
                    format_code_anchors_md(&r.code_refs, &r.code)
                } else {
                    "-".into()
                });
            }
            if has_refs {
                cells.push(format_refs_list(ctx, &r.refs, from_file));
            }
            md.push_str(&format!("| {} |\n", cells.join(" | ")));
        }
        md.push('\n');
    }

    let cmts = diagram_comments(ctx, &tb.id);
    append_comments_section(&mut md, ctx, &cmts, "相关评审评论", from_file, false);
    md
}

fn render_doc_blocks_md(
    ctx: &MarkdownContext<'_>,
    doc_id: &str,
    blocks: &[DocBlockIr],
    from_file: &str,
    md: &mut String,
) {
    for block in blocks {
        if !block.when.as_ref().is_none_or(|w| w.evaluate(ctx.decisions)) {
            continue;
        }
        if block.kind == "row" {
            render_doc_blocks_md(ctx, doc_id, &block.children, from_file, md);
            continue;
        }
        if block.kind == "chart" {
            if let Some(spec) = &block.chart {
                let title = block.title.as_deref().unwrap_or(&block.id);
                let svg_key = format!("{doc_id}__{}", block.id);
                if ctx.rendered_svgs.contains(&svg_key) {
                    let svg_rel = relative_path(from_file, &format!("{DIR_ASSETS}/{svg_key}.svg"));
                    md.push_str(&format!("### {title}\n\n![{title}]({svg_rel})\n\n"));
                }
                let table_md = svg::render_doc_chart_markdown(ctx.ir, title, spec, ctx.decisions);
                if ctx.rendered_svgs.contains(&svg_key) {
                    // 已渲染标题与 SVG，下方仅补充可检索表格主体
                    if let Some(rest) = table_md.split_once("\n\n").map(|(_, r)| r) {
                        md.push_str(rest);
                    }
                } else {
                    md.push_str(&table_md);
                }
            }
            continue;
        }
        let body = rewrite_inline_refs(ctx, block.content.trim(), from_file);
        match block.kind.as_str() {
            "info" | "warn" | "tip" => {
                let prefix = match block.kind.as_str() {
                    "warn" => "风险提示",
                    "tip" => "建议",
                    _ => "说明",
                };
                if let Some(title) = &block.title {
                    md.push_str(&format!("> **[{}] {}**\n>\n", prefix, title.trim()));
                } else {
                    md.push_str(&format!("> **[{}]**\n>\n", prefix));
                }
                for line in body.lines() {
                    if line.trim().is_empty() {
                        md.push_str(">\n");
                    } else {
                        md.push_str(&format!("> {line}\n"));
                    }
                }
                md.push('\n');
            }
            _ => {
                if let Some(title) = &block.title {
                    md.push_str(&format!("## {}\n\n", title.trim()));
                }
                md.push_str(&body);
                md.push_str("\n\n");
            }
        }
    }
}

pub(crate) fn render_doc_md(ctx: &MarkdownContext<'_>, doc: &DocIr, from_file: &str) -> String {
    let mut md = String::new();
    md.push_str(&format!("# {}\n\n", doc.title));

    render_doc_blocks_md(ctx, &doc.id, &doc.blocks, from_file, &mut md);

    let cmts = diagram_comments(ctx, &doc.id);
    append_comments_section(&mut md, ctx, &cmts, "相关评审评论", from_file, false);
    md
}

pub(crate) fn render_board_md(ctx: &MarkdownContext<'_>, board: &BoardIr, from_file: &str) -> String {
    let mut md = String::new();
    md.push_str(&format!("# {}\n\n", board.title));
    let items = effective_board_issues(board, ctx.issues, ctx.decisions);
    if items.is_empty() {
        md.push_str("_当前看板暂无条目。_\n\n");
        return md;
    }

    for col in &board.columns {
        let col_items: Vec<_> = items.iter().filter(|it| it.column == col.id).collect();
        md.push_str(&format!("## {} ({})\n\n", col.title, col_items.len()));
        if col_items.is_empty() {
            md.push_str("_无条目_\n\n");
            continue;
        }
        md.push_str("| 编号 | 优先级 | 标题 | 标签 | 关联 | 说明 / 处理结论 |\n");
        md.push_str("| --- | --- | --- | --- | --- | --- |\n");
        for it in col_items {
            let tags = if it.tags.is_empty() {
                "-".to_string()
            } else {
                it.tags.join(", ")
            };
            let target_str = it
                .target
                .as_ref()
                .map(|r| format_ref_link(ctx, r, from_file))
                .unwrap_or_else(|| "-".into());
            let seed_item = board.items.iter().find(|s| s.id == it.id);
            let mut detail_parts: Vec<String> = Vec::new();
            if !it.description.trim().is_empty() {
                detail_parts.push(escape_cell(&rewrite_inline_refs(
                    ctx,
                    it.description.trim(),
                    from_file,
                )));
            }
            if let Some(steps) = &it.repro_steps
                && !steps.trim().is_empty()
            {
                detail_parts.push(format!(
                    "复现: {}",
                    escape_cell(&rewrite_inline_refs(ctx, steps.trim(), from_file))
                ));
            }
            if let Some(seed) = seed_item
                && (!seed.code.is_empty() || !seed.code_refs.is_empty())
            {
                detail_parts.push(format!(
                    "代码: {}",
                    format_code_anchors_md(&seed.code_refs, &seed.code)
                ));
            }
            if let Some(res) = &it.resolution
                && !res.trim().is_empty()
            {
                detail_parts.push(format!(
                    "结论: {}",
                    escape_cell(&rewrite_inline_refs(ctx, res.trim(), from_file))
                ));
            }
            let detail = if detail_parts.is_empty() {
                "-".into()
            } else {
                detail_parts.join(" · ")
            };
            md.push_str(&format!(
                "| `{}` | `{}` | {} | {} | {} | {} |\n",
                escape_cell(&it.id),
                escape_cell(&it.priority),
                escape_cell(&it.title),
                escape_cell(&tags),
                target_str,
                detail,
            ));
        }
        md.push('\n');
    }
    md
}

fn format_condition_expr(expr: &ConditionExpr) -> String {
    match expr {
        ConditionExpr::Var { name } => name.clone(),
        ConditionExpr::Eq { name, value } => {
            format!("{name} == {}", value.as_str().unwrap_or("?"))
        }
        ConditionExpr::Neq { name, value } => {
            format!("{name} != {}", value.as_str().unwrap_or("?"))
        }
        ConditionExpr::In { name, values } => format!("{name} in [{}]", values.join(", ")),
        ConditionExpr::NotIn { name, values } => format!("{name} not_in [{}]", values.join(", ")),
        ConditionExpr::Contains { name, value } => format!("{name} contains {value}"),
        ConditionExpr::Not { expr } => format!("!({})", format_condition_expr(expr)),
        ConditionExpr::And { left, right } => {
            format!(
                "{} && {}",
                format_condition_expr(left),
                format_condition_expr(right)
            )
        }
        ConditionExpr::Or { left, right } => {
            format!(
                "({} || {})",
                format_condition_expr(left),
                format_condition_expr(right)
            )
        }
    }
}

fn ui_device_badge(device: &str) -> String {
    let zh = match device {
        "desktop" => "桌面端",
        "tablet" => "平板",
        "mobile" => "移动端",
        "modal" => "弹窗",
        "drawer" => "抽屉",
        _ => "",
    };
    if zh.is_empty() {
        format!("`{}`", escape_cell(device))
    } else {
        format!("`{device}` ({zh})")
    }
}

fn format_ui_go_link(
    ctx: &MarkdownContext<'_>,
    ui: &UiIr,
    target: &RefTarget,
    from_file: &str,
) -> String {
    if target.diagram == ui.id
        && let Some(el) = &target.element
    {
        if let Some(screen) = ui.find_screen(el) {
            return format!(
                "[{} (`#{}`)](#{})",
                escape_cell(&screen.title),
                escape_cell(el),
                el.to_lowercase()
            );
        }
        return format!("[`#{}`](#{})", escape_cell(el), el.to_lowercase());
    }
    format_ref_link(ctx, target, from_file)
}

fn render_ui_inline_table(
    ctx: &MarkdownContext<'_>,
    table: &UiTableDataIr,
    from_file: &str,
    md: &mut String,
) {
    let col_count = table
        .columns
        .len()
        .max(table.rows.iter().map(Vec::len).max().unwrap_or(0));
    if col_count == 0 {
        return;
    }
    let headers: Vec<String> = if table.columns.is_empty() {
        (1..=col_count).map(|i| format!("Col {i}")).collect()
    } else {
        table.columns.iter().map(|c| escape_cell(c)).collect()
    };
    md.push('\n');
    md.push_str(&format!("| {} |\n", headers.join(" | ")));
    md.push_str(&format!(
        "| {} |\n",
        headers.iter().map(|_| ":---").collect::<Vec<_>>().join(" | ")
    ));
    for row in &table.rows {
        let mut cells: Vec<String> = row
            .iter()
            .map(|c| escape_cell(&rewrite_inline_refs(ctx, c, from_file)))
            .collect();
        while cells.len() < headers.len() {
            cells.push("-".into());
        }
        md.push_str(&format!("| {} |\n", cells.join(" | ")));
    }
    md.push('\n');
}

#[allow(clippy::too_many_arguments)]
fn render_ui_nodes_md(
    ctx: &MarkdownContext<'_>,
    ui: &UiIr,
    screen_label: &str,
    nodes: &[UiNodeIr],
    depth: usize,
    from_file: &str,
    nav_flows: &mut Vec<(String, String, String)>,
    md: &mut String,
) {
    let indent = "  ".repeat(depth);
    for node in nodes {
        if !node.when.as_ref().is_none_or(|w| w.evaluate(ctx.decisions)) {
            continue;
        }
        let mut line = format!("{indent}- **`{}`**", escape_cell(&node.kind));
        if node.explicit_id {
            line.push_str(&format!(" (`{}`)", escape_cell(&node.id)));
        }
        if let Some(label) = &node.label
            && !label.trim().is_empty()
        {
            line.push_str(&format!(" {}", label.trim()));
        }
        if let Some(val) = &node.value
            && !val.trim().is_empty()
        {
            line.push_str(&format!(" = `{}`", val.trim()));
        }
        if let Some(sub) = &node.sub
            && !sub.trim().is_empty()
        {
            line.push_str(&format!(" — {}", sub.trim()));
        }

        let mut attrs: Vec<String> = Vec::new();
        if let Some(v) = &node.variant {
            attrs.push(format!("variant={v}"));
        }
        if let Some(sz) = &node.size {
            attrs.push(format!("size={sz}"));
        }
        if let Some(cols) = &node.cols {
            attrs.push(format!("cols={cols}"));
        }
        if let Some(span) = node.span_cols {
            attrs.push(format!("span={span}"));
        }
        if let Some(align) = &node.align {
            attrs.push(format!("align={align}"));
        }
        if let Some(active) = &node.active {
            attrs.push(format!("active={active}"));
        }
        if let Some(ph) = &node.placeholder {
            attrs.push(format!("placeholder=\"{ph}\""));
        }
        if node.required {
            attrs.push("required".into());
        }
        if node.checked {
            attrs.push("checked".into());
        }
        if node.disabled {
            attrs.push("disabled".into());
        }
        if !attrs.is_empty() {
            line.push_str(&format!(" _({})_", attrs.join(", ")));
        }

        if !node.badges.is_empty() {
            line.push_str(&format!(" {}", format_badges(&node.badges)));
        }
        if let Some(w) = &node.when {
            line.push_str(&format!(" · `when: {}`", format_condition_expr(w)));
        }
        if !node.items.is_empty() {
            let items_str = node
                .items
                .iter()
                .map(|it| format!("`{}`", escape_cell(it)))
                .collect::<Vec<_>>()
                .join(", ");
            line.push_str(&format!(" · 项: [{items_str}]"));
        }
        if let Some(go) = &node.go {
            let go_md = format_ui_go_link(ctx, ui, go, from_file);
            line.push_str(&format!(" · 跳转: {go_md}"));
            let action_label = node
                .label
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .map(|l| format!("`{}` {}", escape_cell(&node.kind), escape_cell(l)))
                .unwrap_or_else(|| format!("`{}` (`{}`)", escape_cell(&node.kind), escape_cell(&node.id)));
            nav_flows.push((screen_label.to_string(), action_label, go_md));
        }
        if !node.links.is_empty() {
            line.push_str(&format!(" · 关联: {}", format_refs_list(ctx, &node.links, from_file)));
        }
        if !node.code.is_empty() || !node.code_refs.is_empty() {
            line.push_str(&format!(
                " · 代码: {}",
                format_code_anchors_md(&node.code_refs, &node.code)
            ));
        }
        if let Some(media) = &node.media {
            line.push_str(&format!(
                " · 媒体: `@img({}, \"{}\")`",
                escape_cell(&media.mount),
                escape_cell(&media.path)
            ));
        }
        if let Some(note) = &node.note
            && !note.trim().is_empty()
        {
            line.push_str(&format!(
                " · 说明: {}",
                rewrite_inline_refs(ctx, note.trim(), from_file)
            ));
        }

        md.push_str(&line);
        md.push('\n');

        if let Some(tbl) = &node.table {
            render_ui_inline_table(ctx, tbl, from_file, md);
        }

        if !node.children.is_empty() {
            render_ui_nodes_md(
                ctx,
                ui,
                screen_label,
                &node.children,
                depth + 1,
                from_file,
                nav_flows,
                md,
            );
        }
    }
}

pub(crate) fn render_ui_md(ctx: &MarkdownContext<'_>, ui: &UiIr, from_file: &str) -> String {
    let mut md = String::new();
    md.push_str(&format!("# {}\n\n", ui.title));

    let active_screens: Vec<_> = ui
        .screens
        .iter()
        .filter(|s| s.when.as_ref().is_none_or(|w| w.evaluate(ctx.decisions)))
        .collect();

    if active_screens.is_empty() {
        md.push_str("_当前决策状态下无激活屏幕。_\n\n");
    } else {
        let mut nav_flows: Vec<(String, String, String)> = Vec::new();
        for screen in &active_screens {
            md.push_str(&format!("## {} (`{}`)\n\n", screen.title, screen.id));

            let mut meta_parts: Vec<String> = Vec::new();
            meta_parts.push(format!("**设备**：{}", ui_device_badge(&screen.device)));
            if !screen.badges.is_empty() {
                meta_parts.push(format!("**标签**：{}", format_badges(&screen.badges)));
            }
            if let Some(w) = &screen.when {
                meta_parts.push(format!("**条件**：`{}`", format_condition_expr(w)));
            }
            if !screen.links.is_empty() {
                meta_parts.push(format!(
                    "**关联**：{}",
                    format_refs_list(ctx, &screen.links, from_file)
                ));
            }
            if !screen.code.is_empty() || !screen.code_refs.is_empty() {
                meta_parts.push(format!(
                    "**代码**：{}",
                    format_code_anchors_md(&screen.code_refs, &screen.code)
                ));
            }
            if let Some(note) = &screen.note
                && !note.trim().is_empty()
            {
                meta_parts.push(format!(
                    "**说明**：{}",
                    rewrite_inline_refs(ctx, note.trim(), from_file)
                ));
            }
            md.push_str(&format!("> {}\n\n", meta_parts.join(" · ")));

            let screen_label = format!(
                "[{} (`{}`)](#{})",
                escape_cell(&screen.title),
                escape_cell(&screen.id),
                screen.id.to_lowercase()
            );
            if screen.children.is_empty() {
                md.push_str("_无子组件_\n\n");
            } else {
                render_ui_nodes_md(
                    ctx,
                    ui,
                    &screen_label,
                    &screen.children,
                    0,
                    from_file,
                    &mut nav_flows,
                    &mut md,
                );
                if !md.ends_with("\n\n") {
                    md.push('\n');
                }
            }
        }

        if !nav_flows.is_empty() {
            md.push_str("## 页面流转导航\n\n");
            md.push_str("| 来源屏幕 | 触发操作 | 目标跳转 |\n");
            md.push_str("| :--- | :--- | :--- |\n");
            for (from, action, target) in nav_flows {
                md.push_str(&format!("| {from} | {action} | {target} |\n"));
            }
            md.push('\n');
        }
    }

    let cmts = diagram_comments(ctx, &ui.id);
    append_comments_section(&mut md, ctx, &cmts, "相关评审评论", from_file, false);
    md
}

/// Single-file Markdown export (backward-compatible with `arch export --format md`).
pub fn export_single_markdown(
    ir: &WorkspaceIr,
    decisions: &BTreeMap<String, DecisionValue>,
    comments: &CommentsStore,
) -> String {
    export_single_markdown_with_issues(ir, decisions, comments, &IssuesStore::default())
}

pub fn export_single_markdown_with_issues(
    ir: &WorkspaceIr,
    decisions: &BTreeMap<String, DecisionValue>,
    comments: &CommentsStore,
    issues: &IssuesStore,
) -> String {
    let opts = ExportOptions {
        include_svg: false,
        include_html_shell: false,
        include_comments: true,
        preset_name: None,
    };
    let bundle = super::build_export_bundle_with_issues(ir, decisions, comments, issues, &opts);
    let mut out = String::new();
    for (idx, file) in bundle.files.iter().filter(|f| f.is_markdown).enumerate() {
        if idx > 0 {
            out.push_str("\n---\n\n");
        }
        if let Ok(text) = std::str::from_utf8(&file.content) {
            out.push_str(text);
        }
    }
    out
}
