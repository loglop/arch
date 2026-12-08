use super::router::{
    route_edges, PortSide, Rect, RouteConfig, RouteEdgeInput, RouteNode,
};
use super::{
    badge_palette, draw_badge_pill, escape_xml, estimate_text_width, svg_header, wrap_text,
};
use arch_ir::{ContainerLayout, DecisionValue, EdgeIr, GraphIr, GroupIr, NodeIr, WorkspaceIr};
use std::collections::{BTreeMap, BTreeSet, HashMap};

struct GroupBox<'a> {
    id: &'a str,
    title: &'a str,
    rect: Rect,
    local_nodes: Vec<(&'a NodeIr, Rect)>,
}

const DEFAULT_NODE_W: f64 = 248.0;
const META_NODE_W: f64 = 296.0;
const GROUP_PAD_X: f64 = 24.0;
const GROUP_PAD_TOP: f64 = 42.0;
const GROUP_PAD_BOTTOM: f64 = 34.0;

fn apply_order<'a, T, F>(items: Vec<&'a T>, order_ids: Option<&[String]>, id_of: F) -> Vec<&'a T>
where
    F: Fn(&T) -> &str,
{
    let Some(ids) = order_ids else {
        return items;
    };
    if ids.is_empty() {
        return items;
    }
    let rank: HashMap<&str, usize> = ids.iter().enumerate().map(|(i, id)| (id.as_str(), i)).collect();
    let mut indexed: Vec<(usize, &'a T)> = items.into_iter().enumerate().collect();
    indexed.sort_by_key(|(orig, item)| (*rank.get(id_of(item)).unwrap_or(&usize::MAX), *orig));
    indexed.into_iter().map(|(_, item)| item).collect()
}

fn estimate_node_rect(node: &NodeIr, rule_w: Option<f64>, rule_min_h: Option<f64>) -> (f64, f64) {
    let default_w = if node.meta.is_empty() {
        DEFAULT_NODE_W
    } else {
        META_NODE_W
    };
    let w = rule_w.unwrap_or(default_w).clamp(180.0, 380.0);
    let inner_w = w - 28.0;
    let sub_lines = node
        .sub
        .as_deref()
        .map(|s| wrap_text(s, inner_w, 11.0, 2).len())
        .unwrap_or(0);
    let has_badges = !node.badges.is_empty();
    let has_risk = node.risk.as_deref().is_some_and(|r| !r.trim().is_empty());

    let mut h = 36.0;
    if has_badges {
        h += 24.0;
    }
    if sub_lines > 0 {
        h += (sub_lines as f64) * 15.5 + 4.0;
    }
    if !node.meta.is_empty() {
        h += 8.0;
        for item in &node.meta {
            let key_w = (estimate_text_width(&item.key, 9.5) + 12.0).clamp(32.0, 74.0);
            let val_w = (inner_w - key_w - 8.0).max(90.0);
            let lines = wrap_text(&item.value, val_w, 10.5, 2).len().max(1);
            h += (lines as f64) * 14.5 + 4.0;
        }
    }
    if has_risk {
        h += 22.0;
    }
    h += 10.0;
    (w, h.max(rule_min_h.unwrap_or(76.0)))
}

fn layout_group_nodes<'a>(
    nodes: &[&'a NodeIr],
    graph: &GraphIr,
    active_edges: &[&EdgeIr],
    container: Option<&ContainerLayout>,
) -> (Vec<(&'a NodeIr, Rect)>, f64, f64) {
    if nodes.is_empty() {
        return (vec![], 320.0, 90.0);
    }

    let mode = container
        .and_then(|c| c.mode.as_deref())
        .unwrap_or("row");
    let raw_gap = container.and_then(|c| c.gap).unwrap_or([48.0, 28.0]);
    let base_gap_x = raw_gap[0].clamp(28.0, 96.0);
    let gap_y = raw_gap[1].clamp(22.0, 68.0);

    let sizes: Vec<(f64, f64)> = nodes
        .iter()
        .map(|n| {
            let rule = graph.layout.nodes.get(&n.id);
            estimate_node_rect(
                n,
                rule.and_then(|r| r.width),
                rule.and_then(|r| r.min_height),
            )
        })
        .collect();

    if mode == "col" {
        let max_w = sizes.iter().map(|s| s.0).fold(0.0_f64, f64::max);
        let mut cur_y = GROUP_PAD_TOP;
        let mut placed = Vec::with_capacity(nodes.len());
        for (n, &(w, h)) in nodes.iter().zip(&sizes) {
            let x = GROUP_PAD_X + (max_w - w) / 2.0;
            placed.push((*n, Rect { x, y: cur_y, w, h }));
            cur_y += h + gap_y;
        }
        return (
            placed,
            max_w + GROUP_PAD_X * 2.0,
            cur_y - gap_y + GROUP_PAD_BOTTOM,
        );
    }

    if mode == "manual" {
        let unit = container.and_then(|c| c.unit).unwrap_or(1.0);
        let mut max_x = 320.0_f64;
        let mut max_y = 110.0_f64;
        let mut placed = Vec::with_capacity(nodes.len());
        for (idx, (n, &(w, h))) in nodes.iter().zip(&sizes).enumerate() {
            let rule = graph.layout.nodes.get(&n.id);
            let (x, y) = if let Some([ax, ay]) = rule.and_then(|r| r.at) {
                (GROUP_PAD_X + ax * unit, GROUP_PAD_TOP + ay * unit)
            } else {
                (
                    GROUP_PAD_X + ((idx % 3) as f64) * (w + base_gap_x),
                    GROUP_PAD_TOP + ((idx / 3) as f64) * (h + gap_y),
                )
            };
            max_x = max_x.max(x + w + GROUP_PAD_X);
            max_y = max_y.max(y + h + GROUP_PAD_BOTTOM);
            placed.push((*n, Rect { x, y, w, h }));
        }
        return (placed, max_x, max_y);
    }

    // "row" / "grid" / "lanes": wrap nicely if > 4 nodes in a row
    let cols = if mode == "grid" || mode == "lanes" {
        container
            .and_then(|c| c.cols)
            .map(|c| c as usize)
            .unwrap_or_else(|| nodes.len().min(3))
            .max(1)
    } else if nodes.len() <= 4 {
        nodes.len()
    } else {
        4
    };

    // 统计同行相邻带标签边与同行跨卡边，动态预留水平间距和底部弧线净空
    let index_by_id: HashMap<&str, usize> = nodes
        .iter()
        .enumerate()
        .map(|(i, n)| (n.id.as_str(), i))
        .collect();
    let mut col_gaps = vec![base_gap_x; cols.saturating_sub(1)];
    let mut same_row_skip_count = 0usize;
    for e in active_edges {
        let (Some(&ia), Some(&ib)) = (
            index_by_id.get(e.from.as_str()),
            index_by_id.get(e.to.as_str()),
        ) else {
            continue;
        };
        let (ra, ca) = (ia / cols, ia % cols);
        let (rb, cb) = (ib / cols, ib % cols);
        if ra == rb {
            let dist = ca.abs_diff(cb);
            if dist == 1 {
                let left_c = ca.min(cb);
                let mut needed = base_gap_x.max(52.0);
                if let Some(lbl) = e.label.as_deref().filter(|s| !s.trim().is_empty()) {
                    let lw = estimate_text_width(lbl.trim(), 10.5) + 34.0;
                    needed = needed.max(lw.min(184.0));
                }
                if left_c < col_gaps.len() {
                    col_gaps[left_c] = col_gaps[left_c].max(needed);
                }
            } else if dist > 1 {
                same_row_skip_count += 1;
            }
        }
    }

    let rows = nodes.len().div_ceil(cols);
    let mut col_w = vec![0.0_f64; cols];
    let mut row_h = vec![0.0_f64; rows];
    for (idx, &(w, h)) in sizes.iter().enumerate() {
        let r = idx / cols;
        let c = idx % cols;
        col_w[c] = col_w[c].max(w);
        row_h[r] = row_h[r].max(h);
    }

    let mut col_x = Vec::with_capacity(cols);
    let mut cx = GROUP_PAD_X;
    for (c, &cw) in col_w.iter().enumerate() {
        col_x.push(cx);
        cx += cw;
        if c < col_gaps.len() {
            cx += col_gaps[c];
        }
    }
    let box_w = cx + GROUP_PAD_X;

    let mut row_y = Vec::with_capacity(rows);
    let mut cy = GROUP_PAD_TOP;
    for &rh in &row_h {
        row_y.push(cy);
        cy += rh + gap_y;
    }
    let extra_bottom = if same_row_skip_count > 0 {
        (same_row_skip_count.min(3) as f64) * 24.0 + 12.0
    } else {
        0.0
    };
    let box_h = cy - gap_y + GROUP_PAD_BOTTOM + extra_bottom;

    let mut placed = Vec::with_capacity(nodes.len());
    for (idx, (n, &(w, h))) in nodes.iter().zip(&sizes).enumerate() {
        let r = idx / cols;
        let c = idx % cols;
        let x = col_x[c] + (col_w[c] - w) / 2.0;
        let y = row_y[r] + (row_h[r] - h) / 2.0;
        placed.push((*n, Rect { x, y, w, h }));
    }
    (placed, box_w, box_h)
}

/// 将 `GraphIr` 渲染为静态 SVG（支持分组分层、动态走廊扩容、正交避障走线与标签防遮挡）。
pub fn render_graph_svg(
    ir: &WorkspaceIr,
    graph: &GraphIr,
    decisions: &BTreeMap<String, DecisionValue>,
) -> Option<String> {
    let active_nodes: Vec<&NodeIr> = graph
        .nodes
        .iter()
        .filter(|n| n.when.as_ref().is_none_or(|w| w.evaluate(decisions)))
        .collect();
    if active_nodes.is_empty() {
        return None;
    }
    let active_node_ids: BTreeSet<&str> = active_nodes.iter().map(|n| n.id.as_str()).collect();
    let active_edges: Vec<&EdgeIr> = graph
        .edges
        .iter()
        .filter(|e| e.kind != "hidden")
        .filter(|e| {
            active_node_ids.contains(e.from.as_str()) && active_node_ids.contains(e.to.as_str())
        })
        .filter(|e| e.when.as_ref().is_none_or(|w| w.evaluate(decisions)))
        .collect();

    let raw_groups: Vec<&GroupIr> = graph
        .groups
        .iter()
        .filter(|g| g.when.as_ref().is_none_or(|w| w.evaluate(decisions)))
        .collect();
    let top_order = graph
        .layout
        .orders
        .iter()
        .find(|o| o.scope.is_none())
        .map(|o| o.items.as_slice());
    let active_groups = apply_order(raw_groups, top_order, |g| g.id.as_str());

    let mut group_boxes: Vec<GroupBox<'_>> = Vec::new();
    let mut assigned: BTreeSet<&str> = BTreeSet::new();

    for gr in &active_groups {
        let raw_g_nodes: Vec<&NodeIr> = active_nodes
            .iter()
            .copied()
            .filter(|n| n.group.as_deref() == Some(gr.id.as_str()))
            .collect();
        if raw_g_nodes.is_empty() {
            continue;
        }
        let g_order = graph
            .layout
            .orders
            .iter()
            .find(|o| o.scope.as_deref() == Some(gr.id.as_str()))
            .map(|o| o.items.as_slice());
        let g_nodes = apply_order(raw_g_nodes, g_order, |n| n.id.as_str());
        for n in &g_nodes {
            assigned.insert(n.id.as_str());
        }
        let container = graph.layout.containers.get(&gr.id);
        let (placed, bw, bh) = layout_group_nodes(&g_nodes, graph, &active_edges, container);
        group_boxes.push(GroupBox {
            id: gr.id.as_str(),
            title: gr.title.as_str(),
            rect: Rect {
                x: 0.0,
                y: 0.0,
                w: bw,
                h: bh,
            },
            local_nodes: placed,
        });
    }

    let ungrouped: Vec<&NodeIr> = active_nodes
        .iter()
        .copied()
        .filter(|n| !assigned.contains(n.id.as_str()))
        .collect();
    if !ungrouped.is_empty() {
        let (placed, bw, bh) = layout_group_nodes(&ungrouped, graph, &active_edges, None);
        group_boxes.push(GroupBox {
            id: "__ungrouped",
            title: "",
            rect: Rect {
                x: 0.0,
                y: 0.0,
                w: bw,
                h: bh,
            },
            local_nodes: placed,
        });
    }

    let pad_x = 32.0;
    let header_h = 54.0;
    let canvas_mode = graph
        .layout
        .canvas
        .as_ref()
        .and_then(|c| c.mode.as_deref())
        .unwrap_or("col");
    let base_canvas_gap = graph
        .layout
        .canvas
        .as_ref()
        .and_then(|c| c.gap)
        .map(|g| g[0].clamp(40.0, 92.0))
        .unwrap_or(56.0);

    let mut node_group_idx: HashMap<&str, usize> = HashMap::new();
    for (gi, gb) in group_boxes.iter().enumerate() {
        for (n, _) in &gb.local_nodes {
            node_group_idx.insert(n.id.as_str(), gi);
        }
    }

    let mut node_abs: BTreeMap<&str, Rect> = BTreeMap::new();
    let mut node_band: HashMap<&str, (f64, f64)> = HashMap::new();

    if canvas_mode == "row" {
        let max_h = group_boxes
            .iter()
            .map(|g| g.rect.h)
            .fold(160.0_f64, f64::max);
        let mut cur_x = pad_x;
        let top_y = header_h + 10.0;
        for gb in &mut group_boxes {
            gb.rect.x = cur_x;
            gb.rect.y = top_y;
            gb.rect.h = max_h;
            for (n, local_r) in &mut gb.local_nodes {
                local_r.x += gb.rect.x;
                local_r.y += gb.rect.y;
                node_abs.insert(n.id.as_str(), *local_r);
                node_band.insert(n.id.as_str(), (gb.rect.y, gb.rect.bottom()));
            }
            cur_x += gb.rect.w + base_canvas_gap.max(64.0);
        }
    } else {
        // 按跨组边数量与标签密度自适应扩展相邻组间距，保证平行总线与标签有充足净空
        let gap_count = group_boxes.len().saturating_sub(1);
        let mut inter_gaps = vec![base_canvas_gap; gap_count];
        for (gi, slot) in inter_gaps.iter_mut().enumerate() {
            let mut crossing = 0usize;
            let mut adj_labeled = 0usize;
            for e in &active_edges {
                let (Some(&ga), Some(&gb)) = (
                    node_group_idx.get(e.from.as_str()),
                    node_group_idx.get(e.to.as_str()),
                ) else {
                    continue;
                };
                let lo = ga.min(gb);
                let hi = ga.max(gb);
                if lo <= gi && hi > gi {
                    crossing += 1;
                    if hi == lo + 1 && e.label.as_deref().is_some_and(|s| !s.trim().is_empty()) {
                        adj_labeled += 1;
                    }
                }
            }
            let extra = (crossing.saturating_sub(1) as f64) * 10.0
                + if adj_labeled > 0 { 16.0 } else { 0.0 };
            *slot = base_canvas_gap.max(54.0 + extra).min(132.0);
        }

        let max_group_w = group_boxes
            .iter()
            .map(|g| g.rect.w)
            .fold(560.0_f64, f64::max);
        let mut cur_y = header_h + 10.0;

        for (gi, gb) in group_boxes.iter_mut().enumerate() {
            let extra_w = max_group_w - gb.rect.w;
            gb.rect.x = pad_x;
            gb.rect.y = cur_y;
            gb.rect.w = max_group_w;
            let inner_shift_x = extra_w / 2.0;

            for (n, local_r) in &mut gb.local_nodes {
                local_r.x += gb.rect.x + inner_shift_x;
                local_r.y += gb.rect.y;
                node_abs.insert(n.id.as_str(), *local_r);
                node_band.insert(n.id.as_str(), (gb.rect.y, gb.rect.bottom()));
            }
            if gi < inter_gaps.len() {
                cur_y += gb.rect.h + inter_gaps[gi];
            } else {
                cur_y += gb.rect.h;
            }
        }
    }

    // 应用 Tier 2 相对定位与对齐规则（对齐前端 layoutEngine.ts）
    for pl in &graph.layout.placements {
        let (Some(&anchor), Some(&cur)) = (
            node_abs.get(pl.anchor.as_str()),
            node_abs.get(pl.node.as_str()),
        ) else {
            continue;
        };
        let g = pl.gap.unwrap_or(36.0);
        let next = match pl.relation.as_str() {
            "right-of" => Rect {
                x: anchor.right() + g,
                y: anchor.y,
                ..cur
            },
            "left-of" => Rect {
                x: anchor.x - cur.w - g,
                y: anchor.y,
                ..cur
            },
            "below" => Rect {
                x: anchor.x,
                y: anchor.bottom() + g,
                ..cur
            },
            "above" => Rect {
                x: anchor.x,
                y: anchor.y - cur.h - g,
                ..cur
            },
            _ => cur,
        };
        if let Some(entry) = node_abs.get_mut(pl.node.as_str()) {
            *entry = next;
        }
    }

    for al in &graph.layout.aligns {
        let first_rect = al
            .items
            .iter()
            .find_map(|id| node_abs.get(id.as_str()).copied());
        let Some(ref_r) = first_rect else {
            continue;
        };
        for id in &al.items {
            if let Some(r) = node_abs.get_mut(id.as_str()) {
                match al.axis.as_str() {
                    "top" => r.y = ref_r.y,
                    "bottom" => r.y = ref_r.bottom() - r.h,
                    "left" => r.x = ref_r.x,
                    "right" => r.x = ref_r.right() - r.w,
                    "center-x" => r.x = ref_r.cx() - r.w / 2.0,
                    "center-y" => r.y = ref_r.cy() - r.h / 2.0,
                    _ => {}
                }
            }
        }
    }

    // 将相对定位/对齐后的最新坐标同步回 group_boxes 以便绘制一致
    for gb in &mut group_boxes {
        for (n, local_r) in &mut gb.local_nodes {
            if let Some(&updated) = node_abs.get(n.id.as_str()) {
                *local_r = updated;
            }
        }
    }

    // 组装排线引擎输入
    let route_nodes: Vec<RouteNode> = node_abs
        .iter()
        .map(|(&id, &rect)| RouteNode {
            id: id.to_string(),
            rect,
            band: node_band.get(id).copied(),
        })
        .collect();

    let edge_rules: HashMap<(&str, &str), &arch_ir::EdgeLayoutRule> = graph
        .layout
        .edges
        .iter()
        .map(|r| ((r.from_node.as_str(), r.to_node.as_str()), r))
        .collect();

    let route_inputs: Vec<RouteEdgeInput> = active_edges
        .iter()
        .map(|e| {
            let rule = edge_rules.get(&(e.from.as_str(), e.to.as_str())).copied();
            let from_port = e
                .from_port
                .as_deref()
                .or_else(|| rule.and_then(|r| r.from_port.as_deref()))
                .and_then(PortSide::parse);
            let to_port = e
                .to_port
                .as_deref()
                .or_else(|| rule.and_then(|r| r.to_port.as_deref()))
                .and_then(PortSide::parse);
            RouteEdgeInput {
                id: e.id.clone(),
                from: e.from.clone(),
                to: e.to.clone(),
                label: e.label.clone(),
                from_port,
                to_port,
                route: rule.and_then(|r| r.route.clone()),
                label_pos: rule.and_then(|r| r.label_pos),
                is_strong: e.kind == "strong",
            }
        })
        .collect();

    let mut extra_label_obstacles = Vec::new();
    for gb in &group_boxes {
        if gb.id == "__ungrouped" || gb.title.is_empty() {
            continue;
        }
        let tw = estimate_text_width(gb.title, 12.5) + 24.0;
        extra_label_obstacles.push(Rect {
            x: gb.rect.x + 8.0,
            y: gb.rect.y + 6.0,
            w: tw.min(gb.rect.w - 16.0),
            h: 24.0,
        });
    }

    let routed = route_edges(
        &route_nodes,
        &route_inputs,
        &RouteConfig {
            back_edge_outer_gutter: true,
            corner_radius: 10.0,
            label_font_size: 10.5,
            label_height: 19.0,
            max_label_width: 248.0,
            extra_label_obstacles,
        },
    );

    // 根据外侧回环通道和标签包围盒自动扩展画布边界，杜绝任何裁切
    let mut content_min_x = pad_x;
    let mut content_max_x = pad_x + 560.0;
    let mut content_max_y = header_h + 120.0;
    for gb in &group_boxes {
        content_min_x = content_min_x.min(gb.rect.x);
        content_max_x = content_max_x.max(gb.rect.right());
        content_max_y = content_max_y.max(gb.rect.bottom());
    }
    if routed.bounds.w > 0.0 || routed.bounds.h > 0.0 {
        content_min_x = content_min_x.min(routed.bounds.x);
        content_max_x = content_max_x.max(routed.bounds.right());
        content_max_y = content_max_y.max(routed.bounds.bottom());
    }

    let shift_x = (pad_x - content_min_x).max(0.0);
    let total_w = (content_max_x + shift_x + pad_x).max(620.0);
    let total_h = (content_max_y + 32.0).max(200.0);

    let mut svg = svg_header(total_w, total_h, &graph.title);

    // Diagram title
    svg.push_str(&format!(
        r##"<text x="{pad_x:.1}" y="35" font-size="16" font-weight="700" fill="#0F172A">{title}</text>
"##,
        title = escape_xml(&graph.title),
    ));

    if shift_x > 0.1 {
        svg.push_str(&format!(r##"<g transform="translate({shift_x:.1}, 0)">
"##));
    }

    // 1. Group containers
    for gb in &group_boxes {
        if gb.id == "__ungrouped" {
            continue;
        }
        let r = gb.rect;
        svg.push_str(&format!(
            r##"<rect x="{x:.1}" y="{y:.1}" width="{w:.1}" height="{h:.1}" rx="12" fill="#FFFFFF" stroke="#E2E8F0" stroke-width="1.2" />
<text x="{tx:.1}" y="{ty:.1}" font-size="12.5" font-weight="700" fill="#475569">{title}</text>
"##,
            x = r.x,
            y = r.y,
            w = r.w,
            h = r.h,
            tx = r.x + 16.0,
            ty = r.y + 24.0,
            title = escape_xml(gb.title),
        ));
    }

    // 2. Node cards（排线已保证零穿卡，先画节点再画连线可让端口箭头完整锐利不被边框遮住）
    for gb in &group_boxes {
        for (node, r) in &gb.local_nodes {
            draw_node_card(&mut svg, ir, node, *r);
        }
    }

    // 3. Orthogonal obstacle-avoiding edges
    let edge_by_id: HashMap<&str, &EdgeIr> =
        active_edges.iter().map(|e| (e.id.as_str(), *e)).collect();
    for re in &routed.edges {
        let Some(edge) = edge_by_id.get(re.id.as_str()) else {
            continue;
        };
        let is_strong = edge.kind == "strong";
        let is_dashed = edge.kind == "dashed";
        let is_both = edge.kind == "both";
        let stroke = if is_strong {
            "#2563EB"
        } else if is_dashed {
            "#94A3B8"
        } else {
            "#64748B"
        };
        let stroke_w = if is_strong { 2.2 } else { 1.6 };
        let dash_attr = if is_dashed {
            r#" stroke-dasharray="5 4""#
        } else {
            ""
        };
        let marker_end = if is_strong {
            "url(#arrow-blue)"
        } else if is_dashed {
            "url(#arrow-muted)"
        } else {
            "url(#arrow-slate)"
        };
        let marker_start = if is_both {
            r#" marker-start="url(#arrow-slate)""#
        } else {
            ""
        };

        svg.push_str(&format!(
            r##"<path d="{path}" fill="none" stroke="{stroke}" stroke-width="{stroke_w:.1}" stroke-linejoin="round" stroke-linecap="round"{dash_attr}{marker_start} marker-end="{marker_end}" />
"##,
            path = re.svg_path,
        ));
    }

    // 4. Collision-free edge label pills on top
    for re in &routed.edges {
        let Some(lbl) = &re.label else {
            continue;
        };
        let rx = lbl.x - lbl.w / 2.0;
        let ry = lbl.y - lbl.h / 2.0;
        let border = if re.is_strong { "#BFDBFE" } else { "#CBD5E1" };
        let text_c = if re.is_strong { "#1D4ED8" } else { "#475569" };
        svg.push_str(&format!(
            r##"<rect x="{rx:.1}" y="{ry:.1}" width="{tw:.1}" height="{th:.1}" rx="9.5" fill="#FFFFFF" stroke="{border}" stroke-width="1" />
<text x="{lx:.1}" y="{ty:.1}" font-size="10.5" font-weight="600" fill="{text_c}" text-anchor="middle">{text}</text>
"##,
            tw = lbl.w,
            th = lbl.h,
            lx = lbl.x,
            ty = lbl.y + 3.5,
            text = escape_xml(&lbl.text),
        ));
    }

    if shift_x > 0.1 {
        svg.push_str("</g>\n");
    }

    svg.push_str("</svg>\n");
    Some(svg)
}

fn draw_node_card(svg: &mut String, ir: &WorkspaceIr, node: &NodeIr, r: Rect) {
    let pal = node
        .badges
        .first()
        .map(|b| badge_palette(ir, b))
        .unwrap_or_else(|| badge_palette(ir, ""));

    if node.drilldown.is_some() {
        svg.push_str(&format!(
            r##"<rect x="{bx:.1}" y="{by:.1}" width="{w:.1}" height="{h:.1}" rx="9" fill="#EFF6FF" stroke="#93C5FD" stroke-width="1.1" />
"##,
            bx = r.x + 4.5,
            by = r.y + 4.5,
            w = r.w,
            h = r.h,
        ));
    }

    svg.push_str(&format!(
        r##"<rect x="{x:.1}" y="{y:.1}" width="{w:.1}" height="{h:.1}" rx="9" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="1.2" />
<rect x="{x:.1}" y="{y:.1}" width="4" height="{h:.1}" rx="2" fill="{accent}" />
"##,
        x = r.x,
        y = r.y,
        w = r.w,
        h = r.h,
        accent = pal.accent,
    ));

    // Shape indicator (db / queue) & drilldown badge
    let mut title_max_w = r.w - 26.0;
    let mut right_cursor = r.x + r.w - 10.0;
    if node.drilldown.is_some() {
        let bx = right_cursor - 18.0;
        let by = r.y + 9.0;
        right_cursor = bx - 4.0;
        title_max_w -= 24.0;
        svg.push_str(&format!(
            r##"<rect x="{bx:.1}" y="{by:.1}" width="18" height="16" rx="4" fill="#EFF6FF" stroke="#60A5FA" stroke-width="1" />
<rect x="{r1x:.1}" y="{r1y:.1}" width="8" height="6" rx="1.2" fill="none" stroke="#2563EB" stroke-width="1.1" />
<rect x="{r2x:.1}" y="{r2y:.1}" width="8" height="6" rx="1.2" fill="#FFFFFF" stroke="#2563EB" stroke-width="1.1" />
"##,
            r1x = bx + 6.5,
            r1y = by + 3.0,
            r2x = bx + 3.5,
            r2y = by + 6.5,
        ));
    }
    if let Some(shape) = node.shape.as_deref() {
        let sx = right_cursor - 14.0;
        let sy = r.y + 10.0;
        match shape {
            "db" => {
                title_max_w -= 20.0;
                svg.push_str(&format!(
                    r##"<ellipse cx="{cx:.1}" cy="{cy1:.1}" rx="7" ry="2.6" fill="#EFF6FF" stroke="#3B82F6" stroke-width="1.1" />
<path d="M {lx:.1} {cy1:.1} V {cy2:.1} A 7 2.6 0 0 0 {rx:.1} {cy2:.1} V {cy1:.1}" fill="none" stroke="#3B82F6" stroke-width="1.1" />
"##,
                    cx = sx + 7.0,
                    cy1 = sy + 3.5,
                    cy2 = sy + 12.0,
                    lx = sx,
                    rx = sx + 14.0,
                ));
            }
            "queue" => {
                title_max_w -= 20.0;
                svg.push_str(&format!(
                    r##"<rect x="{sx:.1}" y="{sy:.1}" width="14" height="12" rx="2.5" fill="#F5F3FF" stroke="#7C3AED" stroke-width="1.1" />
<line x1="{l1:.1}" y1="{sy:.1}" x2="{l1:.1}" y2="{by:.1}" stroke="#7C3AED" stroke-width="1" />
<line x1="{l2:.1}" y1="{sy:.1}" x2="{l2:.1}" y2="{by:.1}" stroke="#7C3AED" stroke-width="1" />
"##,
                    l1 = sx + 4.8,
                    l2 = sx + 9.4,
                    by = sy + 12.0,
                ));
            }
            _ => {}
        }
    }

    let title_lines = wrap_text(&node.title, title_max_w, 12.5, 1);
    let title_text = title_lines.first().map(String::as_str).unwrap_or(&node.title);
    svg.push_str(&format!(
        r##"<text x="{tx:.1}" y="{ty:.1}" font-size="12.5" font-weight="700" fill="#0F172A">{title}</text>
"##,
        tx = r.x + 14.0,
        ty = r.y + 23.0,
        title = escape_xml(title_text),
    ));

    let mut cur_y = r.y + 32.0;

    if !node.badges.is_empty() {
        let mut bx = r.x + 14.0;
        for badge in node.badges.iter().take(3) {
            let bw = draw_badge_pill(svg, ir, badge, bx, cur_y);
            bx += bw + 6.0;
            if bx > r.x + r.w - 30.0 {
                break;
            }
        }
        cur_y += 24.0;
    }

    if let Some(sub) = &node.sub {
        let lines = wrap_text(sub, r.w - 26.0, 11.0, 2);
        for line in lines {
            svg.push_str(&format!(
                r##"<text x="{tx:.1}" y="{ty:.1}" font-size="11" fill="#475569">{line}</text>
"##,
                tx = r.x + 14.0,
                ty = cur_y + 11.0,
                line = escape_xml(&line),
            ));
            cur_y += 15.5;
        }
    }

    if !node.meta.is_empty() {
        cur_y += 4.0;
        svg.push_str(&format!(
            r##"<line x1="{x1:.1}" y1="{y:.1}" x2="{x2:.1}" y2="{y:.1}" stroke="#F1F5F9" stroke-width="1" />
"##,
            x1 = r.x + 14.0,
            x2 = r.x + r.w - 12.0,
            y = cur_y,
        ));
        cur_y += 5.0;
        let inner_w = r.w - 28.0;
        for item in &node.meta {
            let key_w = (estimate_text_width(&item.key, 9.5) + 12.0).clamp(32.0, 74.0);
            let val_w = (inner_w - key_w - 8.0).max(90.0);
            let lines = wrap_text(&item.value, val_w, 10.5, 2);
            svg.push_str(&format!(
                r##"<rect x="{kx:.1}" y="{ky:.1}" width="{kw:.1}" height="15" rx="3.5" fill="#F1F5F9" stroke="#E2E8F0" stroke-width="0.7" />
<text x="{ktx:.1}" y="{kty:.1}" font-size="9.5" font-weight="600" fill="#475569">{ktxt}</text>
"##,
                kx = r.x + 14.0,
                ky = cur_y,
                kw = key_w,
                ktx = r.x + 19.0,
                kty = cur_y + 10.8,
                ktxt = escape_xml(&item.key),
            ));
            let val_x = r.x + 14.0 + key_w + 6.0;
            if lines.is_empty() {
                cur_y += 18.0;
            } else {
                for (li, line) in lines.iter().enumerate() {
                    svg.push_str(&format!(
                        r##"<text x="{vx:.1}" y="{vy:.1}" font-size="10.5" fill="#334155">{vtxt}</text>
"##,
                        vx = val_x,
                        vy = cur_y + 11.0 + (li as f64) * 14.5,
                        vtxt = escape_xml(line),
                    ));
                }
                cur_y += (lines.len() as f64) * 14.5 + 4.0;
            }
        }
    }

    if let Some(risk) = node.risk.as_deref().filter(|s| !s.trim().is_empty()) {
        let risk_lines = wrap_text(risk, r.w - 42.0, 10.0, 1);
        let rtxt = risk_lines.first().map(String::as_str).unwrap_or(risk);
        let ry = (r.y + r.h - 22.0).max(cur_y + 2.0);
        svg.push_str(&format!(
            r##"<rect x="{rx:.1}" y="{ry:.1}" width="{rw:.1}" height="16" rx="4" fill="#FEF2F2" stroke="#FECACA" stroke-width="0.8" />
<text x="{tx:.1}" y="{ty:.1}" font-size="10" font-weight="500" fill="#B91C1C">! {txt}</text>
"##,
            rx = r.x + 12.0,
            rw = r.w - 20.0,
            tx = r.x + 17.0,
            ty = ry + 11.5,
            txt = escape_xml(rtxt),
        ));
    }
}
