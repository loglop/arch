use std::collections::{BTreeMap, HashSet};

use arch_ir::{ConditionExpr, DecisionValue, DocChartSpec, GraphIr, WorkspaceIr};

use super::{badge_palette, escape_xml, estimate_text_width, svg_header};

#[derive(Debug, Clone)]
pub struct ChartSegment {
    pub badge: String,
    pub count: usize,
    pub weight: i32,
}

#[derive(Debug, Clone)]
pub struct ChartRow {
    pub label: String,
    pub group_label: Option<String>,
    pub is_current: bool,
    pub total_weight: i32,
    pub total_nodes: usize,
    pub delta_vs_baseline: Option<i32>,
    pub is_baseline: bool,
    pub segments: Vec<ChartSegment>,
}

#[derive(Debug, Clone)]
pub struct ComputedDocChart {
    pub stack_badges: Vec<String>,
    pub unit: String,
    pub rows: Vec<ChartRow>,
}

/// 决定堆叠徽章顺序：优先使用 `spec.stack_by`，否则取所有定义了 weight 的徽章按权重降序。
pub fn resolve_stack_badges(ir: &WorkspaceIr, spec: &DocChartSpec) -> Vec<String> {
    if !spec.stack_by.is_empty() {
        return spec.stack_by.clone();
    }
    let mut weighted: Vec<(&String, i32)> = ir
        .meta
        .badges
        .iter()
        .filter_map(|(name, def)| def.weight.map(|w| (name, w)))
        .collect();
    weighted.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
    weighted.into_iter().map(|(name, _)| name.clone()).collect()
}

fn badge_weight(ir: &WorkspaceIr, badge: &str) -> i32 {
    ir.meta
        .badges
        .get(badge)
        .and_then(|b| b.weight)
        .unwrap_or(0)
        .max(0)
}

fn expr_mentions_decision(expr: &ConditionExpr, decision_id: &str) -> bool {
    let mut refs = Vec::new();
    expr.collect_refs(&mut refs);
    refs.iter().any(|(name, _)| name == decision_id)
}

fn calc_segments(
    ir: &WorkspaceIr,
    graph: &GraphIr,
    state: &BTreeMap<String, DecisionValue>,
    stack_badges: &[String],
    only_decision: Option<&str>,
) -> (Vec<ChartSegment>, i32, usize) {
    let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
    for b in stack_badges {
        counts.insert(b.as_str(), 0);
    }

    for node in &graph.nodes {
        let active = node.when.as_ref().is_none_or(|w| w.evaluate(state));
        if !active {
            continue;
        }
        if let Some(dec_id) = only_decision {
            let belongs = node
                .choice
                .as_ref()
                .is_some_and(|c| c.decision == dec_id)
                || node
                    .when
                    .as_ref()
                    .is_some_and(|w| expr_mentions_decision(w, dec_id));
            if !belongs {
                continue;
            }
        }
        // 若节点同时带有多个 stack_badges 内的徽章，归入权重最高的那个，防止重复计数。
        let best = node
            .badges
            .iter()
            .filter(|b| stack_badges.contains(b))
            .max_by_key(|b| badge_weight(ir, b));
        if let Some(b) = best
            && let Some(c) = counts.get_mut(b.as_str())
        {
            *c += 1;
        }
    }

    let mut segments = Vec::with_capacity(stack_badges.len());
    let mut total_weight = 0i32;
    let mut total_nodes = 0usize;
    for b in stack_badges {
        let count = *counts.get(b.as_str()).unwrap_or(&0);
        let weight = (count as i32) * badge_weight(ir, b);
        total_weight += weight;
        total_nodes += count;
        segments.push(ChartSegment {
            badge: b.clone(),
            count,
            weight,
        });
    }
    (segments, total_weight, total_nodes)
}

fn decision_values_match(
    a: &BTreeMap<String, DecisionValue>,
    b: &BTreeMap<String, DecisionValue>,
    ir: &WorkspaceIr,
) -> bool {
    for d in &ir.decisions {
        let va = a.get(&d.id).and_then(DecisionValue::as_str);
        let vb = b.get(&d.id).and_then(DecisionValue::as_str);
        if va != vb {
            return false;
        }
    }
    true
}

/// 根据当前决策态与图谱反事实计算图表数据（与前端 ECharts 计算口径完全一致）。
pub fn compute_doc_chart(
    ir: &WorkspaceIr,
    spec: &DocChartSpec,
    decisions: &BTreeMap<String, DecisionValue>,
) -> Option<ComputedDocChart> {
    if spec.chart_kind == "parity_overview" {
        let unit = spec.unit.clone().unwrap_or_else(|| "项".into());
        let done_set: Vec<&str> = if spec.done_badges.is_empty() {
            vec!["已对齐", "已完成", "done", "复用"]
        } else {
            spec.done_badges.iter().map(|s| s.as_str()).collect()
        };
        let partial_set: Vec<&str> = if spec.partial_badges.is_empty() {
            vec!["部分", "进行中", "微调", "partial"]
        } else {
            spec.partial_badges.iter().map(|s| s.as_str()).collect()
        };
        let stack_badges = vec!["已完成".to_string(), "进行中".to_string(), "待补齐".to_string()];
        let mut rows = Vec::new();
        for src in &spec.sources {
            let (default_label, done, partial, pending) = match src.kind.as_str() {
                "table" => {
                    let Some(tb) = ir.tables.iter().find(|t| t.id == src.id) else {
                        continue;
                    };
                    let mut d = 0usize;
                    let mut p = 0usize;
                    let mut r_rem = 0usize;
                    for row in &tb.rows {
                        if !row.when.as_ref().is_none_or(|w| w.evaluate(decisions)) {
                            continue;
                        }
                        let is_done = done_set
                            .iter()
                            .any(|b| row.cells.iter().any(|c| c.contains(&format!("[{b}]"))));
                        let is_part = !is_done
                            && partial_set
                                .iter()
                                .any(|b| row.cells.iter().any(|c| c.contains(&format!("[{b}]"))));
                        if is_done {
                            d += 1;
                        } else if is_part {
                            p += 1;
                        } else {
                            r_rem += 1;
                        }
                    }
                    (tb.title.clone(), d, p, r_rem)
                }
                "board" => {
                    let Some(bd) = ir.boards.iter().find(|b| b.id == src.id) else {
                        continue;
                    };
                    let term_cols: HashSet<&str> = bd
                        .columns
                        .iter()
                        .filter(|c| c.terminal)
                        .map(|c| c.id.as_str())
                        .collect();
                    let mut d = 0usize;
                    let mut p = 0usize;
                    let mut r_rem = 0usize;
                    for it in &bd.items {
                        if !it.when.as_ref().is_none_or(|w| w.evaluate(decisions)) {
                            continue;
                        }
                        if term_cols.contains(it.column.as_str()) {
                            d += 1;
                        } else if it.column == "in_progress" || it.column == "verify" {
                            p += 1;
                        } else {
                            r_rem += 1;
                        }
                    }
                    (bd.title.clone(), d, p, r_rem)
                }
                _ => continue,
            };
            let total = done + partial + pending;
            let pct = (done * 100).checked_div(total).unwrap_or(0);
            let label = format!(
                "{} ({}/{} · {}%)",
                src.label.as_deref().unwrap_or(&default_label),
                done,
                total,
                pct
            );
            rows.push(ChartRow {
                label,
                group_label: None,
                is_current: false,
                total_weight: total as i32,
                total_nodes: total,
                delta_vs_baseline: None,
                is_baseline: false,
                segments: vec![
                    ChartSegment {
                        badge: "已完成".into(),
                        count: done,
                        weight: done as i32,
                    },
                    ChartSegment {
                        badge: "进行中".into(),
                        count: partial,
                        weight: partial as i32,
                    },
                    ChartSegment {
                        badge: "待补齐".into(),
                        count: pending,
                        weight: pending as i32,
                    },
                ],
            });
        }
        return Some(ComputedDocChart {
            stack_badges,
            unit,
            rows,
        });
    }

    if spec.chart_kind == "status_summary" {
        let unit = spec.unit.clone().unwrap_or_else(|| "项".into());
        let mut rows: Vec<ChartRow> = Vec::new();
        let mut stack_badges: Vec<String> = Vec::new();

        if spec.source_kind == "table" {
            let table = ir.tables.iter().find(|t| t.id == spec.source_graph)?;
            let badges: Vec<String> = if !spec.stack_by.is_empty() {
                spec.stack_by.clone()
            } else {
                ir.meta.badges.keys().cloned().collect()
            };
            stack_badges = badges.clone();
            for badge in &badges {
                let token = format!("[{badge}]");
                let count = table
                    .rows
                    .iter()
                    .filter(|r| r.when.as_ref().is_none_or(|w| w.evaluate(decisions)))
                    .filter(|r| r.cells.iter().any(|c| c.contains(&token)))
                    .count();
                rows.push(ChartRow {
                    label: badge.clone(),
                    group_label: None,
                    is_current: false,
                    total_weight: count as i32,
                    total_nodes: count,
                    delta_vs_baseline: None,
                    is_baseline: false,
                    segments: vec![ChartSegment {
                        badge: badge.clone(),
                        count,
                        weight: count as i32,
                    }],
                });
            }
            return Some(ComputedDocChart {
                stack_badges,
                unit,
                rows,
            });
        }

        if spec.source_kind == "board" {
            let board = ir.boards.iter().find(|b| b.id == spec.source_graph)?;
            for col in &board.columns {
                stack_badges.push(col.title.clone());
                let count = board
                    .items
                    .iter()
                    .filter(|it| it.when.as_ref().is_none_or(|w| w.evaluate(decisions)))
                    .filter(|it| it.column == col.id)
                    .count();
                rows.push(ChartRow {
                    label: col.title.clone(),
                    group_label: None,
                    is_current: false,
                    total_weight: count as i32,
                    total_nodes: count,
                    delta_vs_baseline: None,
                    is_baseline: false,
                    segments: vec![ChartSegment {
                        badge: col.title.clone(),
                        count,
                        weight: count as i32,
                    }],
                });
            }
            return Some(ComputedDocChart {
                stack_badges,
                unit,
                rows,
            });
        }
    }

    let graph = ir.graphs.iter().find(|g| g.id == spec.source_graph)?;
    let stack_badges = resolve_stack_badges(ir, spec);
    let unit = spec.unit.clone().unwrap_or_else(|| "分".into());
    let mut rows: Vec<ChartRow> = Vec::new();

    match spec.chart_kind.as_str() {
        "preset_compare" => {
            let defaults = ir.default_decision_map();
            let mut matched_preset = false;
            let mut baseline_weight: Option<i32> = None;

            for preset in &ir.presets {
                let mut sim = defaults.clone();
                for (k, v) in &preset.values {
                    sim.insert(k.clone(), v.clone());
                }
                let is_current = decision_values_match(&sim, decisions, ir);
                if is_current {
                    matched_preset = true;
                }
                let (segments, total_weight, total_nodes) =
                    calc_segments(ir, graph, &sim, &stack_badges, None);
                let is_baseline = spec
                    .baseline
                    .as_deref()
                    .is_some_and(|base| base == preset.name);
                if is_baseline {
                    baseline_weight = Some(total_weight);
                }
                rows.push(ChartRow {
                    label: preset.name.clone(),
                    group_label: None,
                    is_current,
                    total_weight,
                    total_nodes,
                    delta_vs_baseline: None,
                    is_baseline,
                    segments,
                });
            }

            if !matched_preset {
                let (segments, total_weight, total_nodes) =
                    calc_segments(ir, graph, decisions, &stack_badges, None);
                rows.push(ChartRow {
                    label: "当前自定义选择".into(),
                    group_label: None,
                    is_current: true,
                    total_weight,
                    total_nodes,
                    delta_vs_baseline: None,
                    is_baseline: false,
                    segments,
                });
            }

            if let Some(bw) = baseline_weight {
                for r in &mut rows {
                    r.delta_vs_baseline = Some(r.total_weight - bw);
                }
            }
        }
        "decision_breakdown" => {
            let mut referenced: HashSet<String> = HashSet::new();
            for ch in &graph.choices {
                referenced.insert(ch.decision.clone());
            }
            for n in &graph.nodes {
                if let Some(w) = &n.when {
                    let mut refs = Vec::new();
                    w.collect_refs(&mut refs);
                    for (name, _) in refs {
                        referenced.insert(name);
                    }
                }
            }

            let target_decisions: Vec<_> = ir
                .decisions
                .iter()
                .filter(|d| referenced.is_empty() || referenced.contains(&d.id))
                .collect();

            for dec in target_decisions {
                let cur_str = decisions
                    .get(&dec.id)
                    .and_then(DecisionValue::as_str)
                    .unwrap_or("");
                let options: Vec<(String, String, DecisionValue)> = if dec.kind == "bool" {
                    vec![
                        ("true".into(), "启用".into(), DecisionValue::Bool(true)),
                        ("false".into(), "关闭".into(), DecisionValue::Bool(false)),
                    ]
                } else {
                    dec.options
                        .iter()
                        .map(|o| (o.id.clone(), o.label.clone(), DecisionValue::String(o.id.clone())))
                        .collect()
                };

                for (opt_id, opt_label, opt_val) in options {
                    let mut sim = decisions.clone();
                    sim.insert(dec.id.clone(), opt_val);
                    let (segments, total_weight, total_nodes) =
                        calc_segments(ir, graph, &sim, &stack_badges, Some(&dec.id));
                    rows.push(ChartRow {
                        label: format!("{} · {}", dec.title, opt_label),
                        group_label: Some(dec.title.clone()),
                        is_current: cur_str == opt_id,
                        total_weight,
                        total_nodes,
                        delta_vs_baseline: None,
                        is_baseline: false,
                        segments,
                    });
                }
            }
        }
        _ => return None,
    }

    Some(ComputedDocChart {
        stack_badges,
        unit,
        rows,
    })
}

/// 导出为独立静态 SVG（水平堆叠条形图）。
pub fn render_doc_chart_svg(
    ir: &WorkspaceIr,
    title: &str,
    spec: &DocChartSpec,
    decisions: &BTreeMap<String, DecisionValue>,
) -> Option<String> {
    let data = compute_doc_chart(ir, spec, decisions)?;
    if data.rows.is_empty() {
        return None;
    }

    let pad_x = 24.0;
    let header_h = 58.0;
    let row_h = 34.0;
    let footer_h = 20.0;
    let max_label_px = data
        .rows
        .iter()
        .map(|r| estimate_text_width(&r.label, 12.0))
        .fold(120.0_f64, f64::max)
        .min(260.0);
    let label_col_w = max_label_px + 28.0;
    let bar_max_w = 340.0;
    let right_col_w = 190.0;
    let width = pad_x * 2.0 + label_col_w + bar_max_w + right_col_w;
    let height = header_h + (data.rows.len() as f64) * row_h + footer_h;

    let max_weight = data
        .rows
        .iter()
        .map(|r| r.total_weight)
        .max()
        .unwrap_or(1)
        .max(1);

    let mut svg = svg_header(width, height, title);
    svg.push_str(&format!(
        r##"<text x="{pad_x:.1}" y="28" font-size="14.5" font-weight="700" fill="#0F172A">{}</text>"##,
        escape_xml(title)
    ));

    // 图例
    let mut lx = pad_x;
    for badge in &data.stack_badges {
        let pal = badge_palette(ir, badge);
        let w = ir.meta.badges.get(badge).and_then(|b| b.weight).unwrap_or(0);
        let lbl = format!("{badge} (×{w})");
        svg.push_str(&format!(
            r##"<rect x="{lx:.1}" y="38" width="10" height="10" rx="2.5" fill="{accent}" />
<text x="{tx:.1}" y="47" font-size="11" fill="#475569">{lbl}</text>"##,
            accent = pal.accent,
            tx = lx + 14.0,
            lbl = escape_xml(&lbl),
        ));
        lx += 14.0 + estimate_text_width(&lbl, 11.0) + 14.0;
    }

    // 逐行绘制
    let bar_x0 = pad_x + label_col_w;
    for (idx, row) in data.rows.iter().enumerate() {
        let cy = header_h + (idx as f64) * row_h;
        if row.is_current {
            svg.push_str(&format!(
                r##"<rect x="{x:.1}" y="{y:.1}" width="{w:.1}" height="{h:.1}" rx="7" fill="#EFF6FF" stroke="#BFDBFE" stroke-width="1" />"##,
                x = pad_x - 8.0,
                y = cy + 2.0,
                w = width - (pad_x - 8.0) * 2.0,
                h = row_h - 4.0,
            ));
        }

        let label_text = if row.is_current {
            format!("● {}", row.label)
        } else {
            row.label.clone()
        };
        let label_fill = if row.is_current { "#1D4ED8" } else { "#334155" };
        let label_weight = if row.is_current { "700" } else { "500" };
        svg.push_str(&format!(
            r##"<text x="{x:.1}" y="{y:.1}" font-size="11.5" font-weight="{label_weight}" fill="{label_fill}" text-anchor="end">{txt}</text>"##,
            x = bar_x0 - 12.0,
            y = cy + 21.0,
            txt = escape_xml(&label_text),
        ));

        // 槽底轨道
        svg.push_str(&format!(
            r##"<rect x="{bar_x0:.1}" y="{y:.1}" width="{bar_max_w:.1}" height="14" rx="4" fill="#E2E8F0" opacity="0.55" />"##,
            y = cy + 10.0,
        ));

        // 堆叠色条
        let mut bx = bar_x0;
        for seg in &row.segments {
            if seg.weight <= 0 {
                continue;
            }
            let sw = ((seg.weight as f64) / (max_weight as f64)) * bar_max_w;
            let pal = badge_palette(ir, &seg.badge);
            svg.push_str(&format!(
                r##"<rect x="{bx:.1}" y="{y:.1}" width="{sw:.1}" height="14" rx="3" fill="{accent}" />"##,
                y = cy + 10.0,
                accent = pal.accent,
            ));
            bx += sw;
        }

        // 右侧汇总与相对基线增量
        let breakdown: Vec<String> = row
            .segments
            .iter()
            .filter(|s| s.count > 0)
            .map(|s| format!("{} {}", s.badge, s.count))
            .collect();
        let delta_str = match (row.is_baseline, row.delta_vs_baseline) {
            (true, _) => " · 基线".to_string(),
            (false, Some(d)) if d > 0 => format!(" · +{d}"),
            (false, Some(d)) if d < 0 => format!(" · {d}"),
            _ => String::new(),
        };
        let summary = format!(
            "{} {}{delta_str} ({})",
            row.total_weight,
            data.unit,
            if breakdown.is_empty() {
                "零改动".into()
            } else {
                breakdown.join(" / ")
            }
        );
        svg.push_str(&format!(
            r##"<text x="{x:.1}" y="{y:.1}" font-size="11" font-weight="600" fill="#475569">{txt}</text>"##,
            x = bar_x0 + bar_max_w + 10.0,
            y = cy + 21.0,
            txt = escape_xml(&summary),
        ));
    }

    svg.push_str("</svg>\n");
    Some(svg)
}

/// 生成标准 GFM Markdown 对照表（用于纯 MD 导出与辅助可检索表格）。
pub fn render_doc_chart_markdown(
    ir: &WorkspaceIr,
    title: &str,
    spec: &DocChartSpec,
    decisions: &BTreeMap<String, DecisionValue>,
) -> String {
    let Some(data) = compute_doc_chart(ir, spec, decisions) else {
        return String::new();
    };
    let mut md = String::new();
    md.push_str(&format!("### {title}\n\n"));

    let has_delta = data.rows.iter().any(|r| r.delta_vs_baseline.is_some());
    md.push_str("| 方案 / 分支 | 状态 | ");
    for b in &data.stack_badges {
        md.push_str(&format!("{b} | "));
    }
    if has_delta {
        md.push_str(&format!("工量({}) | 相对基线 |\n", data.unit));
    } else {
        md.push_str(&format!("工量({}) |\n", data.unit));
    }

    md.push_str("| :--- | :---: | ");
    for _ in &data.stack_badges {
        md.push_str("---: | ");
    }
    if has_delta {
        md.push_str("---: | ---: |\n");
    } else {
        md.push_str("---: |\n");
    }

    for row in &data.rows {
        let status = if row.is_current { "当前" } else { "-" };
        md.push_str(&format!("| {} | {} | ", row.label.replace('|', "\\|"), status));
        for seg in &row.segments {
            md.push_str(&format!("{} | ", seg.count));
        }
        if has_delta {
            let delta = if row.is_baseline {
                "基线".to_string()
            } else if let Some(d) = row.delta_vs_baseline {
                if d > 0 { format!("+{d}") } else { format!("{d}") }
            } else {
                "-".to_string()
            };
            md.push_str(&format!("**{}** | {} |\n", row.total_weight, delta));
        } else {
            md.push_str(&format!("**{}** |\n", row.total_weight));
        }
    }
    md.push('\n');
    md
}
