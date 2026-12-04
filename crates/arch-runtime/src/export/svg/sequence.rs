use super::{badge_palette, escape_xml, estimate_text_width, svg_header, wrap_text};
use arch_ir::{DecisionValue, SequenceIr, SequenceStepIr, WorkspaceIr};
use std::collections::BTreeMap;

pub fn render_sequence_svg(
    ir: &WorkspaceIr,
    seq: &SequenceIr,
    decisions: &BTreeMap<String, DecisionValue>,
) -> Option<String> {
    if seq.participants.is_empty() {
        return None;
    }

    let active_steps: Vec<&SequenceStepIr> = seq
        .steps
        .iter()
        .filter(|s| match s {
            SequenceStepIr::Message { when, .. } | SequenceStepIr::Note { when, .. } => {
                when.as_ref().is_none_or(|w| w.evaluate(decisions))
            }
        })
        .collect();

    let pad_x = 36.0;
    let box_w = 156.0;
    let box_h = 46.0;
    let col_gap = 64.0;
    let count = seq.participants.len();
    let total_w = (pad_x * 2.0 + (count as f64) * box_w + (count.saturating_sub(1) as f64) * col_gap)
        .max(560.0);

    let mut col_center: BTreeMap<&str, f64> = BTreeMap::new();
    for (idx, p) in seq.participants.iter().enumerate() {
        let cx = pad_x + (idx as f64) * (box_w + col_gap) + box_w / 2.0;
        col_center.insert(p.id.as_str(), cx);
    }

    let header_y = 54.0;
    let mut step_ys: Vec<(f64, f64)> = Vec::new();
    let mut cur_y = header_y + box_h + 34.0;
    for step in &active_steps {
        match step {
            SequenceStepIr::Message { from, to, .. } => {
                let h = if from == to { 62.0 } else { 52.0 };
                step_ys.push((cur_y, h));
                cur_y += h;
            }
            SequenceStepIr::Note { text, over, .. } => {
                let note_w = compute_note_width(&col_center, over, box_w);
                let lines = wrap_text(text, (note_w - 28.0).max(120.0), 11.5, 4);
                let h = 24.0 + (lines.len().max(1) as f64) * 16.0 + 18.0;
                step_ys.push((cur_y, h));
                cur_y += h;
            }
        }
    }

    let footer_y = cur_y + 12.0;
    let total_h = footer_y + box_h + 28.0;

    let mut svg = svg_header(total_w, total_h, &seq.title);

    // Title
    svg.push_str(&format!(
        r##"<text x="{pad_x:.1}" y="34" font-size="16" font-weight="700" fill="#0F172A">{title}</text>
"##,
        title = escape_xml(&seq.title),
    ));

    // Lifelines
    for p in &seq.participants {
        let cx = col_center[p.id.as_str()];
        svg.push_str(&format!(
            r##"<line x1="{cx:.1}" y1="{y1:.1}" x2="{cx:.1}" y2="{y2:.1}" stroke="#CBD5E1" stroke-width="1.5" stroke-dasharray="5 4" />
"##,
            y1 = header_y + box_h,
            y2 = footer_y,
        ));
    }

    // Top & bottom participant boxes
    for y in [header_y, footer_y] {
        for p in &seq.participants {
            let cx = col_center[p.id.as_str()];
            let bx = cx - box_w / 2.0;
            let pal = p
                .badges
                .first()
                .map(|b| badge_palette(ir, b))
                .unwrap_or_else(|| badge_palette(ir, ""));
            svg.push_str(&format!(
                r##"<rect x="{bx:.1}" y="{y:.1}" width="{box_w:.1}" height="{box_h:.1}" rx="8" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="1.2" />
<rect x="{bx:.1}" y="{y:.1}" width="{box_w:.1}" height="4" rx="2" fill="{accent}" />
<text x="{cx:.1}" y="{ty:.1}" font-size="12.5" font-weight="700" fill="#0F172A" text-anchor="middle">{title}</text>
<text x="{cx:.1}" y="{iy:.1}" font-size="10" fill="#64748B" text-anchor="middle" class="mono">{id}</text>
"##,
                accent = pal.accent,
                ty = y + 23.0,
                iy = y + 38.0,
                title = escape_xml(&p.title),
                id = escape_xml(&p.id),
            ));
        }
    }

    // Steps
    for (step, &(sy, _sh)) in active_steps.iter().zip(&step_ys) {
        match step {
            SequenceStepIr::Message {
                from,
                to,
                arrow,
                label,
                ..
            } => {
                let Some(&fx) = col_center.get(from.as_str()) else {
                    continue;
                };
                let Some(&tx) = col_center.get(to.as_str()) else {
                    continue;
                };
                let is_async = arrow == "async";
                let stroke = if is_async { "#64748B" } else { "#2563EB" };
                let dash = if is_async {
                    r#" stroke-dasharray="5 3""#
                } else {
                    ""
                };
                let marker = if is_async {
                    "url(#arrow-slate)"
                } else {
                    "url(#arrow-blue)"
                };

                if from == to {
                    let loop_w = 56.0;
                    let loop_h = 26.0;
                    let path = format!(
                        "M {fx:.1} {sy:.1} H {:.1} V {:.1} H {:.1}",
                        fx + loop_w,
                        sy + loop_h,
                        fx + 4.0
                    );
                    svg.push_str(&format!(
                        r##"<path d="{path}" fill="none" stroke="{stroke}" stroke-width="1.6"{dash} marker-end="{marker}" />
<text x="{lx:.1}" y="{ly:.1}" font-size="11.5" font-weight="500" fill="#1E293B">{lbl}</text>
"##,
                        lx = fx + loop_w + 8.0,
                        ly = sy + loop_h / 2.0 + 4.0,
                        lbl = escape_xml(label),
                    ));
                } else {
                    let dir = if tx > fx { 1.0 } else { -1.0 };
                    let x1 = fx + dir * 4.0;
                    let x2 = tx - dir * 6.0;
                    let mx = (x1 + x2) / 2.0;
                    let tw = estimate_text_width(label, 11.5) + 14.0;
                    let pill_x = (mx - tw / 2.0).clamp(pad_x, total_w - pad_x - tw);

                    svg.push_str(&format!(
                        r##"<line x1="{x1:.1}" y1="{ly:.1}" x2="{x2:.1}" y2="{ly:.1}" stroke="{stroke}" stroke-width="1.7"{dash} marker-end="{marker}" />
<rect x="{pill_x:.1}" y="{py:.1}" width="{tw:.1}" height="20" rx="5" fill="#F8FAFC" />
<text x="{tx_mid:.1}" y="{ty:.1}" font-size="11.5" font-weight="500" fill="#0F172A" text-anchor="middle">{lbl}</text>
"##,
                        ly = sy + 18.0,
                        py = sy - 6.0,
                        tx_mid = pill_x + tw / 2.0,
                        ty = sy + 8.0,
                        lbl = escape_xml(label),
                    ));
                }
            }
            SequenceStepIr::Note { over, text, .. } => {
                let (min_x, max_x) = note_bounds(&col_center, over, box_w, pad_x, total_w - pad_x);
                let nw = (max_x - min_x).max(180.0);
                let lines = wrap_text(text, nw - 24.0, 11.5, 4);
                let nh = 16.0 + (lines.len().max(1) as f64) * 16.0;
                svg.push_str(&format!(
                    r##"<rect x="{min_x:.1}" y="{sy:.1}" width="{nw:.1}" height="{nh:.1}" rx="7" fill="#FFFBEB" stroke="#FCD34D" stroke-width="1.2" />
"##
                ));
                for (li, line) in lines.iter().enumerate() {
                    svg.push_str(&format!(
                        r##"<text x="{tx:.1}" y="{ty:.1}" font-size="11.5" fill="#92400E" text-anchor="middle">{line}</text>
"##,
                        tx = min_x + nw / 2.0,
                        ty = sy + 18.0 + (li as f64) * 16.0,
                        line = escape_xml(line),
                    ));
                }
            }
        }
    }

    svg.push_str("</svg>\n");
    Some(svg)
}

fn note_bounds(
    col_center: &BTreeMap<&str, f64>,
    over: &[String],
    box_w: f64,
    fallback_l: f64,
    fallback_r: f64,
) -> (f64, f64) {
    let mut xs: Vec<f64> = over
        .iter()
        .filter_map(|id| col_center.get(id.as_str()).copied())
        .collect();
    if xs.is_empty() {
        return (fallback_l + 40.0, fallback_r - 40.0);
    }
    xs.sort_by(|a, b| a.total_cmp(b));
    let l = xs[0] - box_w * 0.42;
    let r = *xs.last().unwrap() + box_w * 0.42;
    (l, r)
}

fn compute_note_width(col_center: &BTreeMap<&str, f64>, over: &[String], box_w: f64) -> f64 {
    let (l, r) = note_bounds(col_center, over, box_w, 0.0, 480.0);
    (r - l).max(180.0)
}
