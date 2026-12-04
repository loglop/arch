pub mod chart;
mod er;
mod graph;
pub(crate) mod router;
mod sequence;
mod timeline;

pub use chart::{render_doc_chart_markdown, render_doc_chart_svg};
pub use er::render_er_svg;
pub use graph::render_graph_svg;
pub use sequence::render_sequence_svg;
pub use timeline::render_timeline_svg;

use arch_ir::WorkspaceIr;

pub(crate) const FONT_FAMILY: &str =
    "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', 'Segoe UI', Roboto, sans-serif";
pub(crate) const MONO_FONT: &str =
    "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";

#[derive(Debug, Clone, Copy)]
pub(crate) struct BadgePalette {
    pub bg: &'static str,
    pub border: &'static str,
    pub text: &'static str,
    pub accent: &'static str,
}

pub(crate) fn badge_palette(ir: &WorkspaceIr, badge_name: &str) -> BadgePalette {
    let color = ir
        .meta
        .badges
        .get(badge_name)
        .map(|b| b.color.as_str())
        .unwrap_or("slate");
    palette_by_color(color)
}

pub(crate) fn palette_by_color(color: &str) -> BadgePalette {
    match color {
        "red" | "crimson" => BadgePalette {
            bg: "#FEF2F2",
            border: "#FECACA",
            text: "#B91C1C",
            accent: "#DC2626",
        },
        "amber" => BadgePalette {
            bg: "#FFFBEB",
            border: "#FDE68A",
            text: "#B45309",
            accent: "#D97706",
        },
        "green" => BadgePalette {
            bg: "#ECFDF5",
            border: "#A7F3D0",
            text: "#047857",
            accent: "#059669",
        },
        "blue" => BadgePalette {
            bg: "#EFF6FF",
            border: "#BFDBFE",
            text: "#1D4ED8",
            accent: "#2563EB",
        },
        "purple" => BadgePalette {
            bg: "#F5F3FF",
            border: "#DDD6FE",
            text: "#6D28D9",
            accent: "#7C3AED",
        },
        "cyan" => BadgePalette {
            bg: "#ECFEFF",
            border: "#A5F3FC",
            text: "#0E7490",
            accent: "#0891B2",
        },
        _ => BadgePalette {
            bg: "#F1F5F9",
            border: "#CBD5E1",
            text: "#475569",
            accent: "#64748B",
        },
    }
}

pub(crate) fn escape_xml(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

/// Approximate text width in px for CJK + ASCII mixed strings.
pub(crate) fn estimate_text_width(s: &str, font_size: f64) -> f64 {
    let mut units = 0.0;
    for ch in s.chars() {
        if ch.is_ascii() {
            if ch == ' ' || ch == 'i' || ch == 'l' || ch == '.' || ch == ',' || ch == ':' {
                units += 0.36;
            } else if ch.is_ascii_uppercase() || ch == 'W' || ch == 'M' {
                units += 0.68;
            } else {
                units += 0.56;
            }
        } else {
            units += 1.02;
        }
    }
    units * font_size
}

/// Wrap text into at most `max_lines` lines fitting within `max_px`.
pub(crate) fn wrap_text(s: &str, max_px: f64, font_size: f64, max_lines: usize) -> Vec<String> {
    let clean = s.replace('\r', "").replace('\n', " ");
    let clean = clean.trim();
    if clean.is_empty() || max_lines == 0 {
        return vec![];
    }
    let mut lines: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut cur_w = 0.0;

    for ch in clean.chars() {
        let cw = if ch.is_ascii() {
            if ch == ' ' {
                0.36 * font_size
            } else if ch.is_ascii_uppercase() {
                0.68 * font_size
            } else {
                0.56 * font_size
            }
        } else {
            1.02 * font_size
        };

        if cur_w + cw > max_px && !current.is_empty() {
            if lines.len() + 1 == max_lines {
                let mut truncated = current.trim_end().to_string();
                if truncated.chars().count() > 2 {
                    truncated.pop();
                }
                truncated.push('…');
                lines.push(truncated);
                return lines;
            }
            lines.push(current.trim_end().to_string());
            current = String::new();
            cur_w = 0.0;
            if ch == ' ' {
                continue;
            }
        }
        current.push(ch);
        cur_w += cw;
    }
    if !current.trim().is_empty() {
        lines.push(current.trim().to_string());
    }
    lines
}

pub(crate) fn svg_header(width: f64, height: f64, title: &str) -> String {
    let w = width.ceil() as u32;
    let h = height.ceil() as u32;
    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}" role="img" aria-label="{title}">
<defs>
  <style>
    text {{ font-family: {FONT_FAMILY}; }}
    .mono {{ font-family: {MONO_FONT}; }}
  </style>
  <marker id="arrow-slate" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
    <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="#64748B" />
  </marker>
  <marker id="arrow-blue" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7.5" markerHeight="7.5" orient="auto-start-reverse">
    <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="#2563EB" />
  </marker>
  <marker id="arrow-muted" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
    <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="#94A3B8" />
  </marker>
</defs>
<rect width="100%" height="100%" rx="12" fill="#F8FAFC" />
"##,
        title = escape_xml(title),
    )
}

pub(crate) fn draw_badge_pill(
    svg: &mut String,
    ir: &WorkspaceIr,
    badge: &str,
    x: f64,
    y: f64,
) -> f64 {
    let pal = badge_palette(ir, badge);
    let tw = estimate_text_width(badge, 10.5);
    let w = (tw + 12.0).max(28.0);
    let h = 18.0;
    svg.push_str(&format!(
        r##"<rect x="{x:.1}" y="{y:.1}" width="{w:.1}" height="{h:.1}" rx="9" fill="{bg}" stroke="{border}" stroke-width="1" />
<text x="{tx:.1}" y="{ty:.1}" font-size="10.5" font-weight="600" fill="{text}" text-anchor="middle">{label}</text>
"##,
        bg = pal.bg,
        border = pal.border,
        tx = x + w / 2.0,
        ty = y + 12.5,
        text = pal.text,
        label = escape_xml(badge),
    ));
    w
}
