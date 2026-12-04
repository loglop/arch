use super::router::{route_edges, Rect, RouteConfig, RouteEdgeInput, RouteNode};
use super::{badge_palette, escape_xml, estimate_text_width, palette_by_color, svg_header};
use arch_ir::{DecisionValue, EntityFieldIr, EntityIr, ErIr, ErRelationIr, WorkspaceIr};
use std::collections::{BTreeMap, BTreeSet, HashMap};

const CARD_W: f64 = 278.0;
const BASE_GAP_X: f64 = 72.0;
const BASE_GAP_Y: f64 = 88.0;
const PAD_X: f64 = 32.0;
const HEADER_H: f64 = 56.0;
const MAX_ROW_COLS: usize = 4;

fn field_tag_color(tag: &str) -> &'static str {
    match tag {
        "PK" => "amber",
        "FK" => "blue",
        "UK" => "purple",
        "NEW" => "green",
        "IDX" => "cyan",
        _ => "slate",
    }
}

fn format_relation_label(rel: &ErRelationIr) -> String {
    match &rel.label {
        Some(l) if !l.trim().is_empty() => format!("{} · {}", rel.cardinality, l.trim()),
        _ => rel.cardinality.clone(),
    }
}

struct ErTierPlan<'a> {
    rows: Vec<Vec<&'a EntityIr>>,
    adj: BTreeMap<&'a str, BTreeSet<&'a str>>,
    primary_hub: &'a str,
    secondary_hubs: BTreeSet<&'a str>,
}

/// 按 Hub 与关联拓扑分层，并拆分为单行不超过 4 张表的可读层级行。
fn build_er_tiers<'a>(
    entities: &[&'a EntityIr],
    relations: &[&'a ErRelationIr],
) -> ErTierPlan<'a> {
    let mut adj: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
    for e in entities {
        adj.insert(e.id.as_str(), BTreeSet::new());
    }
    for r in relations {
        if r.from != r.to {
            adj.entry(r.from.as_str()).or_default().insert(r.to.as_str());
            adj.entry(r.to.as_str()).or_default().insert(r.from.as_str());
        }
    }

    // 选定主 Hub（最高连接度，平手按 ID 稳定排序）
    let mut primary_hub = entities[0].id.as_str();
    let mut max_deg = 0usize;
    for e in entities {
        let d = adj.get(e.id.as_str()).map(|s| s.len()).unwrap_or(0);
        if d > max_deg || (d == max_deg && e.id.as_str() < primary_hub) {
            max_deg = d;
            primary_hub = e.id.as_str();
        }
    }

    // 若所有实体都无连边，退化为最多 3 列网格行
    if max_deg == 0 {
        let mut rows: Vec<Vec<&EntityIr>> = Vec::new();
        for chunk in entities.chunks(3) {
            rows.push(chunk.to_vec());
        }
        return ErTierPlan {
            rows,
            adj,
            primary_hub,
            secondary_hubs: BTreeSet::new(),
        };
    }

    // 识别与主 Hub 呈 1:1 且度数 >= 3 的次级 Hub
    let mut secondary_hubs: BTreeSet<&str> = BTreeSet::new();
    if let Some(hub_nbs) = adj.get(primary_hub) {
        for &nb in hub_nbs {
            let nb_deg = adj.get(nb).map(|s| s.len()).unwrap_or(0);
            let is_one_to_one = relations.iter().any(|r| {
                ((r.from == primary_hub && r.to == nb) || (r.from == nb && r.to == primary_hub))
                    && (r.cardinality.contains("1--1") || r.cardinality.contains("1:1"))
            });
            if is_one_to_one && nb_deg >= 3 {
                secondary_hubs.insert(nb);
            }
        }
    }

    let mut tier_of: HashMap<&str, usize> = HashMap::new();
    tier_of.insert(primary_hub, 1);
    for &sh in &secondary_hubs {
        tier_of.insert(sh, 1);
    }

    for e in entities {
        let id = e.id.as_str();
        if tier_of.contains_key(id) {
            continue;
        }
        let nbs = &adj[id];
        if nbs.contains(primary_hub) {
            let deg = nbs.len();
            let is_11 = relations.iter().any(|r| {
                ((r.from == primary_hub && r.to == id) || (r.from == id && r.to == primary_hub))
                    && (r.cardinality == "1--1" || r.cardinality == "1:1")
            });
            if deg == 1 && (is_11 || id.contains("audit") || id.contains("tag")) {
                tier_of.insert(id, 0);
            } else {
                tier_of.insert(id, 2);
            }
        } else if secondary_hubs.iter().any(|sh| nbs.contains(sh)) {
            tier_of.insert(id, 2);
        } else {
            tier_of.insert(id, 3);
        }
    }

    let mut raw_tiers: [Vec<&EntityIr>; 4] = [Vec::new(), Vec::new(), Vec::new(), Vec::new()];
    for e in entities {
        let t = *tier_of.get(e.id.as_str()).unwrap_or(&2);
        raw_tiers[t].push(*e);
    }

    // Tier 1 固定主 Hub 在左、次级 Hub 在右；Tier 2 将次级 Hub 的子节点聚到右侧
    raw_tiers[1].sort_by_key(|e| (if e.id == primary_hub { 0 } else { 1 }, e.id.as_str()));
    if !secondary_hubs.is_empty() {
        raw_tiers[2].sort_by_key(|e| {
            let nbs = &adj[e.id.as_str()];
            let belongs_sec = secondary_hubs.iter().any(|sh| nbs.contains(sh));
            (if belongs_sec { 1 } else { 0 }, e.id.as_str())
        });
    }

    // 超宽层按最多 MAX_ROW_COLS 张表拆行，保持 SVG 纵横比清晰
    let mut rows: Vec<Vec<&EntityIr>> = Vec::new();
    for tier in raw_tiers {
        if tier.is_empty() {
            continue;
        }
        for chunk in tier.chunks(MAX_ROW_COLS) {
            rows.push(chunk.to_vec());
        }
    }
    ErTierPlan {
        rows,
        adj,
        primary_hub,
        secondary_hubs,
    }
}

/// 将 `ErIr` 渲染为静态 SVG（按关联分层 + 重心排序 + 自适应行列距 + 避障正交排线）。
pub fn render_er_svg(
    ir: &WorkspaceIr,
    er: &ErIr,
    decisions: &BTreeMap<String, DecisionValue>,
) -> Option<String> {
    let entities: Vec<&EntityIr> = er
        .entities
        .iter()
        .filter(|e| e.when.as_ref().is_none_or(|w| w.evaluate(decisions)))
        .collect();
    if entities.is_empty() {
        return None;
    }

    let ent_ids: BTreeSet<&str> = entities.iter().map(|e| e.id.as_str()).collect();
    let relations: Vec<&ErRelationIr> = er
        .relations
        .iter()
        .filter(|r| ent_ids.contains(r.from.as_str()) && ent_ids.contains(r.to.as_str()))
        .filter(|r| r.when.as_ref().is_none_or(|w| w.evaluate(decisions)))
        .collect();

    let active_fields_map: BTreeMap<&str, Vec<&EntityFieldIr>> = entities
        .iter()
        .map(|e| {
            let fs: Vec<_> = e
                .fields
                .iter()
                .filter(|f| f.when.as_ref().is_none_or(|w| w.evaluate(decisions)))
                .collect();
            (e.id.as_str(), fs)
        })
        .collect();

    let ErTierPlan {
        mut rows,
        adj,
        primary_hub,
        secondary_hubs,
    } = build_er_tiers(&entities, &relations);

    // 计算每行相邻实体对之间的自适应水平间距（若有直接水平连边，按标签宽度撑开列距避免盖字段）
    let pair_label_gap = |a_id: &str, b_id: &str| -> f64 {
        let mut needed = BASE_GAP_X;
        for r in &relations {
            if (r.from == a_id && r.to == b_id) || (r.from == b_id && r.to == a_id) {
                let lbl = format_relation_label(r);
                let lw = (estimate_text_width(&lbl, 10.0) + 14.0).min(196.0);
                needed = needed.max(lw + 34.0);
            }
        }
        needed
    };

    // 先按重心排序逐行减少跨层交叉（以先前已排行的邻接节点 X 均值为基准）
    let mut provisional_x: HashMap<&str, f64> = HashMap::new();
    let row_span_width = |row: &[&EntityIr]| -> f64 {
        if row.is_empty() {
            return 0.0;
        }
        let mut w = (row.len() as f64) * CARD_W;
        for pair in row.windows(2) {
            w += pair_label_gap(pair[0].id.as_str(), pair[1].id.as_str());
        }
        w
    };
    let max_row_w = rows
        .iter()
        .map(|r| row_span_width(r))
        .fold(920.0_f64, f64::max);

    for row in &mut rows {
        if !provisional_x.is_empty() && row.len() > 1 {
            row.sort_by(|a, b| {
                let avg = |id: &str| -> f64 {
                    let mut sum = 0.0;
                    let mut cnt = 0usize;
                    if let Some(nbs) = adj.get(id) {
                        for &nb in nbs {
                            if let Some(&px) = provisional_x.get(nb) {
                                sum += px;
                                cnt += 1;
                            }
                        }
                    }
                    if cnt > 0 {
                        sum / (cnt as f64)
                    } else {
                        max_row_w / 2.0
                    }
                };
                avg(a.id.as_str())
                    .total_cmp(&avg(b.id.as_str()))
                    .then_with(|| a.id.cmp(&b.id))
            });
        }
        let rw = row_span_width(row);
        let mut cx = PAD_X + (max_row_w - rw) / 2.0;
        for (ci, ent) in row.iter().enumerate() {
            provisional_x.insert(ent.id.as_str(), cx + CARD_W / 2.0);
            cx += CARD_W;
            if ci + 1 < row.len() {
                cx += pair_label_gap(ent.id.as_str(), row[ci + 1].id.as_str());
            }
        }
    }

    // 建立实体所在行索引，用于动态扩展跨层垂直间距与同行跨卡底部净空
    let mut row_of_ent: HashMap<&str, (usize, usize)> = HashMap::new();
    for (ri, row) in rows.iter().enumerate() {
        for (ci, ent) in row.iter().enumerate() {
            row_of_ent.insert(ent.id.as_str(), (ri, ci));
        }
    }

    let gap_count = rows.len().saturating_sub(1);
    let mut row_gaps = vec![BASE_GAP_Y; gap_count];
    for (ri, slot) in row_gaps.iter_mut().enumerate() {
        let mut crossing = 0usize;
        let mut same_row_skip = 0usize;
        for r in &relations {
            let (Some(&(ra, ca)), Some(&(rb, cb))) = (
                row_of_ent.get(r.from.as_str()),
                row_of_ent.get(r.to.as_str()),
            ) else {
                continue;
            };
            let lo = ra.min(rb);
            let hi = ra.max(rb);
            if lo <= ri && hi > ri {
                crossing += 1;
            } else if ra == ri && rb == ri && ca.abs_diff(cb) > 1 {
                same_row_skip += 1;
            }
        }
        *slot = (BASE_GAP_Y
            + (crossing.saturating_sub(1) as f64) * 14.0
            + (same_row_skip as f64) * 24.0)
            .clamp(BASE_GAP_Y, 176.0);
    }

    // 重新计算最终精确坐标（主+次 Hub 双卡行适度拉宽对齐各自子表）
    let final_max_w = rows
        .iter()
        .map(|r| row_span_width(r))
        .fold(920.0_f64, f64::max);
    let mut rects: BTreeMap<&str, Rect> = BTreeMap::new();
    let mut bands: HashMap<&str, (f64, f64)> = HashMap::new();
    let mut ordered: Vec<&EntityIr> = Vec::with_capacity(entities.len());
    let mut cur_y = HEADER_H + 12.0;

    for (ri, row) in rows.iter().enumerate() {
        let mut row_h = 0.0_f64;
        let card_heights: Vec<f64> = row
            .iter()
            .map(|ent| {
                let fcount = active_fields_map[ent.id.as_str()].len().max(1);
                let h = 42.0 + (fcount as f64) * 24.0 + 10.0;
                row_h = row_h.max(h);
                h
            })
            .collect();

        let use_hub_spread =
            row.len() == 2 && !secondary_hubs.is_empty() && row[0].id == primary_hub;
        let mut gaps: Vec<f64> = Vec::with_capacity(row.len().saturating_sub(1));
        for pair in row.windows(2) {
            let g = pair_label_gap(pair[0].id.as_str(), pair[1].id.as_str());
            if use_hub_spread {
                gaps.push(g.max((final_max_w * 0.42 - CARD_W).max(BASE_GAP_X * 2.0)));
            } else {
                gaps.push(g);
            }
        }
        let total_row_w = (row.len() as f64) * CARD_W + gaps.iter().sum::<f64>();
        let mut cx = PAD_X + ((final_max_w - total_row_w) / 2.0).max(0.0);

        for (ci, (&ent, &h)) in row.iter().zip(&card_heights).enumerate() {
            rects.insert(
                ent.id.as_str(),
                Rect {
                    x: cx,
                    y: cur_y,
                    w: CARD_W,
                    h,
                },
            );
            bands.insert(ent.id.as_str(), (cur_y, cur_y + row_h));
            ordered.push(ent);
            cx += CARD_W;
            if ci < gaps.len() {
                cx += gaps[ci];
            }
        }

        if ri < row_gaps.len() {
            cur_y += row_h + row_gaps[ri];
        } else {
            cur_y += row_h;
        }
    }

    // 统一经由共享正交避障路由器排线
    let route_nodes: Vec<RouteNode> = ordered
        .iter()
        .map(|ent| RouteNode {
            id: ent.id.clone(),
            rect: rects[ent.id.as_str()],
            band: bands.get(ent.id.as_str()).copied(),
        })
        .collect();
    let route_inputs: Vec<RouteEdgeInput> = relations
        .iter()
        .map(|rel| RouteEdgeInput {
            id: rel.id.clone(),
            from: rel.from.clone(),
            to: rel.to.clone(),
            label: Some(format_relation_label(rel)),
            from_port: None,
            to_port: None,
            route: None,
            label_pos: None,
            is_strong: false,
        })
        .collect();

    let routed = route_edges(
        &route_nodes,
        &route_inputs,
        &RouteConfig {
            back_edge_outer_gutter: false,
            corner_radius: 10.0,
            label_font_size: 10.0,
            label_height: 18.0,
            max_label_width: 196.0,
            extra_label_obstacles: Vec::new(),
        },
    );

    // 根据外侧通道与标签范围动态扩充画布尺寸防裁切
    let mut content_min_x = PAD_X;
    let mut content_max_x = PAD_X + final_max_w;
    let mut content_max_y = cur_y;
    for r in rects.values() {
        content_min_x = content_min_x.min(r.x);
        content_max_x = content_max_x.max(r.right());
        content_max_y = content_max_y.max(r.bottom());
    }
    if routed.bounds.w > 0.0 || routed.bounds.h > 0.0 {
        content_min_x = content_min_x.min(routed.bounds.x);
        content_max_x = content_max_x.max(routed.bounds.right());
        content_max_y = content_max_y.max(routed.bounds.bottom());
    }

    let shift_x = (PAD_X - content_min_x).max(0.0);
    let total_w = (content_max_x + shift_x + PAD_X).max(620.0);
    let total_h = (content_max_y + 32.0).max(240.0);

    let mut svg = svg_header(total_w, total_h, &er.title);

    svg.push_str(&format!(
        r##"<text x="{PAD_X:.1}" y="36" font-size="16" font-weight="700" fill="#0F172A">{title}</text>
"##,
        title = escape_xml(&er.title),
    ));

    if shift_x > 0.1 {
        svg.push_str(&format!(r##"<g transform="translate({shift_x:.1}, 0)">
"##));
    }

    // Draw entity cards
    for ent in &ordered {
        let r = &rects[ent.id.as_str()];
        let pal = ent
            .badges
            .first()
            .map(|b| badge_palette(ir, b))
            .unwrap_or_else(|| badge_palette(ir, ""));

        svg.push_str(&format!(
            r##"<rect x="{x:.1}" y="{y:.1}" width="{w:.1}" height="{h:.1}" rx="10" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="1.2" />
<path d="M {x:.1} {y_r:.1} Q {x:.1} {y:.1} {x_r:.1} {y:.1} H {x_e:.1} Q {x_w:.1} {y:.1} {x_w:.1} {y_r:.1} V {y_hd:.1} H {x:.1} Z" fill="{bg}" />
<line x1="{x:.1}" y1="{y_hd:.1}" x2="{x_w:.1}" y2="{y_hd:.1}" stroke="#E2E8F0" stroke-width="1" />
<text x="{tx:.1}" y="{ty:.1}" font-size="12" font-weight="700" fill="#0F172A">{title}</text>
"##,
            x = r.x,
            y = r.y,
            w = r.w,
            h = r.h,
            x_r = r.x + 10.0,
            y_r = r.y + 10.0,
            x_e = r.x + r.w - 10.0,
            x_w = r.x + r.w,
            y_hd = r.y + 38.0,
            bg = pal.bg,
            tx = r.x + 12.0,
            ty = r.y + 23.0,
            title = escape_xml(&truncate_str(&ent.title, r.w - 64.0, 12.0)),
        ));

        if let Some(first_badge) = ent.badges.first() {
            let bw = (estimate_text_width(first_badge, 10.0) + 12.0).max(28.0);
            let bx = r.x + r.w - bw - 8.0;
            let by = r.y + 10.0;
            svg.push_str(&format!(
                r##"<rect x="{bx:.1}" y="{by:.1}" width="{bw:.1}" height="18" rx="9" fill="#FFFFFF" stroke="{border}" stroke-width="1" />
<text x="{cx:.1}" y="{cy:.1}" font-size="10" font-weight="600" fill="{text}" text-anchor="middle">{lbl}</text>
"##,
                border = pal.border,
                cx = bx + bw / 2.0,
                cy = by + 12.5,
                text = pal.text,
                lbl = escape_xml(first_badge),
            ));
        }

        let fields = &active_fields_map[ent.id.as_str()];
        for (fi, f) in fields.iter().enumerate() {
            let fy = r.y + 42.0 + (fi as f64) * 24.0;
            if fi > 0 {
                svg.push_str(&format!(
                    r##"<line x1="{x1:.1}" y1="{fy:.1}" x2="{x2:.1}" y2="{fy:.1}" stroke="#F1F5F9" stroke-width="1" />
"##,
                    x1 = r.x + 8.0,
                    x2 = r.x + r.w - 8.0,
                ));
            }
            svg.push_str(&format!(
                r##"<text x="{fx:.1}" y="{ty:.1}" font-size="11" font-weight="600" fill="#1E293B" class="mono">{name}</text>
"##,
                fx = r.x + 12.0,
                ty = fy + 16.0,
                name = escape_xml(&truncate_str(&f.name, 118.0, 11.0)),
            ));

            // Right-aligned tags then type
            let mut cursor_right = r.x + r.w - 10.0;
            for tag in f.tags.iter().rev().take(2) {
                let tp = palette_by_color(field_tag_color(tag));
                let tw = (estimate_text_width(tag, 9.0) + 8.0).max(20.0);
                cursor_right -= tw;
                svg.push_str(&format!(
                    r##"<rect x="{cursor_right:.1}" y="{py:.1}" width="{tw:.1}" height="15" rx="4" fill="{bg}" stroke="{border}" stroke-width="0.8" />
<text x="{cx:.1}" y="{cy:.1}" font-size="9" font-weight="700" fill="{text}" text-anchor="middle" class="mono">{tag}</text>
"##,
                    py = fy + 4.5,
                    bg = tp.bg,
                    border = tp.border,
                    cx = cursor_right + tw / 2.0,
                    cy = fy + 15.0,
                    text = tp.text,
                    tag = escape_xml(tag),
                ));
                cursor_right -= 4.0;
            }

            svg.push_str(&format!(
                r##"<text x="{cursor_right:.1}" y="{ty:.1}" font-size="10.5" fill="#64748B" text-anchor="end" class="mono">{ft}</text>
"##,
                ty = fy + 16.0,
                ft = escape_xml(&truncate_str(&f.field_type, 84.0, 10.5)),
            ));
        }
    }

    // Draw routed orthogonal relation edges on top of card borders (guaranteed obstacle-free)
    for re in &routed.edges {
        svg.push_str(&format!(
            r##"<path d="{path}" fill="none" stroke="#64748B" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" marker-end="url(#arrow-slate)" />
"##,
            path = re.svg_path,
        ));
    }

    // Draw collision-free relation labels on top
    for re in &routed.edges {
        let Some(lbl) = &re.label else {
            continue;
        };
        svg.push_str(&format!(
            r##"<rect x="{rx:.1}" y="{ry:.1}" width="{tw:.1}" height="{th:.1}" rx="9" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="1" />
<text x="{lx:.1}" y="{ty:.1}" font-size="10" font-weight="600" fill="#475569" text-anchor="middle">{text}</text>
"##,
            rx = lbl.x - lbl.w / 2.0,
            ry = lbl.y - lbl.h / 2.0,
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

fn truncate_str(s: &str, max_px: f64, font_size: f64) -> String {
    if estimate_text_width(s, font_size) <= max_px {
        return s.to_string();
    }
    let mut out = String::new();
    for ch in s.chars() {
        let mut next = out.clone();
        next.push(ch);
        if estimate_text_width(&next, font_size) + font_size > max_px {
            out.push('…');
            return out;
        }
        out = next;
    }
    out
}
