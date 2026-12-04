//! 共享的静态 SVG 正交避障排线与标签防碰撞引擎。
//! 负责端口有序分配、节点避障走廊/通道规划、圆角折线生成与无遮挡标签求解，
//! 供 `graph.rs` 与 `er.rs` 复用；不负责具体卡片外观绘制。

use super::estimate_text_width;
use std::collections::{BTreeMap, HashMap};

/// 轴对齐矩形，用于节点包围盒、标签包围盒与碰撞检测。
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub(crate) fn right(self) -> f64 {
        self.x + self.w
    }

    pub(crate) fn bottom(self) -> f64 {
        self.y + self.h
    }

    pub(crate) fn cx(self) -> f64 {
        self.x + self.w / 2.0
    }

    pub(crate) fn cy(self) -> f64 {
        self.y + self.h / 2.0
    }

    pub(crate) fn inflated(self, pad: f64) -> Self {
        Self {
            x: self.x - pad,
            y: self.y - pad,
            w: (self.w + pad * 2.0).max(0.0),
            h: (self.h + pad * 2.0).max(0.0),
        }
    }

    pub(crate) fn overlap_area(self, other: Self) -> f64 {
        let ox = (self.right().min(other.right()) - self.x.max(other.x)).max(0.0);
        let oy = (self.bottom().min(other.bottom()) - self.y.max(other.y)).max(0.0);
        ox * oy
    }

    pub(crate) fn segment_intersects(self, p1: (f64, f64), p2: (f64, f64), margin: f64) -> bool {
        let r = self.inflated(margin);
        let (x1, y1) = p1;
        let (x2, y2) = p2;

        // 快速路径：正交线段
        if (y1 - y2).abs() < 0.5 {
            let y = (y1 + y2) / 2.0;
            let min_x = x1.min(x2);
            let max_x = x1.max(x2);
            return y > r.y && y < r.bottom() && max_x > r.x && min_x < r.right();
        }
        if (x1 - x2).abs() < 0.5 {
            let x = (x1 + x2) / 2.0;
            let min_y = y1.min(y2);
            let max_y = y1.max(y2);
            return x > r.x && x < r.right() && max_y > r.y && min_y < r.bottom();
        }

        // 一般斜线段：Liang-Barsky 裁剪
        let dx = x2 - x1;
        let dy = y2 - y1;
        let mut t0 = 0.0_f64;
        let mut t1 = 1.0_f64;
        let checks = [
            (-dx, x1 - r.x),
            (dx, r.right() - x1),
            (-dy, y1 - r.y),
            (dy, r.bottom() - y1),
        ];
        for (p, q) in checks {
            if p.abs() < 1e-9 {
                if q <= 0.0 {
                    return false;
                }
            } else {
                let t = q / p;
                if p < 0.0 {
                    if t > t1 {
                        return false;
                    }
                    t0 = t0.max(t);
                } else {
                    if t < t0 {
                        return false;
                    }
                    t1 = t1.min(t);
                }
            }
        }
        t0 < t1
    }
}

/// 节点四侧端口方向。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(crate) enum PortSide {
    Top,
    Bottom,
    Left,
    Right,
}

impl PortSide {
    pub(crate) fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "top" | "n" | "north" => Some(Self::Top),
            "bottom" | "s" | "south" => Some(Self::Bottom),
            "left" | "w" | "west" => Some(Self::Left),
            "right" | "e" | "east" => Some(Self::Right),
            _ => None,
        }
    }
}

/// 参与避障排线的节点描述。
#[derive(Debug, Clone)]
pub(crate) struct RouteNode {
    pub id: String,
    pub rect: Rect,
    /// 所属分组/层级的纵向范围 `(top, bottom)`，用于将跨组总线严格约束在组间空白走廊内。
    pub band: Option<(f64, f64)>,
}

/// 单条待排线边的输入参数。
#[derive(Debug, Clone)]
pub(crate) struct RouteEdgeInput {
    pub id: String,
    pub from: String,
    pub to: String,
    pub label: Option<String>,
    pub from_port: Option<PortSide>,
    pub to_port: Option<PortSide>,
    pub route: Option<String>,
    pub label_pos: Option<f64>,
    pub is_strong: bool,
}

/// 排线全局参数，支持 Graph 与 ER 的差异化配置。
#[derive(Debug, Clone)]
pub(crate) struct RouteConfig {
    /// 多层反向回边是否优先走外侧回环通道（Graph 为 true，ER 为 false 优先走最短通道）。
    pub back_edge_outer_gutter: bool,
    pub corner_radius: f64,
    pub label_font_size: f64,
    pub label_height: f64,
    pub max_label_width: f64,
    /// 不可被标签覆盖的额外静态障碍区（如分组标题栏）。
    pub extra_label_obstacles: Vec<Rect>,
}

impl Default for RouteConfig {
    fn default() -> Self {
        Self {
            back_edge_outer_gutter: true,
            corner_radius: 10.0,
            label_font_size: 10.5,
            label_height: 19.0,
            max_label_width: 240.0,
            extra_label_obstacles: Vec::new(),
        }
    }
}

/// 已求解的无碰撞标签几何位置。
#[derive(Debug, Clone)]
pub(crate) struct RoutedLabel {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub text: String,
}

/// 单条边的完整排线输出。
#[derive(Debug, Clone)]
pub(crate) struct RoutedEdge {
    pub id: String,
    #[cfg_attr(not(test), allow(dead_code))]
    pub points: Vec<(f64, f64)>,
    pub svg_path: String,
    pub label: Option<RoutedLabel>,
    pub is_strong: bool,
}

/// 全部边排线结果与合并后的几何边界（供画布自动扩容防裁切）。
#[derive(Debug, Clone)]
pub(crate) struct RoutingResult {
    pub edges: Vec<RoutedEdge>,
    pub bounds: Rect,
}

/// 区间轨道分配器：仅当两条平行线段在主轴投影区间重叠时才错开轨道，避免无谓拉宽间距。
#[derive(Default)]
struct TrackAllocator {
    /// 每个轨道记录 `(coord, occupied_intervals)`。
    tracks: Vec<(f64, Vec<(f64, f64)>)>,
}

impl TrackAllocator {
    /// 在 `[min_coord, max_coord]` 范围内优先贴近 `preferred` 分配一条与 `[span_a, span_b]` 不冲突的轨道。
    /// 若 `check_clear` 返回 false（命中节点障碍），则继续尝试下一候选轨道。
    #[allow(clippy::too_many_arguments)]
    fn allocate<F>(
        &mut self,
        preferred: f64,
        min_coord: f64,
        max_coord: f64,
        step: f64,
        span_a: f64,
        span_b: f64,
        span_pad: f64,
        mut check_clear: F,
    ) -> f64
    where
        F: FnMut(f64) -> bool,
    {
        let lo = span_a.min(span_b) - span_pad;
        let hi = span_a.max(span_b) + span_pad;
        let base = preferred.clamp(min_coord, max_coord);

        // 生成以 base 为中心交替向外扩散的候选坐标
        let mut candidates = vec![base];
        for k in 1..=20 {
            let delta = (k as f64) * step;
            let p_hi = base + delta;
            let p_lo = base - delta;
            if p_hi <= max_coord + 0.5 {
                candidates.push(p_hi.min(max_coord));
            }
            if p_lo >= min_coord - 0.5 {
                candidates.push(p_lo.max(min_coord));
            }
        }

        for cand in candidates {
            if !check_clear(cand) {
                continue;
            }
            let conflicts = self.tracks.iter().any(|(c, spans)| {
                (c - cand).abs() < step * 0.72
                    && spans.iter().any(|&(a, b)| hi > a && lo < b)
            });
            if !conflicts {
                self.record(cand, lo, hi);
                return cand;
            }
        }

        // 所有常规候选都占用时，找冲突最少且仍避障的位置（允许微幅越界兜底）
        for k in 0usize..=24 {
            let sign = if k % 2 == 0 { 1.0 } else { -1.0 };
            let cand = base + sign * ((k.div_ceil(2)) as f64) * step;
            if check_clear(cand) {
                self.record(cand, lo, hi);
                return cand;
            }
        }

        self.record(base, lo, hi);
        base
    }

    fn record(&mut self, coord: f64, lo: f64, hi: f64) {
        if let Some((_, spans)) = self.tracks.iter_mut().find(|(c, _)| (*c - coord).abs() < 1.0) {
            spans.push((lo, hi));
        } else {
            self.tracks.push((coord, vec![(lo, hi)]));
        }
    }
}

/// 简化正交折线中的冗余重复点与共线中间点。
pub(crate) fn simplify_polyline(pts: &[(f64, f64)]) -> Vec<(f64, f64)> {
    let mut clean: Vec<(f64, f64)> = Vec::with_capacity(pts.len());
    for &p in pts {
        if let Some(&prev) = clean.last()
            && (p.0 - prev.0).hypot(p.1 - prev.1) <= 0.5
        {
            continue;
        }
        clean.push(p);
    }
    let mut out: Vec<(f64, f64)> = Vec::with_capacity(clean.len());
    for i in 0..clean.len() {
        if let (Some(&prev), Some(&next)) = (out.last(), clean.get(i + 1)) {
            let cur = clean[i];
            let same_x = (prev.0 - cur.0).abs() < 0.5 && (cur.0 - next.0).abs() < 0.5;
            let same_y = (prev.1 - cur.1).abs() < 0.5 && (cur.1 - next.1).abs() < 0.5;
            if same_x || same_y {
                continue;
            }
        }
        out.push(clean[i]);
    }
    out
}

/// 将正交折线转换为带圆角 `Q` 转角的 SVG `d` 路径字符串。
pub(crate) fn build_rounded_ortho_path(pts: &[(f64, f64)], radius: f64) -> String {
    let simplified = simplify_polyline(pts);
    if simplified.is_empty() {
        return String::new();
    }
    if simplified.len() == 1 {
        return format!("M {:.1} {:.1}", simplified[0].0, simplified[0].1);
    }
    if simplified.len() == 2 {
        return format!(
            "M {:.1} {:.1} L {:.1} {:.1}",
            simplified[0].0, simplified[0].1, simplified[1].0, simplified[1].1
        );
    }

    let mut d = format!("M {:.1} {:.1}", simplified[0].0, simplified[0].1);
    for i in 1..simplified.len() - 1 {
        let p0 = simplified[i - 1];
        let p1 = simplified[i];
        let p2 = simplified[i + 1];

        let v1x = p1.0 - p0.0;
        let v1y = p1.1 - p0.1;
        let l1 = v1x.hypot(v1y);
        let v2x = p2.0 - p1.0;
        let v2y = p2.1 - p1.1;
        let l2 = v2x.hypot(v2y);

        let r = radius.min(l1 / 2.0).min(l2 / 2.0);
        if r < 0.8 || l1 < 1e-6 || l2 < 1e-6 {
            d.push_str(&format!(" L {:.1} {:.1}", p1.0, p1.1));
            continue;
        }
        let sx = p1.0 - (v1x / l1) * r;
        let sy = p1.1 - (v1y / l1) * r;
        let ex = p1.0 + (v2x / l2) * r;
        let ey = p1.1 + (v2y / l2) * r;
        d.push_str(&format!(
            " L {sx:.1} {sy:.1} Q {:.1} {:.1} {ex:.1} {ey:.1}",
            p1.0, p1.1
        ));
    }
    let last = simplified[simplified.len() - 1];
    d.push_str(&format!(" L {:.1} {:.1}", last.0, last.1));
    d
}

fn segment_clear_of_nodes(
    p1: (f64, f64),
    p2: (f64, f64),
    nodes: &[RouteNode],
    ignore_a: &str,
    ignore_b: &str,
    margin: f64,
) -> bool {
    nodes.iter().all(|n| {
        n.id == ignore_a || n.id == ignore_b || !n.rect.segment_intersects(p1, p2, margin)
    })
}

fn polyline_clear_of_nodes(
    pts: &[(f64, f64)],
    nodes: &[RouteNode],
    ignore_a: &str,
    ignore_b: &str,
    margin: f64,
) -> bool {
    pts.windows(2)
        .all(|w| segment_clear_of_nodes(w[0], w[1], nodes, ignore_a, ignore_b, margin))
}

/// 合并重叠 X 区间，用于在多层跳线中精准找出跨越全部中间层的净空垂直走廊。
fn merge_intervals(mut intervals: Vec<(f64, f64)>) -> Vec<(f64, f64)> {
    if intervals.is_empty() {
        return intervals;
    }
    intervals.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut merged = vec![intervals[0]];
    for (s, e) in intervals.into_iter().skip(1) {
        let last = merged.last_mut().unwrap();
        if s <= last.1 {
            last.1 = last.1.max(e);
        } else {
            merged.push((s, e));
        }
    }
    merged
}

fn truncate_label(s: &str, max_px: f64, font_size: f64) -> String {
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum EdgePattern {
    StraightH,
    RowSkipBelow,
    VBusDown,
    VBusUp,
    VChannelDown,
    VChannelUp,
    BackSide,
    ExplicitOrtho,
    StraightLine,
}

struct ClassifiedEdge {
    idx: usize,
    from_side: PortSide,
    to_side: PortSide,
    pattern: EdgePattern,
    /// 预选的跨层通道目标 X，用于端口排序减少出门交叉。
    hint_channel_x: Option<f64>,
    /// 同行跨卡时的最大障碍底边 Y。
    row_skip_bottom: f64,
}

/// 在中间层障碍盒集合上寻找不撞任何节点的最佳垂直通道 X。
fn find_best_vertical_channel(
    sx: f64,
    ex: f64,
    intermediates: &[Rect],
    graph_min_x: f64,
    graph_max_x: f64,
    margin: f64,
) -> (f64, f64, f64) {
    let blocked: Vec<(f64, f64)> = intermediates
        .iter()
        .map(|r| (r.x - margin, r.right() + margin))
        .collect();
    let merged = merge_intervals(blocked);

    // 收集所有净空区间：(lo, hi, outer_penalty)
    let mut open_gaps: Vec<(f64, f64, f64)> = Vec::new();
    let left_outer = graph_min_x - 32.0;
    let right_outer = graph_max_x + 32.0;
    open_gaps.push((left_outer - 160.0, left_outer, 42.0));
    open_gaps.push((right_outer, right_outer + 160.0, 42.0));

    for w in merged.windows(2) {
        let gap_lo = w[0].1;
        let gap_hi = w[1].0;
        if gap_hi - gap_lo >= 4.0 {
            open_gaps.push((gap_lo, gap_hi, 0.0));
        }
    }
    // 最左侧与最右侧外缘（若中间层未占满整行）
    if let Some(&(first_s, _)) = merged.first()
        && first_s > graph_min_x
    {
        open_gaps.push((graph_min_x - 16.0, first_s, 14.0));
    }
    if let Some(&(_, last_e)) = merged.last()
        && last_e < graph_max_x
    {
        open_gaps.push((last_e, graph_max_x + 16.0, 14.0));
    }

    let mut best_x = right_outer;
    let mut best_bounds = (right_outer, right_outer + 160.0);
    let mut best_score = f64::INFINITY;

    for (g_lo, g_hi, penalty) in open_gaps {
        let mid = (g_lo + g_hi) / 2.0;
        let cands = [
            sx.clamp(g_lo, g_hi),
            ex.clamp(g_lo, g_hi),
            ((sx + ex) / 2.0).clamp(g_lo, g_hi),
            mid,
        ];
        for cx in cands {
            // 外侧槽优先紧贴画布外缘而非远离画布
            let edge_pull = if penalty > 30.0 {
                if cx <= left_outer {
                    (left_outer - cx) * 2.0
                } else {
                    (cx - right_outer) * 2.0
                }
            } else {
                0.0
            };
            let score = (sx - cx).abs() + (ex - cx).abs() + penalty + edge_pull;
            if score < best_score {
                best_score = score;
                best_x = cx;
                best_bounds = (g_lo, g_hi);
            }
        }
    }

    (best_x, best_bounds.0, best_bounds.1)
}

/// 判断节点 `cand` 是否与 `anchor` 处于同一分组/行带（同层兄弟不应被误判为跨层中间障碍）。
fn same_band_or_row(cand: &RouteNode, anchor: &RouteNode) -> bool {
    if let (Some((ct, cb)), Some((at, ab))) = (cand.band, anchor.band)
        && (ct - at).abs() < 2.0
        && (cb - ab).abs() < 2.0
    {
        return true;
    }
    let ov = cand.rect.bottom().min(anchor.rect.bottom()) - cand.rect.y.max(anchor.rect.y);
    ov > cand.rect.h.min(anchor.rect.h) * 0.3
}

/// 收集严格位于 `upper` 与 `lower` 之间的中间层障碍节点（排除两端的同层兄弟）。
fn collect_intermediates<'a>(
    nodes: &'a [RouteNode],
    upper: &RouteNode,
    lower: &RouteNode,
) -> Vec<&'a RouteNode> {
    let top_y = upper.rect.bottom();
    let bot_y = lower.rect.y;
    nodes
        .iter()
        .filter(|n| {
            n.id != upper.id
                && n.id != lower.id
                && !same_band_or_row(n, upper)
                && !same_band_or_row(n, lower)
                && n.rect.bottom() > top_y + 6.0
                && n.rect.y < bot_y - 6.0
        })
        .collect()
}

/// 为整张图的边执行端口有序分配、避障正交排线与无遮挡标签求解。
pub(crate) fn route_edges(
    nodes: &[RouteNode],
    edges: &[RouteEdgeInput],
    config: &RouteConfig,
) -> RoutingResult {
    let node_map: HashMap<&str, &RouteNode> = nodes.iter().map(|n| (n.id.as_str(), n)).collect();

    let mut graph_min_x = f64::INFINITY;
    let mut graph_min_y = f64::INFINITY;
    let mut graph_max_x = f64::NEG_INFINITY;
    let mut graph_max_y = f64::NEG_INFINITY;
    for n in nodes {
        graph_min_x = graph_min_x.min(n.rect.x);
        graph_min_y = graph_min_y.min(n.rect.y);
        graph_max_x = graph_max_x.max(n.rect.right());
        graph_max_y = graph_max_y.max(n.rect.bottom());
    }
    if !graph_min_x.is_finite() {
        return RoutingResult {
            edges: Vec::new(),
            bounds: Rect {
                x: 0.0,
                y: 0.0,
                w: 0.0,
                h: 0.0,
            },
        };
    }

    // 阶段 A：边模式分类与端口侧选择
    let mut classified: Vec<ClassifiedEdge> = Vec::with_capacity(edges.len());
    for (idx, edge) in edges.iter().enumerate() {
        let (Some(na), Some(nb)) = (
            node_map.get(edge.from.as_str()),
            node_map.get(edge.to.as_str()),
        ) else {
            continue;
        };
        let a = na.rect;
        let b = nb.rect;
        let v_overlap = a.bottom().min(b.bottom()) - a.y.max(b.y);
        let same_row = v_overlap > a.h.min(b.h) * 0.25
            || (a.cy() - b.cy()).abs() < a.h.min(b.h) * 0.45;
        let going_down = !same_row && b.y >= a.bottom() - 8.0;
        let going_up = !same_row && a.y >= b.bottom() - 8.0;

        let is_straight_req = edge.route.as_deref() == Some("straight");
        let (from_side, to_side, pattern, hint_channel_x, row_skip_bottom) = if is_straight_req {
            let fs = edge.from_port.unwrap_or(if same_row {
                if b.cx() >= a.cx() {
                    PortSide::Right
                } else {
                    PortSide::Left
                }
            } else if b.cy() >= a.cy() {
                PortSide::Bottom
            } else {
                PortSide::Top
            });
            let ts = edge.to_port.unwrap_or(if same_row {
                if b.cx() >= a.cx() {
                    PortSide::Left
                } else {
                    PortSide::Right
                }
            } else if b.cy() >= a.cy() {
                PortSide::Top
            } else {
                PortSide::Bottom
            });
            (fs, ts, EdgePattern::StraightLine, None, 0.0)
        } else if edge.from_port.is_some() || edge.to_port.is_some() {
            let fs = edge.from_port.unwrap_or(if same_row {
                if b.cx() >= a.cx() {
                    PortSide::Right
                } else {
                    PortSide::Left
                }
            } else if going_up {
                PortSide::Top
            } else {
                PortSide::Bottom
            });
            let ts = edge.to_port.unwrap_or(if same_row {
                if b.cx() >= a.cx() {
                    PortSide::Left
                } else {
                    PortSide::Right
                }
            } else if going_up {
                PortSide::Bottom
            } else {
                PortSide::Top
            });
            (fs, ts, EdgePattern::ExplicitOrtho, None, 0.0)
        } else if same_row {
            let min_x = a.right().min(b.right());
            let max_x = a.x.max(b.x);
            let row_top = a.y.min(b.y);
            let row_bottom = a.bottom().max(b.bottom());
            let blockers: Vec<Rect> = nodes
                .iter()
                .filter(|n| n.id != edge.from && n.id != edge.to)
                .map(|n| n.rect)
                .filter(|r| {
                    r.right() > min_x + 4.0
                        && r.x < max_x - 4.0
                        && r.bottom() > row_top + 6.0
                        && r.y < row_bottom - 6.0
                })
                .collect();
            if blockers.is_empty() {
                let (fs, ts) = if b.cx() >= a.cx() {
                    (PortSide::Right, PortSide::Left)
                } else {
                    (PortSide::Left, PortSide::Right)
                };
                (fs, ts, EdgePattern::StraightH, None, 0.0)
            } else {
                let max_b = blockers
                    .iter()
                    .map(|r| r.bottom())
                    .fold(row_bottom, f64::max);
                (
                    PortSide::Bottom,
                    PortSide::Bottom,
                    EdgePattern::RowSkipBelow,
                    None,
                    max_b,
                )
            }
        } else if going_down {
            let intermediates: Vec<Rect> = collect_intermediates(nodes, na, nb)
                .into_iter()
                .map(|n| n.rect)
                .collect();
            if intermediates.is_empty() {
                (
                    PortSide::Bottom,
                    PortSide::Top,
                    EdgePattern::VBusDown,
                    None,
                    0.0,
                )
            } else {
                let (cx, _, _) = find_best_vertical_channel(
                    a.cx(),
                    b.cx(),
                    &intermediates,
                    graph_min_x,
                    graph_max_x,
                    14.0,
                );
                (
                    PortSide::Bottom,
                    PortSide::Top,
                    EdgePattern::VChannelDown,
                    Some(cx),
                    0.0,
                )
            }
        } else if going_up {
            let intermediates: Vec<Rect> = collect_intermediates(nodes, nb, na)
                .into_iter()
                .map(|n| n.rect)
                .collect();
            if intermediates.is_empty() {
                (
                    PortSide::Top,
                    PortSide::Bottom,
                    EdgePattern::VBusUp,
                    None,
                    0.0,
                )
            } else if config.back_edge_outer_gutter {
                let use_right = (a.cx() + b.cx()) / 2.0 >= (graph_min_x + graph_max_x) / 2.0;
                let side = if use_right {
                    PortSide::Right
                } else {
                    PortSide::Left
                };
                let ch_x = if use_right {
                    graph_max_x + 34.0
                } else {
                    graph_min_x - 34.0
                };
                (side, side, EdgePattern::BackSide, Some(ch_x), 0.0)
            } else {
                let (cx, _, _) = find_best_vertical_channel(
                    a.cx(),
                    b.cx(),
                    &intermediates,
                    graph_min_x,
                    graph_max_x,
                    14.0,
                );
                (
                    PortSide::Top,
                    PortSide::Bottom,
                    EdgePattern::VChannelUp,
                    Some(cx),
                    0.0,
                )
            }
        } else {
            let (fs, ts) = if b.cx() >= a.cx() {
                (PortSide::Right, PortSide::Left)
            } else {
                (PortSide::Left, PortSide::Right)
            };
            (fs, ts, EdgePattern::StraightH, None, 0.0)
        };

        classified.push(ClassifiedEdge {
            idx,
            from_side,
            to_side,
            pattern,
            hint_channel_x,
            row_skip_bottom,
        });
    }

    // 阶段 B：按对端几何顺序均分四侧端口，避免扇出/扇入交叉与箭头叠压
    struct PortSlot {
        ci: usize,
        is_source: bool,
        sort_primary: f64,
        sort_secondary: f64,
    }
    let mut side_slots: BTreeMap<(String, PortSide), Vec<PortSlot>> = BTreeMap::new();
    for (ci, ce) in classified.iter().enumerate() {
        let edge = &edges[ce.idx];
        let a = node_map[edge.from.as_str()].rect;
        let b = node_map[edge.to.as_str()].rect;

        let src_sort = match ce.from_side {
            PortSide::Top | PortSide::Bottom => (ce.hint_channel_x.unwrap_or(b.cx()), b.cy()),
            PortSide::Left | PortSide::Right => (b.cy(), b.cx()),
        };
        let dst_sort = match ce.to_side {
            PortSide::Top | PortSide::Bottom => (ce.hint_channel_x.unwrap_or(a.cx()), a.cy()),
            PortSide::Left | PortSide::Right => (a.cy(), a.cx()),
        };
        side_slots
            .entry((edge.from.clone(), ce.from_side))
            .or_default()
            .push(PortSlot {
                ci,
                is_source: true,
                sort_primary: src_sort.0,
                sort_secondary: src_sort.1,
            });
        side_slots
            .entry((edge.to.clone(), ce.to_side))
            .or_default()
            .push(PortSlot {
                ci,
                is_source: false,
                sort_primary: dst_sort.0,
                sort_secondary: dst_sort.1,
            });
    }

    let mut src_pts: Vec<(f64, f64)> = vec![(0.0, 0.0); classified.len()];
    let mut dst_pts: Vec<(f64, f64)> = vec![(0.0, 0.0); classified.len()];

    for ((node_id, side), mut items) in side_slots {
        let rect = node_map[node_id.as_str()].rect;
        items.sort_by(|p, q| {
            p.sort_primary
                .total_cmp(&q.sort_primary)
                .then_with(|| p.sort_secondary.total_cmp(&q.sort_secondary))
                .then_with(|| p.ci.cmp(&q.ci))
        });

        let n = items.len();
        let is_horiz_side = matches!(side, PortSide::Top | PortSide::Bottom);
        let side_len = if is_horiz_side { rect.w } else { rect.h };
        let center = if is_horiz_side { rect.cx() } else { rect.cy() };
        let margin = (side_len * 0.16).clamp(16.0, 36.0);
        let usable = (side_len - 2.0 * margin).max(0.0);
        let step = if n > 1 {
            (usable / (n - 1) as f64).min(28.0)
        } else {
            0.0
        };
        let total_span = step * (n.saturating_sub(1) as f64);
        let start = center - total_span / 2.0;

        for (slot_i, slot) in items.into_iter().enumerate() {
            let (ci, is_source) = (slot.ci, slot.is_source);
            let mut coord = if n == 1 {
                center
            } else {
                start + (slot_i as f64) * step
            };

            // 针对单条水平直连且高低差异大的相邻卡片（如 ER 长表连短表），取两卡纵向重叠中点避免多余折弯
            if n == 1 && !is_horiz_side && classified[ci].pattern == EdgePattern::StraightH {
                let edge = &edges[classified[ci].idx];
                let a = node_map[edge.from.as_str()].rect;
                let b = node_map[edge.to.as_str()].rect;
                let ov_top = a.y.max(b.y) + 28.0;
                let ov_bot = a.bottom().min(b.bottom()) - 14.0;
                if ov_bot > ov_top {
                    coord = (ov_top + ov_bot) / 2.0;
                }
            }

            let pt = match side {
                PortSide::Top => (coord, rect.y),
                PortSide::Bottom => (coord, rect.bottom()),
                PortSide::Left => (rect.x, coord),
                PortSide::Right => (rect.right(), coord),
            };
            if is_source {
                src_pts[ci] = pt;
            } else {
                dst_pts[ci] = pt;
            }
        }
    }

    // 阶段 C：为每条边分配无冲突走廊/通道并生成正交折线
    // 统计各端口挂载数，用于 1->N 扇出 / N->1 扇入的零交叉内外层嵌套轨道排序
    let mut side_degree: HashMap<(&str, PortSide), usize> = HashMap::new();
    for ce in &classified {
        let edge = &edges[ce.idx];
        *side_degree.entry((edge.from.as_str(), ce.from_side)).or_insert(0) += 1;
        *side_degree.entry((edge.to.as_str(), ce.to_side)).or_insert(0) += 1;
    }

    let mut route_order: Vec<usize> = (0..classified.len()).collect();
    route_order.sort_by(|&a, &b| {
        let pa = matches!(classified[a].pattern, EdgePattern::VBusDown | EdgePattern::VBusUp);
        let pb = matches!(classified[b].pattern, EdgePattern::VBusDown | EdgePattern::VBusUp);
        let span_a = (dst_pts[a].0 - src_pts[a].0).abs();
        let span_b = (dst_pts[b].0 - src_pts[b].0).abs();
        pb.cmp(&pa)
            .then_with(|| span_b.total_cmp(&span_a))
            .then_with(|| a.cmp(&b))
    });

    let mut h_tracks = TrackAllocator::default();
    let mut v_tracks = TrackAllocator::default();
    let mut raw_polylines: Vec<Vec<(f64, f64)>> = vec![Vec::new(); classified.len()];

    for ci in route_order {
        let ce = &classified[ci];
        let edge = &edges[ce.idx];
        let na = node_map[edge.from.as_str()];
        let nb = node_map[edge.to.as_str()];
        let a = na.rect;
        let b = nb.rect;
        let (sx, sy) = src_pts[ci];
        let (ex, ey) = dst_pts[ci];
        let src_deg = side_degree
            .get(&(edge.from.as_str(), ce.from_side))
            .copied()
            .unwrap_or(1);
        let dst_deg = side_degree
            .get(&(edge.to.as_str(), ce.to_side))
            .copied()
            .unwrap_or(1);

        let mut pts = match ce.pattern {
            EdgePattern::StraightLine => vec![(sx, sy), (ex, ey)],
            EdgePattern::StraightH => {
                if (sy - ey).abs() < 2.5
                    && segment_clear_of_nodes((sx, sy), (ex, ey), nodes, &edge.from, &edge.to, 6.0)
                {
                    let y = (sy + ey) / 2.0;
                    vec![(sx, y), (ex, y)]
                } else {
                    let lo_x = sx.min(ex) + 14.0;
                    let hi_x = sx.max(ex) - 14.0;
                    let pref = (sx + ex) / 2.0;
                    let mid_x = if lo_x <= hi_x {
                        v_tracks.allocate(pref, lo_x, hi_x, 12.0, sy, ey, 8.0, |cx| {
                            segment_clear_of_nodes((cx, sy), (cx, ey), nodes, &edge.from, &edge.to, 6.0)
                        })
                    } else {
                        pref
                    };
                    vec![(sx, sy), (mid_x, sy), (mid_x, ey), (ex, ey)]
                }
            }
            EdgePattern::RowSkipBelow => {
                let min_y = ce.row_skip_bottom.max(sy).max(ey) + 18.0;
                let max_y = min_y + 72.0;
                let cor_y = h_tracks.allocate(min_y, min_y, max_y, 14.0, sx, ex, 10.0, |cy| {
                    segment_clear_of_nodes((sx, cy), (ex, cy), nodes, &edge.from, &edge.to, 6.0)
                });
                vec![(sx, sy), (sx, cor_y), (ex, cor_y), (ex, ey)]
            }
            EdgePattern::VBusDown => {
                if (sx - ex).abs() < 2.0
                    && segment_clear_of_nodes((sx, sy), (ex, ey), nodes, &edge.from, &edge.to, 6.0)
                {
                    let x = (sx + ex) / 2.0;
                    vec![(x, sy), (x, ey)]
                } else {
                    let (gap_top, gap_bot) = inter_band_gap(na.band, nb.band, sy, ey);
                    let lo = (gap_top + 14.0).max(sy + 14.0);
                    let hi = (gap_bot - 14.0).min(ey - 14.0);
                    let (min_y, max_y, pref) = if lo <= hi {
                        // 扇出外层优先靠上转弯、扇入外层优先靠下转弯，确保嵌套总线零交叉
                        let p = if src_deg > dst_deg {
                            lo + (hi - lo) * 0.25
                        } else if dst_deg > src_deg {
                            lo + (hi - lo) * 0.75
                        } else {
                            (lo + hi) / 2.0
                        };
                        (lo, hi, p)
                    } else {
                        let mid = (sy + ey) / 2.0;
                        (sy + 8.0, (ey - 8.0).max(sy + 8.0), mid)
                    };
                    let mid_y = h_tracks.allocate(pref, min_y, max_y, 16.0, sx, ex, 10.0, |cy| {
                        segment_clear_of_nodes((sx, cy), (ex, cy), nodes, &edge.from, &edge.to, 6.0)
                    });
                    vec![(sx, sy), (sx, mid_y), (ex, mid_y), (ex, ey)]
                }
            }
            EdgePattern::VBusUp => {
                if (sx - ex).abs() < 2.0
                    && segment_clear_of_nodes((sx, sy), (ex, ey), nodes, &edge.from, &edge.to, 6.0)
                {
                    let x = (sx + ex) / 2.0;
                    vec![(x, sy), (x, ey)]
                } else {
                    let (gap_top, gap_bot) = inter_band_gap(nb.band, na.band, ey, sy);
                    let lo = (gap_top + 14.0).max(ey + 14.0);
                    let hi = (gap_bot - 14.0).min(sy - 14.0);
                    let (min_y, max_y, pref) = if lo <= hi {
                        let p = if src_deg > dst_deg {
                            lo + (hi - lo) * 0.75
                        } else if dst_deg > src_deg {
                            lo + (hi - lo) * 0.25
                        } else {
                            (lo + hi) / 2.0
                        };
                        (lo, hi, p)
                    } else {
                        let mid = (sy + ey) / 2.0;
                        (ey + 8.0, (sy - 8.0).max(ey + 8.0), mid)
                    };
                    let mid_y = h_tracks.allocate(pref, min_y, max_y, 16.0, sx, ex, 10.0, |cy| {
                        segment_clear_of_nodes((sx, cy), (ex, cy), nodes, &edge.from, &edge.to, 6.0)
                    });
                    vec![(sx, sy), (sx, mid_y), (ex, mid_y), (ex, ey)]
                }
            }
            EdgePattern::VChannelDown | EdgePattern::VChannelUp => {
                let going_down = ce.pattern == EdgePattern::VChannelDown;
                let (upper_node, lower_node, top_y, bot_y) = if going_down {
                    (na, nb, sy, ey)
                } else {
                    (nb, na, ey, sy)
                };
                let inter_nodes = collect_intermediates(nodes, upper_node, lower_node);
                let intermediates: Vec<Rect> = inter_nodes.iter().map(|n| n.rect).collect();
                let min_inter_top = inter_nodes
                    .iter()
                    .map(|n| n.band.map(|(t, _)| t).unwrap_or(n.rect.y))
                    .fold(bot_y, f64::min);
                let max_inter_bot = inter_nodes
                    .iter()
                    .map(|n| n.band.map(|(_, b)| b).unwrap_or(n.rect.bottom()))
                    .fold(top_y, f64::max);

                let (best_cx, g_lo, g_hi) = find_best_vertical_channel(
                    sx,
                    ex,
                    &intermediates,
                    graph_min_x,
                    graph_max_x,
                    14.0,
                );
                let ch_x = v_tracks.allocate(best_cx, g_lo, g_hi, 14.0, top_y, bot_y, 10.0, |cx| {
                    segment_clear_of_nodes(
                        (cx, top_y + 12.0),
                        (cx, bot_y - 12.0),
                        nodes,
                        &edge.from,
                        &edge.to,
                        8.0,
                    )
                });

                // 若通道 X 与两端点近似对齐且直通无阻，可直接拉直
                if (sx - ch_x).abs() < 2.0
                    && (ex - ch_x).abs() < 2.0
                    && segment_clear_of_nodes((ch_x, sy), (ch_x, ey), nodes, &edge.from, &edge.to, 8.0)
                {
                    vec![(ch_x, sy), (ch_x, ey)]
                } else {
                    let u_lo = upper_node
                        .band
                        .map(|(_, sb)| sb + 12.0)
                        .unwrap_or(top_y + 14.0)
                        .max(top_y + 12.0);
                    let u_hi = (min_inter_top - 12.0).max(u_lo);
                    let l_hi = lower_node
                        .band
                        .map(|(dt, _)| dt - 12.0)
                        .unwrap_or(bot_y - 14.0)
                        .min(bot_y - 12.0);
                    let l_lo = (max_inter_bot + 12.0).min(l_hi);

                    let (top_end_x, bot_end_x) = if going_down { (sx, ex) } else { (ex, sx) };
                    let uy = h_tracks.allocate(
                        (u_lo + u_hi) / 2.0,
                        u_lo,
                        u_hi,
                        14.0,
                        top_end_x,
                        ch_x,
                        8.0,
                        |cy| {
                            segment_clear_of_nodes(
                                (top_end_x, cy),
                                (ch_x, cy),
                                nodes,
                                &edge.from,
                                &edge.to,
                                6.0,
                            )
                        },
                    );
                    let ly = h_tracks.allocate(
                        (l_lo + l_hi) / 2.0,
                        l_lo,
                        l_hi,
                        14.0,
                        ch_x,
                        bot_end_x,
                        8.0,
                        |cy| {
                            segment_clear_of_nodes(
                                (ch_x, cy),
                                (bot_end_x, cy),
                                nodes,
                                &edge.from,
                                &edge.to,
                                6.0,
                            )
                        },
                    );

                    if going_down {
                        vec![(sx, sy), (sx, uy), (ch_x, uy), (ch_x, ly), (ex, ly), (ex, ey)]
                    } else {
                        vec![(sx, sy), (sx, ly), (ch_x, ly), (ch_x, uy), (ex, uy), (ex, ey)]
                    }
                }
            }
            EdgePattern::BackSide => {
                let use_right = ce.from_side == PortSide::Right;
                let (pref, lo, hi) = if use_right {
                    (graph_max_x + 34.0, graph_max_x + 28.0, graph_max_x + 220.0)
                } else {
                    (graph_min_x - 34.0, graph_min_x - 220.0, graph_min_x - 28.0)
                };
                let ch_x = v_tracks.allocate(pref, lo, hi, 16.0, sy, ey, 10.0, |cx| {
                    segment_clear_of_nodes((cx, sy), (cx, ey), nodes, &edge.from, &edge.to, 8.0)
                });
                vec![(sx, sy), (ch_x, sy), (ch_x, ey), (ex, ey)]
            }
            EdgePattern::ExplicitOrtho => {
                build_explicit_ortho(
                    (sx, sy),
                    (ex, ey),
                    ce.from_side,
                    ce.to_side,
                    &mut h_tracks,
                    &mut v_tracks,
                    nodes,
                    &edge.from,
                    &edge.to,
                )
            }
        };

        // 兜底安全网：若任意非直线模式仍意外擦碰非端点节点，改绕无阻外侧通道
        if ce.pattern != EdgePattern::StraightLine
            && !polyline_clear_of_nodes(&pts, nodes, &edge.from, &edge.to, 4.0)
        {
            pts = build_outer_escape(
                (sx, sy),
                (ex, ey),
                ce.from_side,
                ce.to_side,
                a,
                b,
                graph_min_x,
                graph_max_x,
                &mut v_tracks,
                nodes,
                &edge.from,
                &edge.to,
            );
        }

        raw_polylines[ci] = simplify_polyline(&pts);
    }

    // 阶段 D：无碰撞标签放置求解
    let labels = solve_edge_labels(&classified, edges, &raw_polylines, nodes, config);

    // 组装最终输出与外包边界
    let mut min_x = graph_min_x;
    let mut min_y = graph_min_y;
    let mut max_x = graph_max_x;
    let mut max_y = graph_max_y;

    let mut routed_edges = Vec::with_capacity(classified.len());
    for (ci, ce) in classified.iter().enumerate() {
        let edge = &edges[ce.idx];
        let pts = &raw_polylines[ci];
        for &(px, py) in pts {
            min_x = min_x.min(px);
            min_y = min_y.min(py);
            max_x = max_x.max(px);
            max_y = max_y.max(py);
        }
        let lbl = labels[ci].clone();
        if let Some(ref l) = lbl {
            min_x = min_x.min(l.x - l.w / 2.0);
            min_y = min_y.min(l.y - l.h / 2.0);
            max_x = max_x.max(l.x + l.w / 2.0);
            max_y = max_y.max(l.y + l.h / 2.0);
        }
        let svg_path = if ce.pattern == EdgePattern::StraightLine {
            build_rounded_ortho_path(pts, 0.0)
        } else {
            build_rounded_ortho_path(pts, config.corner_radius)
        };
        routed_edges.push(RoutedEdge {
            id: edge.id.clone(),
            points: pts.clone(),
            svg_path,
            label: lbl,
            is_strong: edge.is_strong,
        });
    }

    RoutingResult {
        edges: routed_edges,
        bounds: Rect {
            x: min_x,
            y: min_y,
            w: (max_x - min_x).max(0.0),
            h: (max_y - min_y).max(0.0),
        },
    }
}

fn inter_band_gap(
    upper_band: Option<(f64, f64)>,
    lower_band: Option<(f64, f64)>,
    top_y: f64,
    bot_y: f64,
) -> (f64, f64) {
    if let (Some((_, ub)), Some((lt, _))) = (upper_band, lower_band)
        && lt > ub + 4.0
    {
        return (ub, lt);
    }
    (top_y, bot_y)
}

#[allow(clippy::too_many_arguments)]
fn build_explicit_ortho(
    src: (f64, f64),
    dst: (f64, f64),
    from_side: PortSide,
    to_side: PortSide,
    h_tracks: &mut TrackAllocator,
    v_tracks: &mut TrackAllocator,
    nodes: &[RouteNode],
    from_id: &str,
    to_id: &str,
) -> Vec<(f64, f64)> {
    let stub = 20.0;
    let s1 = match from_side {
        PortSide::Top => (src.0, src.1 - stub),
        PortSide::Bottom => (src.0, src.1 + stub),
        PortSide::Left => (src.0 - stub, src.1),
        PortSide::Right => (src.0 + stub, src.1),
    };
    let d1 = match to_side {
        PortSide::Top => (dst.0, dst.1 - stub),
        PortSide::Bottom => (dst.0, dst.1 + stub),
        PortSide::Left => (dst.0 - stub, dst.1),
        PortSide::Right => (dst.0 + stub, dst.1),
    };

    let src_h = matches!(from_side, PortSide::Left | PortSide::Right);
    let dst_h = matches!(to_side, PortSide::Left | PortSide::Right);

    if src_h && dst_h {
        let mid_x = v_tracks.allocate(
            (s1.0 + d1.0) / 2.0,
            s1.0.min(d1.0),
            s1.0.max(d1.0),
            14.0,
            s1.1,
            d1.1,
            8.0,
            |cx| segment_clear_of_nodes((cx, s1.1), (cx, d1.1), nodes, from_id, to_id, 6.0),
        );
        vec![src, s1, (mid_x, s1.1), (mid_x, d1.1), d1, dst]
    } else if !src_h && !dst_h {
        let mid_y = h_tracks.allocate(
            (s1.1 + d1.1) / 2.0,
            s1.1.min(d1.1),
            s1.1.max(d1.1),
            14.0,
            s1.0,
            d1.0,
            8.0,
            |cy| segment_clear_of_nodes((s1.0, cy), (d1.0, cy), nodes, from_id, to_id, 6.0),
        );
        vec![src, s1, (s1.0, mid_y), (d1.0, mid_y), d1, dst]
    } else if src_h {
        vec![src, s1, (d1.0, s1.1), d1, dst]
    } else {
        vec![src, s1, (s1.0, d1.1), d1, dst]
    }
}

#[allow(clippy::too_many_arguments)]
fn build_outer_escape(
    src: (f64, f64),
    dst: (f64, f64),
    from_side: PortSide,
    to_side: PortSide,
    a: Rect,
    b: Rect,
    graph_min_x: f64,
    graph_max_x: f64,
    v_tracks: &mut TrackAllocator,
    nodes: &[RouteNode],
    from_id: &str,
    to_id: &str,
) -> Vec<(f64, f64)> {
    let use_right = (a.cx() + b.cx()) / 2.0 >= (graph_min_x + graph_max_x) / 2.0;
    let (pref, lo, hi) = if use_right {
        (graph_max_x + 36.0, graph_max_x + 28.0, graph_max_x + 240.0)
    } else {
        (graph_min_x - 36.0, graph_min_x - 240.0, graph_min_x - 28.0)
    };
    let ch_x = v_tracks.allocate(pref, lo, hi, 14.0, src.1, dst.1, 10.0, |cx| {
        segment_clear_of_nodes((cx, src.1), (cx, dst.1), nodes, from_id, to_id, 6.0)
    });

    let sy = match from_side {
        PortSide::Top => src.1 - 16.0,
        PortSide::Bottom => src.1 + 16.0,
        PortSide::Left | PortSide::Right => src.1,
    };
    let ey = match to_side {
        PortSide::Top => dst.1 - 16.0,
        PortSide::Bottom => dst.1 + 16.0,
        PortSide::Left | PortSide::Right => dst.1,
    };
    vec![src, (src.0, sy), (ch_x, sy), (ch_x, ey), (dst.0, ey), dst]
}

fn polyline_length(pts: &[(f64, f64)]) -> f64 {
    pts.windows(2)
        .map(|w| (w[1].0 - w[0].0).hypot(w[1].1 - w[0].1))
        .sum()
}

fn point_at_ratio(pts: &[(f64, f64)], ratio: f64) -> Option<(f64, f64)> {
    let total = polyline_length(pts);
    if total <= 0.5 || pts.len() < 2 {
        return None;
    }
    let target = total * ratio.clamp(0.08, 0.92);
    let mut acc = 0.0;
    for w in pts.windows(2) {
        let seg = (w[1].0 - w[0].0).hypot(w[1].1 - w[0].1);
        if acc + seg >= target && seg > 1e-6 {
            let local_t = (target - acc) / seg;
            return Some((
                w[0].0 + (w[1].0 - w[0].0) * local_t,
                w[0].1 + (w[1].1 - w[0].1) * local_t,
            ));
        }
        acc += seg;
    }
    None
}

fn solve_edge_labels(
    classified: &[ClassifiedEdge],
    edges: &[RouteEdgeInput],
    polylines: &[Vec<(f64, f64)>],
    nodes: &[RouteNode],
    config: &RouteConfig,
) -> Vec<Option<RoutedLabel>> {
    let mut results: Vec<Option<RoutedLabel>> = vec![None; classified.len()];
    let mut order: Vec<usize> = (0..classified.len())
        .filter(|&ci| {
            edges[classified[ci].idx]
                .label
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty())
        })
        .collect();

    // 路径越短、候选越受限的边优先选位，长路径随后自适应错开
    order.sort_by(|&a, &b| {
        polyline_length(&polylines[a])
            .total_cmp(&polyline_length(&polylines[b]))
            .then_with(|| a.cmp(&b))
    });

    let mut placed_rects: Vec<Rect> = Vec::with_capacity(order.len());

    for ci in order {
        let edge = &edges[classified[ci].idx];
        let raw_text = edge.label.as_deref().unwrap_or("").trim();
        if raw_text.is_empty() {
            continue;
        }
        let text = truncate_label(raw_text, config.max_label_width - 14.0, config.label_font_size);
        let w = (estimate_text_width(&text, config.label_font_size) + 14.0)
            .clamp(30.0, config.max_label_width);
        let h = config.label_height;
        let pts = &polylines[ci];
        if pts.len() < 2 {
            continue;
        }

        // 收集候选中心点：(cx, cy, base_cost)
        let mut candidates: Vec<(f64, f64, f64)> = Vec::new();
        if let Some(ratio) = edge.label_pos
            && let Some((px, py)) = point_at_ratio(pts, ratio)
        {
            candidates.push((px, py, -80.0));
            candidates.push((px, py - h * 0.85, -40.0));
            candidates.push((px, py + h * 0.85, -40.0));
        }

        let seg_count = pts.len() - 1;
        let t_samples = [0.5, 0.4, 0.6, 0.3, 0.7, 0.22, 0.78, 0.14, 0.86];
        for (si, win) in pts.windows(2).enumerate() {
            let (p0, p1) = (win[0], win[1]);
            let len = (p1.0 - p0.0).hypot(p1.1 - p0.1);
            if len < 14.0 {
                continue;
            }
            let is_horiz = (p1.1 - p0.1).abs() < 1.0;
            let is_interior = si > 0 && si + 1 < seg_count;
            let seg_bonus = (if is_horiz { -32.0 } else { -12.0 })
                + (if is_interior { -24.0 } else { 0.0 })
                - (len.min(260.0) * 0.14);

            for &t in &t_samples {
                // 避开首尾端头 14px，防止挡住节点边框或箭头
                let dist_start = t * len;
                let dist_end = (1.0 - t) * len;
                if (si == 0 && dist_start < 16.0) || (si + 1 == seg_count && dist_end < 20.0) {
                    continue;
                }
                let px = p0.0 + (p1.0 - p0.0) * t;
                let py = p0.1 + (p1.1 - p0.1) * t;
                let center_pen = (t - 0.5).abs() * 30.0;

                // 直接在线段上
                candidates.push((px, py, seg_bonus + center_pen));

                if is_horiz {
                    // 短横线或走廊拥挤时，允许紧贴线上/线下偏移避开相邻卡片
                    let lift_pen = if len < w + 16.0 { 4.0 } else { 22.0 };
                    candidates.push((px, py - h * 0.82, seg_bonus + center_pen + lift_pen));
                    candidates.push((px, py + h * 0.82, seg_bonus + center_pen + lift_pen + 2.0));
                } else {
                    // 竖直通道可左右微移，避开相邻平行线或卡片边缘
                    let shift = w * 0.52 + 8.0;
                    candidates.push((px + shift, py, seg_bonus + center_pen + 18.0));
                    candidates.push((px - shift, py, seg_bonus + center_pen + 18.0));
                }
            }
        }

        if candidates.is_empty() {
            let mid = ((pts[0].0 + pts[1].0) / 2.0, (pts[0].1 + pts[1].1) / 2.0);
            candidates.push((mid.0, mid.1, 0.0));
        }

        let mut best = (candidates[0].0, candidates[0].1);
        let mut best_cost = f64::INFINITY;

        for (cx, cy, base_cost) in candidates {
            let rect = Rect {
                x: cx - w / 2.0,
                y: cy - h / 2.0,
                w,
                h,
            };
            let padded = rect.inflated(4.0);
            let mut cost = base_cost;

            for n in nodes {
                let ov = padded.overlap_area(n.rect.inflated(2.0));
                if ov > 0.0 {
                    cost += 2400.0 + ov * 40.0;
                }
            }
            for &prev in &placed_rects {
                let ov = padded.overlap_area(prev.inflated(3.0));
                if ov > 0.0 {
                    cost += 1800.0 + ov * 35.0;
                }
            }
            for &obs in &config.extra_label_obstacles {
                let ov = padded.overlap_area(obs);
                if ov > 0.0 {
                    cost += 900.0 + ov * 20.0;
                }
            }
            // 避让其他无关边的线段，避免标签压在正交横线上
            for (other_ci, other_pts) in polylines.iter().enumerate() {
                if other_ci == ci {
                    continue;
                }
                if other_pts
                    .windows(2)
                    .any(|seg| rect.segment_intersects(seg[0], seg[1], 2.0))
                {
                    cost += 240.0;
                }
            }

            if cost < best_cost {
                best_cost = cost;
                best = (cx, cy);
            }
        }

        let final_rect = Rect {
            x: best.0 - w / 2.0,
            y: best.1 - h / 2.0,
            w,
            h,
        };
        placed_rects.push(final_rect);
        results[ci] = Some(RoutedLabel {
            x: best.0,
            y: best.1,
            w,
            h,
            text,
        });
    }

    results
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_no_geometry_collisions(
        nodes: &[RouteNode],
        edges: &[RouteEdgeInput],
        res: &RoutingResult,
    ) {
        let edge_map: HashMap<&str, &RouteEdgeInput> =
            edges.iter().map(|e| (e.id.as_str(), e)).collect();

        // 1. 断言所有非直线正交边的任意线段不穿过非端点节点包围盒
        for re in &res.edges {
            let input = edge_map[re.id.as_str()];
            assert!(re.points.len() >= 2, "边 {} 折线点数不足", re.id);
            for seg in re.points.windows(2) {
                for n in nodes {
                    if n.id == input.from || n.id == input.to {
                        continue;
                    }
                    assert!(
                        !n.rect.segment_intersects(seg[0], seg[1], 1.0),
                        "边 {} 线段 {:?}->{:?} 穿过中间节点 {} ({:?})",
                        re.id,
                        seg[0],
                        seg[1],
                        n.id,
                        n.rect
                    );
                }
            }
        }

        // 2. 断言所有标签既不遮挡任何节点，也不彼此重叠
        let mut label_rects: Vec<(&str, Rect)> = Vec::new();
        for re in &res.edges {
            if let Some(lbl) = &re.label {
                let r = Rect {
                    x: lbl.x - lbl.w / 2.0,
                    y: lbl.y - lbl.h / 2.0,
                    w: lbl.w,
                    h: lbl.h,
                };
                for n in nodes {
                    assert!(
                        r.overlap_area(n.rect) < 0.5,
                        "边 {} 标签 '{}' ({:?}) 遮挡节点 {} ({:?})",
                        re.id,
                        lbl.text,
                        r,
                        n.id,
                        n.rect
                    );
                }
                for (prev_id, prev_r) in &label_rects {
                    assert!(
                        r.overlap_area(*prev_r) < 0.5,
                        "边 {} 标签 ({:?}) 与边 {} 标签 ({:?}) 重叠",
                        re.id,
                        r,
                        prev_id,
                        prev_r
                    );
                }
                label_rects.push((re.id.as_str(), r));
            }
        }
    }

    #[test]
    fn 高密度五阶段跨层扇出扇入拓扑零穿卡且标签零遮挡() {
        let nodes = vec![
            RouteNode { id: "S1_A".into(), rect: Rect { x: 80.0, y: 100.0, w: 240.0, h: 90.0 }, band: Some((60.0, 220.0)) },
            RouteNode { id: "S1_B".into(), rect: Rect { x: 370.0, y: 100.0, w: 240.0, h: 90.0 }, band: Some((60.0, 220.0)) },
            RouteNode { id: "S1_C".into(), rect: Rect { x: 660.0, y: 100.0, w: 240.0, h: 110.0 }, band: Some((60.0, 220.0)) },
            RouteNode { id: "S2_A".into(), rect: Rect { x: 210.0, y: 340.0, w: 240.0, h: 90.0 }, band: Some((300.0, 490.0)) },
            RouteNode { id: "S2_B".into(), rect: Rect { x: 510.0, y: 330.0, w: 240.0, h: 120.0 }, band: Some((300.0, 490.0)) },
            RouteNode { id: "S3_A".into(), rect: Rect { x: 80.0, y: 620.0, w: 240.0, h: 95.0 }, band: Some((580.0, 770.0)) },
            RouteNode { id: "S3_B".into(), rect: Rect { x: 380.0, y: 615.0, w: 240.0, h: 115.0 }, band: Some((580.0, 770.0)) },
            RouteNode { id: "S3_C".into(), rect: Rect { x: 740.0, y: 620.0, w: 240.0, h: 95.0 }, band: Some((580.0, 770.0)) },
            RouteNode { id: "S4_A".into(), rect: Rect { x: 80.0, y: 900.0, w: 240.0, h: 95.0 }, band: Some((860.0, 1030.0)) },
            RouteNode { id: "S4_B".into(), rect: Rect { x: 380.0, y: 900.0, w: 240.0, h: 95.0 }, band: Some((860.0, 1030.0)) },
            RouteNode { id: "S4_C".into(), rect: Rect { x: 680.0, y: 900.0, w: 240.0, h: 95.0 }, band: Some((860.0, 1030.0)) },
            RouteNode { id: "S5_SINK".into(), rect: Rect { x: 380.0, y: 1160.0, w: 240.0, h: 115.0 }, band: Some((1120.0, 1310.0)) },
        ];
        let edges = vec![
            RouteEdgeInput { id: "e1".into(), from: "S1_A".into(), to: "S2_A".into(), label: None, from_port: None, to_port: None, route: None, label_pos: None, is_strong: false },
            RouteEdgeInput { id: "e2".into(), from: "S1_B".into(), to: "S2_B".into(), label: None, from_port: None, to_port: None, route: None, label_pos: None, is_strong: false },
            RouteEdgeInput { id: "e3".into(), from: "S1_C".into(), to: "S4_C".into(), label: Some("12:00前校验".into()), from_port: None, to_port: None, route: None, label_pos: None, is_strong: false },
            RouteEdgeInput { id: "e4".into(), from: "S2_A".into(), to: "S3_A".into(), label: Some("FLAG_A".into()), from_port: None, to_port: None, route: None, label_pos: None, is_strong: false },
            RouteEdgeInput { id: "e5".into(), from: "S2_A".into(), to: "S3_B".into(), label: Some("FLAG_B".into()), from_port: None, to_port: None, route: None, label_pos: None, is_strong: false },
            RouteEdgeInput { id: "e6".into(), from: "S2_A".into(), to: "S4_B".into(), label: Some("跨层校验".into()), from_port: None, to_port: None, route: None, label_pos: None, is_strong: false },
            RouteEdgeInput { id: "e7".into(), from: "S2_B".into(), to: "S3_B".into(), label: Some("14:00卡点".into()), from_port: None, to_port: None, route: None, label_pos: None, is_strong: true },
            RouteEdgeInput { id: "e8".into(), from: "S3_B".into(), to: "S3_C".into(), label: Some("MQ事件".into()), from_port: None, to_port: None, route: None, label_pos: None, is_strong: true },
            RouteEdgeInput { id: "e9".into(), from: "S3_A".into(), to: "S4_A".into(), label: None, from_port: None, to_port: None, route: None, label_pos: None, is_strong: false },
            RouteEdgeInput { id: "e10".into(), from: "S3_C".into(), to: "S5_SINK".into(), label: Some("RETENTION_FLAG".into()), from_port: None, to_port: None, route: None, label_pos: None, is_strong: true },
            RouteEdgeInput { id: "e11".into(), from: "S4_A".into(), to: "S5_SINK".into(), label: None, from_port: None, to_port: None, route: None, label_pos: None, is_strong: false },
            RouteEdgeInput { id: "e12".into(), from: "S4_B".into(), to: "S5_SINK".into(), label: None, from_port: None, to_port: None, route: None, label_pos: None, is_strong: false },
            RouteEdgeInput { id: "e13".into(), from: "S4_C".into(), to: "S5_SINK".into(), label: Some("汇总前序".into()), from_port: None, to_port: None, route: None, label_pos: None, is_strong: false },
        ];

        let res = route_edges(&nodes, &edges, &RouteConfig::default());
        assert_eq!(res.edges.len(), edges.len());
        assert_no_geometry_collisions(&nodes, &edges, &res);
    }

    #[test]
    fn 一对四扇出嵌套总线水平段零交叉() {
        let nodes = vec![
            RouteNode { id: "HUB".into(), rect: Rect { x: 460.0, y: 100.0, w: 260.0, h: 120.0 }, band: Some((100.0, 220.0)) },
            RouteNode { id: "C1".into(), rect: Rect { x: 40.0, y: 340.0, w: 240.0, h: 100.0 }, band: Some((340.0, 440.0)) },
            RouteNode { id: "C2".into(), rect: Rect { x: 340.0, y: 340.0, w: 240.0, h: 100.0 }, band: Some((340.0, 440.0)) },
            RouteNode { id: "C3".into(), rect: Rect { x: 640.0, y: 340.0, w: 240.0, h: 100.0 }, band: Some((340.0, 440.0)) },
            RouteNode { id: "C4".into(), rect: Rect { x: 940.0, y: 340.0, w: 240.0, h: 100.0 }, band: Some((340.0, 440.0)) },
        ];
        let edges: Vec<RouteEdgeInput> = ["C1", "C2", "C3", "C4"]
            .iter()
            .enumerate()
            .map(|(i, target)| RouteEdgeInput {
                id: format!("e{i}"),
                from: "HUB".into(),
                to: (*target).into(),
                label: Some(format!("1--N · rel_{i}")),
                from_port: None,
                to_port: None,
                route: None,
                label_pos: None,
                is_strong: false,
            })
            .collect();

        let res = route_edges(&nodes, &edges, &RouteConfig::default());
        assert_no_geometry_collisions(&nodes, &edges, &res);

        // 断言右侧两条扇出边（C3 内层、C4 外层）满足外层走廊 Y 更靠近源端，消除线段交叉
        let y_c3 = res.edges.iter().find(|e| e.id == "e2").unwrap().points[1].1;
        let y_c4 = res.edges.iter().find(|e| e.id == "e3").unwrap().points[1].1;
        assert!(y_c4 < y_c3, "外层扇出 C4 ({y_c4}) 应高于内层扇出 C3 ({y_c3}) 以避免交叉");
    }

    #[test]
    fn 高矮混排er表水平与跨层排线零穿卡零盖字() {
        let nodes = vec![
            RouteNode { id: "T_SHORT".into(), rect: Rect { x: 40.0, y: 80.0, w: 278.0, h: 150.0 }, band: Some((80.0, 560.0)) },
            RouteNode { id: "T_HUB".into(), rect: Rect { x: 520.0, y: 80.0, w: 278.0, h: 190.0 }, band: Some((80.0, 560.0)) },
            RouteNode { id: "T_TALL".into(), rect: Rect { x: 960.0, y: 80.0, w: 278.0, h: 480.0 }, band: Some((80.0, 560.0)) },
            RouteNode { id: "T_B1".into(), rect: Rect { x: 40.0, y: 690.0, w: 278.0, h: 260.0 }, band: Some((690.0, 950.0)) },
            RouteNode { id: "T_B2".into(), rect: Rect { x: 520.0, y: 690.0, w: 278.0, h: 180.0 }, band: Some((690.0, 950.0)) },
            RouteNode { id: "T_B3".into(), rect: Rect { x: 960.0, y: 690.0, w: 278.0, h: 210.0 }, band: Some((690.0, 950.0)) },
        ];
        let edges = vec![
            RouteEdgeInput { id: "r1".into(), from: "T_SHORT".into(), to: "T_HUB".into(), label: Some("1--N · related_customer".into()), from_port: None, to_port: None, route: None, label_pos: None, is_strong: false },
            RouteEdgeInput { id: "r2".into(), from: "T_B1".into(), to: "T_B2".into(), label: Some("N--1 · contract_number".into()), from_port: None, to_port: None, route: None, label_pos: None, is_strong: false },
            RouteEdgeInput { id: "r3".into(), from: "T_B2".into(), to: "T_HUB".into(), label: Some("N--1 · customer_id".into()), from_port: None, to_port: None, route: None, label_pos: None, is_strong: false },
            RouteEdgeInput { id: "r4".into(), from: "T_TALL".into(), to: "T_B3".into(), label: Some("N--1 · dealer_code".into()), from_port: None, to_port: None, route: None, label_pos: None, is_strong: false },
            RouteEdgeInput { id: "r5".into(), from: "T_B2".into(), to: "T_TALL".into(), label: Some("1--N · vehicle_id".into()), from_port: None, to_port: None, route: None, label_pos: None, is_strong: false },
        ];

        let res = route_edges(
            &nodes,
            &edges,
            &RouteConfig {
                back_edge_outer_gutter: false,
                label_font_size: 10.0,
                label_height: 18.0,
                max_label_width: 196.0,
                ..RouteConfig::default()
            },
        );
        assert_no_geometry_collisions(&nodes, &edges, &res);
    }
}
