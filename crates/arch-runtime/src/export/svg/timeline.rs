use super::{badge_palette, escape_xml, estimate_text_width, svg_header};
use arch_ir::{DecisionValue, TimelineIr, WorkspaceIr};
use std::collections::BTreeMap;

fn parse_minutes(hhmm: &str) -> f64 {
    let mut parts = hhmm.split(':');
    let h: f64 = parts.next().and_then(|s| s.trim().parse().ok()).unwrap_or(0.0);
    let m: f64 = parts.next().and_then(|s| s.trim().parse().ok()).unwrap_or(0.0);
    h * 60.0 + m
}

fn format_minutes(min: f64) -> String {
    let total = min.round().max(0.0) as u32;
    format!("{:02}:{:02}", total / 60, total % 60)
}

fn parse_tick_minutes(tick: Option<&str>) -> f64 {
    let Some(raw) = tick else {
        return 120.0;
    };
    let s = raw.trim().to_ascii_lowercase();
    if let Some(h) = s.strip_suffix('h')
        && let Ok(v) = h.parse::<f64>()
    {
        return (v * 60.0).max(15.0);
    }
    if let Some(m) = s.strip_suffix('m')
        && let Ok(v) = m.parse::<f64>()
    {
        return v.max(15.0);
    }
    120.0
}

pub fn render_timeline_svg(
    ir: &WorkspaceIr,
    tl: &TimelineIr,
    decisions: &BTreeMap<String, DecisionValue>,
) -> Option<String> {
    let active_lanes: Vec<(&str, Vec<&arch_ir::TimelineBarIr>)> = tl
        .lanes
        .iter()
        .map(|lane| {
            let bars: Vec<_> = lane
                .bars
                .iter()
                .filter(|b| b.when.as_ref().is_none_or(|w| w.evaluate(decisions)))
                .collect();
            (lane.title.as_str(), bars)
        })
        .filter(|(_, bars)| !bars.is_empty())
        .collect();

    let active_ms: Vec<_> = tl
        .milestones
        .iter()
        .filter(|m| m.when.as_ref().is_none_or(|w| w.evaluate(decisions)))
        .collect();

    if active_lanes.is_empty() && active_ms.is_empty() {
        return None;
    }

    let is_stages = tl.axis_kind == "stages" && !tl.stages.is_empty();
    let start_min = parse_minutes(&tl.axis_start);
    let end_min = parse_minutes(&tl.axis_end).max(start_min + 60.0);
    let span = end_min - start_min;
    let tick_step = parse_tick_minutes(tl.tick.as_deref());
    let stage_count = tl.stages.len().max(1) as f64;
    let stage_index = |name: &str| -> f64 {
        tl.stages
            .iter()
            .position(|s| s == name)
            .map(|i| i as f64)
            .unwrap_or(0.0)
    };

    let pad_x = 24.0;
    let label_col_w = 196.0;
    let track_w = 880.0;
    let total_w = pad_x * 2.0 + label_col_w + track_w;
    let track_x = pad_x + label_col_w;

    let header_h = 56.0;
    let ms_top_h = if active_ms.is_empty() { 26.0 } else { 58.0 };
    let axis_y = header_h + ms_top_h;
    let row_bar_h = 34.0;
    let row_gap = 10.0;
    let lane_pad_y = 14.0;

    let mut lane_heights: Vec<f64> = Vec::new();
    for (_, bars) in &active_lanes {
        let h = lane_pad_y * 2.0
            + (bars.len() as f64) * row_bar_h
            + (bars.len().saturating_sub(1) as f64) * row_gap;
        lane_heights.push(h.max(62.0));
    }
    let body_h: f64 = lane_heights.iter().sum();
    let total_h = axis_y + body_h + 28.0;

    let mut svg = svg_header(total_w, total_h, &tl.title);

    // Title
    svg.push_str(&format!(
        r##"<text x="{pad_x:.1}" y="34" font-size="16" font-weight="700" fill="#0F172A">{title}</text>
<text x="{sub_x:.1}" y="34" font-size="11.5" fill="#64748B" text-anchor="end">{start} — {end}</text>
"##,
        title = escape_xml(&tl.title),
        sub_x = total_w - pad_x,
        start = escape_xml(&tl.axis_start),
        end = escape_xml(&tl.axis_end),
    ));

    // Container panel
    svg.push_str(&format!(
        r##"<rect x="{pad_x:.1}" y="{y:.1}" width="{w:.1}" height="{h:.1}" rx="10" fill="#FFFFFF" stroke="#E2E8F0" stroke-width="1" />
"##,
        y = axis_y - 24.0,
        w = total_w - pad_x * 2.0,
        h = body_h + 24.0,
    ));

    // Axis ticks + vertical grid lines
    if is_stages {
        for (idx, stage_lbl) in tl.stages.iter().enumerate() {
            let x_left = track_x + (idx as f64 / stage_count) * track_w;
            let x_center = track_x + ((idx as f64 + 0.5) / stage_count) * track_w;
            svg.push_str(&format!(
                r##"<line x1="{x_left:.1}" y1="{y1:.1}" x2="{x_left:.1}" y2="{y2:.1}" stroke="#E2E8F0" stroke-width="1" stroke-dasharray="3 3" />
<text x="{x_center:.1}" y="{ty:.1}" font-size="10.5" fill="#475569" font-weight="600" text-anchor="middle" class="mono">{lbl}</text>
"##,
                y1 = axis_y,
                y2 = axis_y + body_h,
                ty = axis_y - 8.0,
                lbl = escape_xml(stage_lbl),
            ));
        }
    } else {
        let mut t = start_min;
        while t <= end_min + 0.1 {
            let ratio = ((t - start_min) / span).clamp(0.0, 1.0);
            let x = track_x + ratio * track_w;
            svg.push_str(&format!(
                r##"<line x1="{x:.1}" y1="{y1:.1}" x2="{x:.1}" y2="{y2:.1}" stroke="#E2E8F0" stroke-width="1" stroke-dasharray="3 3" />
<text x="{x:.1}" y="{ty:.1}" font-size="10.5" fill="#64748B" text-anchor="middle" class="mono">{lbl}</text>
"##,
                y1 = axis_y,
                y2 = axis_y + body_h,
                ty = axis_y - 8.0,
                lbl = format_minutes(t),
            ));
            t += tick_step;
        }
    }

    // Horizontal axis border
    svg.push_str(&format!(
        r##"<line x1="{pad_x:.1}" y1="{axis_y:.1}" x2="{x2:.1}" y2="{axis_y:.1}" stroke="#CBD5E1" stroke-width="1" />
<line x1="{track_x:.1}" y1="{y1:.1}" x2="{track_x:.1}" y2="{y2:.1}" stroke="#E2E8F0" stroke-width="1" />
"##,
        x2 = total_w - pad_x,
        y1 = axis_y - 24.0,
        y2 = axis_y + body_h,
    ));

    // Lanes and bars
    let mut cur_y = axis_y;
    for (idx, ((lane_title, bars), &lh)) in active_lanes.iter().zip(&lane_heights).enumerate() {
        if idx > 0 {
            svg.push_str(&format!(
                r##"<line x1="{pad_x:.1}" y1="{cur_y:.1}" x2="{x2:.1}" y2="{cur_y:.1}" stroke="#E2E8F0" stroke-width="1" />
"##,
                x2 = total_w - pad_x,
            ));
        }

        // Lane label
        svg.push_str(&format!(
            r##"<text x="{lx:.1}" y="{ly:.1}" font-size="12" font-weight="600" fill="#334155">{lbl}</text>
"##,
            lx = pad_x + 12.0,
            ly = cur_y + lh / 2.0 + 4.0,
            lbl = escape_xml(lane_title),
        ));

        for (b_idx, bar) in bars.iter().enumerate() {
            let by = cur_y + lane_pad_y + (b_idx as f64) * (row_bar_h + row_gap);
            let (s_ratio, e_ratio, is_point) = if is_stages {
                let si = stage_index(&bar.start);
                let ei = stage_index(&bar.end).max(si);
                (
                    (si / stage_count).clamp(0.0, 1.0),
                    ((ei + 1.0) / stage_count).clamp(0.0, 1.0),
                    false,
                )
            } else {
                let s_min = parse_minutes(&bar.start);
                let e_min = parse_minutes(&bar.end);
                (
                    ((s_min - start_min) / span).clamp(0.0, 1.0),
                    ((e_min - start_min) / span).clamp(0.0, 1.0),
                    (e_min - s_min).abs() < 1.0,
                )
            };
            let pal = bar
                .badges
                .first()
                .map(|b| badge_palette(ir, b))
                .unwrap_or_else(|| badge_palette(ir, ""));

            let time_suffix = if bar.tentative { " · 暂定" } else { "" };
            let bar_label = if is_point || bar.start == bar.end {
                format!("{} ({}{})", bar.title, bar.start, time_suffix)
            } else {
                format!("{} ({}–{}{})", bar.title, bar.start, bar.end, time_suffix)
            };
            let dash_attr = if bar.tentative {
                r#" stroke-dasharray="5 3""#
            } else {
                ""
            };
            let has_risk = bar.risk.as_deref().is_some_and(|r| !r.trim().is_empty());

            if is_point {
                let cx = track_x + s_ratio * track_w;
                let pill_w = (estimate_text_width(&bar_label, 11.0) + 24.0).clamp(96.0, 260.0);
                let align_left = cx + pill_w > track_x + track_w - 8.0;
                let rx = if align_left {
                    (cx - pill_w + 8.0).max(track_x + 4.0)
                } else {
                    (cx - 8.0).min(track_x + track_w - pill_w - 4.0)
                };
                svg.push_str(&format!(
                    r##"<rect x="{rx:.1}" y="{by:.1}" width="{pill_w:.1}" height="{row_bar_h:.1}" rx="17" fill="{bg}" stroke="{border}" stroke-width="1.4"{dash_attr} />
<circle cx="{dot_x:.1}" cy="{dot_y:.1}" r="4" fill="{accent}" />
<text x="{tx:.1}" y="{ty:.1}" font-size="11" font-weight="600" fill="{text}">{lbl}</text>
"##,
                    bg = pal.bg,
                    border = pal.border,
                    dot_x = rx + 12.0,
                    dot_y = by + row_bar_h / 2.0,
                    accent = pal.accent,
                    tx = rx + 22.0,
                    ty = by + 21.0,
                    text = pal.text,
                    lbl = escape_xml(&bar_label),
                ));
                if has_risk {
                    let bx_c = rx + pill_w - 2.0;
                    let by_c = by + 2.0;
                    svg.push_str(&format!(
                        r##"<circle cx="{bx_c:.1}" cy="{by_c:.1}" r="7.5" fill="#F59E0B" stroke="#FFFFFF" stroke-width="1.5" />
<text x="{bx_c:.1}" y="{ty:.1}" font-size="10" font-weight="800" fill="#FFFFFF" text-anchor="middle">!</text>
"##,
                        ty = by_c + 3.5,
                    ));
                }
            } else {
                let bx = track_x + s_ratio * track_w;
                let raw_w = ((e_ratio - s_ratio) * track_w).max(16.0);
                let text_w = estimate_text_width(&bar_label, 11.0);
                svg.push_str(&format!(
                    r##"<rect x="{bx:.1}" y="{by:.1}" width="{raw_w:.1}" height="{row_bar_h:.1}" rx="7" fill="{bg}" stroke="{border}" stroke-width="1.4"{dash_attr} />
<rect x="{bx:.1}" y="{by:.1}" width="4" height="{row_bar_h:.1}" rx="2" fill="{accent}" />
"##,
                    bg = pal.bg,
                    border = pal.border,
                    accent = pal.accent,
                ));
                if raw_w >= text_w + 18.0 {
                    svg.push_str(&format!(
                        r##"<text x="{tx:.1}" y="{ty:.1}" font-size="11" font-weight="600" fill="{text}">{lbl}</text>
"##,
                        tx = bx + 10.0,
                        ty = by + 21.0,
                        text = pal.text,
                        lbl = escape_xml(&bar_label),
                    ));
                } else {
                    let place_left = bx + raw_w + text_w + 14.0 > track_x + track_w;
                    let (tx, anchor) = if place_left {
                        (bx - 6.0, "end")
                    } else {
                        (bx + raw_w + 8.0, "start")
                    };
                    svg.push_str(&format!(
                        r##"<text x="{tx:.1}" y="{ty:.1}" font-size="11" font-weight="600" fill="#334155" text-anchor="{anchor}">{lbl}</text>
"##,
                        ty = by + 21.0,
                        lbl = escape_xml(&bar_label),
                    ));
                }
                if has_risk {
                    let bx_c = bx + raw_w - 2.0;
                    let by_c = by + 2.0;
                    svg.push_str(&format!(
                        r##"<circle cx="{bx_c:.1}" cy="{by_c:.1}" r="7.5" fill="#F59E0B" stroke="#FFFFFF" stroke-width="1.5" />
<text x="{bx_c:.1}" y="{ty:.1}" font-size="10" font-weight="800" fill="#FFFFFF" text-anchor="middle">!</text>
"##,
                        ty = by_c + 3.5,
                    ));
                }
            }
        }
        cur_y += lh;
    }

    // Milestones (vertical dashed lines + staggered badges)
    for (idx, ms) in active_ms.iter().enumerate() {
        let ratio = if is_stages {
            ((stage_index(&ms.at) + 0.5) / stage_count).clamp(0.0, 1.0)
        } else {
            let m_min = parse_minutes(&ms.at);
            ((m_min - start_min) / span).clamp(0.0, 1.0)
        };
        let mx = track_x + ratio * track_w;
        let pal = ms
            .badges
            .first()
            .map(|b| badge_palette(ir, b))
            .unwrap_or_else(|| badge_palette(ir, ""));
        let tag_y = header_h + if idx % 2 == 0 { 2.0 } else { 22.0 };
        let label = format!("{} · {}", ms.at, ms.title);
        let tw = estimate_text_width(&label, 10.5) + 14.0;
        let rx = (mx - tw / 2.0).clamp(track_x, track_x + track_w - tw);

        svg.push_str(&format!(
            r##"<line x1="{mx:.1}" y1="{y1:.1}" x2="{mx:.1}" y2="{y2:.1}" stroke="{accent}" stroke-width="1.5" stroke-dasharray="5 3" />
<rect x="{rx:.1}" y="{tag_y:.1}" width="{tw:.1}" height="18" rx="9" fill="{bg}" stroke="{border}" stroke-width="1" />
<text x="{tx:.1}" y="{ty:.1}" font-size="10.5" font-weight="600" fill="{text}" text-anchor="middle">{lbl}</text>
"##,
            y1 = tag_y + 18.0,
            y2 = axis_y + body_h,
            accent = pal.accent,
            bg = pal.bg,
            border = pal.border,
            tx = rx + tw / 2.0,
            ty = tag_y + 12.5,
            text = pal.text,
            lbl = escape_xml(&label),
        ));
    }

    svg.push_str("</svg>\n");
    Some(svg)
}
