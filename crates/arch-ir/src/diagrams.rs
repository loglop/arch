use crate::code::CodeAnchorIr;
use crate::expr::ConditionExpr;
use crate::layout::LayoutSpec;
use crate::media::MediaRefIr;
use crate::SourceSpan;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefTarget {
    pub diagram: String,
    #[serde(default)]
    pub element: Option<String>,
}

// ============================================================================
// 1. Graph (Flow / Architecture / Dependency)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphIr {
    pub id: String,
    pub title: String,
    #[serde(default = "default_dir_tb")]
    pub direction: String,
    #[serde(default)]
    pub groups: Vec<GroupIr>,
    #[serde(default)]
    pub choices: Vec<ChoiceGroupIr>,
    #[serde(default)]
    pub nodes: Vec<NodeIr>,
    #[serde(default)]
    pub edges: Vec<EdgeIr>,
    #[serde(default)]
    pub layout: LayoutSpec,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChoiceGroupIr {
    pub id: String,
    pub decision: String,
    #[serde(default)]
    pub group: Option<String>,
    #[serde(default)]
    pub options: Vec<String>,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeChoiceMeta {
    pub choice_id: String,
    pub decision: String,
    pub option: String,
}

fn default_dir_tb() -> String {
    "TB".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupIr {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub parent_group: Option<String>,
    #[serde(default)]
    pub when: Option<ConditionExpr>,
    #[serde(default)]
    pub badges: Vec<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeMetaItem {
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeIr {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub group: Option<String>,
    #[serde(default)]
    pub shape: Option<String>,
    #[serde(default)]
    pub sub: Option<String>,
    #[serde(default)]
    pub badges: Vec<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub risk: Option<String>,
    #[serde(default)]
    pub impact: Option<String>,
    #[serde(default)]
    pub code: Vec<String>,
    /// 编译阶段结合 `workspace.repos` 解析出的结构化代码锚点（含行号范围与外链）
    #[serde(default)]
    pub code_refs: Vec<CodeAnchorIr>,
    #[serde(default)]
    pub jira: Vec<String>,
    #[serde(default)]
    pub links: Vec<RefTarget>,
    /// 节点下钻子图引用（指向另一张独立 graph/sequence/er/timeline/table/doc/board/ui）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drilldown: Option<RefTarget>,
    #[serde(default)]
    pub media: Option<MediaRefIr>,
    #[serde(default)]
    pub audio: Option<MediaRefIr>,
    #[serde(default)]
    pub meta: Vec<NodeMetaItem>,
    #[serde(default)]
    pub when: Option<ConditionExpr>,
    #[serde(default)]
    pub choice: Option<NodeChoiceMeta>,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeIr {
    pub id: String,
    pub from: String,
    #[serde(default)]
    pub from_port: Option<String>,
    pub to: String,
    #[serde(default)]
    pub to_port: Option<String>,
    /// "solid" (->) | "strong" (==>) | "dashed" (-.->) | "both" (<->) | "hidden" (~~~)
    pub kind: String,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub when: Option<ConditionExpr>,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

// ============================================================================
// 2. Sequence Diagram
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SequenceIr {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub participants: Vec<ParticipantIr>,
    #[serde(default)]
    pub steps: Vec<SequenceStepIr>,
    #[serde(default)]
    pub layout: LayoutSpec,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParticipantIr {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub shape: Option<String>,
    #[serde(default)]
    pub badges: Vec<String>,
    #[serde(default)]
    pub code: Vec<String>,
    #[serde(default)]
    pub code_refs: Vec<CodeAnchorIr>,
    #[serde(default)]
    pub links: Vec<RefTarget>,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SequenceStepIr {
    Message {
        id: String,
        from: String,
        to: String,
        /// "sync" (->>) | "async" (-->>) | "plain" (->)
        arrow: String,
        label: String,
        #[serde(default)]
        note: Option<String>,
        #[serde(default)]
        code: Vec<String>,
        #[serde(default)]
        code_refs: Vec<CodeAnchorIr>,
        #[serde(default)]
        when: Option<ConditionExpr>,
    },
    Note {
        id: String,
        over: Vec<String>,
        text: String,
        #[serde(default)]
        when: Option<ConditionExpr>,
    },
}

// ============================================================================
// 3. ER Diagram
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErIr {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub entities: Vec<EntityIr>,
    #[serde(default)]
    pub relations: Vec<ErRelationIr>,
    #[serde(default)]
    pub layout: LayoutSpec,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityIr {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub badges: Vec<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub code: Vec<String>,
    #[serde(default)]
    pub code_refs: Vec<CodeAnchorIr>,
    #[serde(default)]
    pub fields: Vec<EntityFieldIr>,
    #[serde(default)]
    pub when: Option<ConditionExpr>,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityFieldIr {
    pub name: String,
    pub field_type: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub when: Option<ConditionExpr>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErRelationIr {
    pub id: String,
    pub from: String,
    pub to: String,
    /// "1--1" | "1--N" | "N--1" | "N--M"
    pub cardinality: String,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub when: Option<ConditionExpr>,
}

// ============================================================================
// 4. Timeline Diagram
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineIr {
    pub id: String,
    pub title: String,
    /// "time" (default, HH:MM 24h clock) | "stages" (discrete milestone/phase slots)
    #[serde(default = "default_axis_kind")]
    pub axis_kind: String,
    #[serde(default)]
    pub stages: Vec<String>,
    #[serde(default = "default_axis_start")]
    pub axis_start: String,
    #[serde(default = "default_axis_end")]
    pub axis_end: String,
    #[serde(default)]
    pub tick: Option<String>,
    #[serde(default)]
    pub lanes: Vec<TimelineLaneIr>,
    #[serde(default)]
    pub milestones: Vec<TimelineMilestoneIr>,
    #[serde(default)]
    pub edges: Vec<EdgeIr>,
    #[serde(default)]
    pub layout: LayoutSpec,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

fn default_axis_kind() -> String {
    "time".to_string()
}

fn default_axis_start() -> String {
    "00:00".to_string()
}

fn default_axis_end() -> String {
    "24:00".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineLaneIr {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub bars: Vec<TimelineBarIr>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineBarIr {
    pub id: String,
    pub title: String,
    pub start: String,
    pub end: String,
    #[serde(default)]
    pub badges: Vec<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub risk: Option<String>,
    #[serde(default)]
    pub tentative: bool,
    #[serde(default)]
    pub code: Vec<String>,
    #[serde(default)]
    pub code_refs: Vec<CodeAnchorIr>,
    #[serde(default)]
    pub links: Vec<RefTarget>,
    #[serde(default)]
    pub when: Option<ConditionExpr>,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineMilestoneIr {
    pub id: String,
    pub title: String,
    pub at: String,
    #[serde(default)]
    pub badges: Vec<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub when: Option<ConditionExpr>,
}

// ============================================================================
// 5. Table, Doc & View
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableIr {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub columns: Vec<String>,
    #[serde(default)]
    pub rows: Vec<TableRowIr>,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableRowIr {
    pub id: String,
    pub cells: Vec<String>,
    #[serde(default)]
    pub when: Option<ConditionExpr>,
    #[serde(default)]
    pub refs: Vec<RefTarget>,
    #[serde(default)]
    pub code: Vec<String>,
    #[serde(default)]
    pub code_refs: Vec<CodeAnchorIr>,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocIr {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub blocks: Vec<DocBlockIr>,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

impl DocIr {
    /// 递归查找指定 ID 的文档块（覆盖顶层块与 `row` 分栏容器内的子块）
    pub fn find_block(&self, block_id: &str) -> Option<&DocBlockIr> {
        fn find_in<'a>(blocks: &'a [DocBlockIr], target: &str) -> Option<&'a DocBlockIr> {
            for b in blocks {
                if b.id == target {
                    return Some(b);
                }
                if let Some(found) = find_in(&b.children, target) {
                    return Some(found);
                }
            }
            None
        }
        find_in(&self.blocks, block_id)
    }

    /// 按先序深度优先遍历所有文档块（含嵌套在 `row` 内的子块）
    pub fn visit_blocks<'a, F>(&'a self, f: &mut F)
    where
        F: FnMut(&'a DocBlockIr),
    {
        fn walk<'a, F: FnMut(&'a DocBlockIr)>(blocks: &'a [DocBlockIr], f: &mut F) {
            for b in blocks {
                f(b);
                walk(&b.children, f);
            }
        }
        walk(&self.blocks, f);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChartSourceRef {
    /// "graph" | "table" | "board"
    pub kind: String,
    pub id: String,
    #[serde(default)]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocChartSpec {
    /// 图表语义类型："preset_compare" | "decision_breakdown" | "status_summary" | "parity_overview"
    pub chart_kind: String,
    /// 数据源类型："graph" (默认) | "table" | "board"
    #[serde(default = "default_chart_source_kind")]
    pub source_kind: String,
    /// 数据源 ID（对应 graph/table/board 的 id）
    pub source_graph: String,
    /// 多源聚合配置（用于 `parity_overview`，可同时聚合多张 table 与 board）
    #[serde(default)]
    pub sources: Vec<ChartSourceRef>,
    /// 视作“已完成/已对齐”的徽章列表（`parity_overview` 专用，为空时走默认集合）
    #[serde(default)]
    pub done_badges: Vec<String>,
    /// 视作“部分完成/进行中”的徽章列表（`parity_overview` 专用，为空时走默认集合）
    #[serde(default)]
    pub partial_badges: Vec<String>,
    /// 堆叠/统计维度使用的徽章或列顺序，为空时自动推演
    #[serde(default)]
    pub stack_by: Vec<String>,
    /// 可选基线预设名称，用于标注相对增量 (+Δ)
    #[serde(default)]
    pub baseline: Option<String>,
    /// 可选单位标签（如 "工量分" / "项"），默认 "分"
    #[serde(default)]
    pub unit: Option<String>,
    /// 可选图表高度（px）
    #[serde(default)]
    pub height: Option<u32>,
}

fn default_chart_source_kind() -> String {
    "graph".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocBlockIr {
    pub id: String,
    /// "markdown" | "info" | "warn" | "tip" | "row" | "chart"
    pub kind: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub when: Option<ConditionExpr>,
    /// 仅 `kind == "row"` 使用：CSS grid 列宽模板（如 "1fr 1fr"、"3fr 2fr"）
    #[serde(default)]
    pub cols: Option<String>,
    /// 仅 `kind == "row"` 使用：列间距（px）
    #[serde(default)]
    pub gap: Option<u32>,
    /// 仅 `kind == "row"` 使用：子块列表
    #[serde(default)]
    pub children: Vec<DocBlockIr>,
    /// 仅 `kind == "chart"` 使用：声明式图表配置
    #[serde(default)]
    pub chart: Option<DocChartSpec>,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewIr {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub pin_decisions: Vec<String>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub metrics: Vec<MetricSpecIr>,
    #[serde(default)]
    pub grid_cols: Option<String>,
    #[serde(default)]
    pub grid_rows: Option<String>,
    #[serde(default)]
    pub gap: Option<f64>,
    #[serde(default)]
    pub panels: Vec<ViewPanelIr>,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MetricSpecIr {
    pub label: String,
    /// "active_nodes" | "decisions" | "active_rows"
    pub target: String,
    #[serde(default)]
    pub diagram_id: Option<String>,
    #[serde(default)]
    pub filter_field: Option<String>,
    #[serde(default)]
    pub filter_value: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewPanelIr {
    /// "graph" | "sequence" | "er" | "timeline" | "table" | "doc" | "board" | "ui"
    pub kind: String,
    pub target_id: String,
    #[serde(default)]
    pub tabs: Vec<ViewTabRef>,
    #[serde(default)]
    pub at: Option<[u32; 2]>,
    #[serde(default)]
    pub span: Option<[u32; 2]>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewTabRef {
    pub kind: String,
    pub target_id: String,
}

// ============================================================================
// 6. Interactive Kanban Board (`board`)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardColumnIr {
    pub id: String,
    pub title: String,
    /// "red" | "amber" | "green" | "blue" | "purple" | "crimson" | "slate" | "cyan"
    #[serde(default = "default_board_col_color")]
    pub color: String,
    /// Marks this column as a closed/completed terminal state (excluded from open counts)
    #[serde(default)]
    pub terminal: bool,
}

fn default_board_col_color() -> String {
    "slate".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardSeedItemIr {
    pub id: String,
    pub title: String,
    pub column: String,
    #[serde(default = "default_issue_priority")]
    pub priority: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub repro_steps: Option<String>,
    #[serde(default)]
    pub target: Option<RefTarget>,
    #[serde(default)]
    pub code: Vec<String>,
    #[serde(default)]
    pub code_refs: Vec<CodeAnchorIr>,
    #[serde(default)]
    pub when: Option<ConditionExpr>,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

fn default_issue_priority() -> String {
    "P2".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardIr {
    pub id: String,
    pub title: String,
    /// Semantic hint: "issue" | "bug" | "task"
    #[serde(default = "default_board_kind")]
    pub kind: String,
    /// Auto-ID prefix for newly created items, e.g. "BUG" or "TASK"
    #[serde(default = "default_board_prefix")]
    pub prefix: String,
    #[serde(default)]
    pub columns: Vec<BoardColumnIr>,
    #[serde(default)]
    pub priorities: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub items: Vec<BoardSeedItemIr>,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

fn default_board_kind() -> String {
    "issue".to_string()
}

fn default_board_prefix() -> String {
    "ISS".to_string()
}

// ============================================================================
// 7. Interactive UI Wireframe / Prototype (`ui`)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiIr {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub screens: Vec<UiScreenIr>,
    #[serde(default)]
    pub choices: Vec<UiChoiceGroupIr>,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

impl UiIr {
    /// 按 ID 查找屏幕定义
    pub fn find_screen(&self, id: &str) -> Option<&UiScreenIr> {
        self.screens.iter().find(|s| s.id == id)
    }

    /// 递归查找指定 ID 的 UI 组件节点（覆盖全部屏幕与任意层级的嵌套子组件）
    pub fn find_node(&self, id: &str) -> Option<&UiNodeIr> {
        fn find_in<'a>(nodes: &'a [UiNodeIr], target: &str) -> Option<&'a UiNodeIr> {
            for n in nodes {
                if n.id == target {
                    return Some(n);
                }
                if let Some(found) = find_in(&n.children, target) {
                    return Some(found);
                }
            }
            None
        }
        for screen in &self.screens {
            if let Some(found) = find_in(&screen.children, id) {
                return Some(found);
            }
        }
        None
    }

    /// 按先序深度优先遍历全部屏幕下的所有 UI 组件节点
    pub fn visit_nodes<'a, F>(&'a self, f: &mut F)
    where
        F: FnMut(&'a UiNodeIr),
    {
        for screen in &self.screens {
            screen.visit_nodes(f);
        }
    }

    /// 按先序深度优先可变遍历全部屏幕下的所有 UI 组件节点（供编译期解析 `code_refs` 等使用）
    pub fn visit_nodes_mut<F>(&mut self, f: &mut F)
    where
        F: FnMut(&mut UiNodeIr),
    {
        for screen in &mut self.screens {
            screen.visit_nodes_mut(f);
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiChoiceGroupIr {
    pub id: String,
    pub decision: String,
    #[serde(default)]
    pub screen: Option<String>,
    #[serde(default)]
    pub options: Vec<String>,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiScreenIr {
    pub id: String,
    pub title: String,
    /// "desktop" | "tablet" | "mobile" | "modal" | "drawer"
    #[serde(default = "default_ui_device")]
    pub device: String,
    #[serde(default)]
    pub badges: Vec<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub links: Vec<RefTarget>,
    #[serde(default)]
    pub code: Vec<String>,
    #[serde(default)]
    pub code_refs: Vec<CodeAnchorIr>,
    #[serde(default)]
    pub when: Option<ConditionExpr>,
    #[serde(default)]
    pub choice: Option<NodeChoiceMeta>,
    #[serde(default)]
    pub children: Vec<UiNodeIr>,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

impl UiScreenIr {
    /// 按先序深度优先遍历当前屏幕内的所有 UI 组件节点
    pub fn visit_nodes<'a, F>(&'a self, f: &mut F)
    where
        F: FnMut(&'a UiNodeIr),
    {
        fn walk<'a, F: FnMut(&'a UiNodeIr)>(nodes: &'a [UiNodeIr], f: &mut F) {
            for n in nodes {
                f(n);
                walk(&n.children, f);
            }
        }
        walk(&self.children, f);
    }

    /// 按先序深度优先可变遍历当前屏幕内的所有 UI 组件节点
    pub fn visit_nodes_mut<F>(&mut self, f: &mut F)
    where
        F: FnMut(&mut UiNodeIr),
    {
        fn walk<F: FnMut(&mut UiNodeIr)>(nodes: &mut [UiNodeIr], f: &mut F) {
            for n in nodes {
                f(n);
                walk(&mut n.children, f);
            }
        }
        walk(&mut self.children, f);
    }
}

fn default_ui_device() -> String {
    "desktop".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiTableDataIr {
    #[serde(default)]
    pub columns: Vec<String>,
    #[serde(default)]
    pub rows: Vec<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiNodeIr {
    pub id: String,
    #[serde(default)]
    pub explicit_id: bool,
    pub kind: String,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub value: Option<String>,
    #[serde(default)]
    pub sub: Option<String>,
    #[serde(default)]
    pub variant: Option<String>,
    #[serde(default)]
    pub size: Option<String>,
    #[serde(default)]
    pub cols: Option<String>,
    #[serde(default)]
    pub gap: Option<u32>,
    #[serde(default)]
    pub span_cols: Option<u32>,
    #[serde(default)]
    pub align: Option<String>,
    #[serde(default)]
    pub placeholder: Option<String>,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub checked: bool,
    #[serde(default)]
    pub disabled: bool,
    #[serde(default)]
    pub active: Option<String>,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub items: Vec<String>,
    #[serde(default)]
    pub table: Option<UiTableDataIr>,
    #[serde(default)]
    pub media: Option<MediaRefIr>,
    #[serde(default)]
    pub go: Option<RefTarget>,
    #[serde(default)]
    pub badges: Vec<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub links: Vec<RefTarget>,
    #[serde(default)]
    pub code: Vec<String>,
    #[serde(default)]
    pub code_refs: Vec<CodeAnchorIr>,
    #[serde(default)]
    pub when: Option<ConditionExpr>,
    #[serde(default)]
    pub choice: Option<NodeChoiceMeta>,
    #[serde(default)]
    pub children: Vec<UiNodeIr>,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

#[cfg(test)]
mod ui_ir_tests {
    use super::*;

    #[test]
    fn ui_ir_helpers_and_camel_case_json_contract() {
        let mut ui = UiIr {
            id: "checkout_ui".into(),
            title: "Checkout Prototype".into(),
            screens: vec![UiScreenIr {
                id: "cart".into(),
                title: "Cart".into(),
                device: default_ui_device(),
                badges: vec!["新开发".into()],
                note: Some("Primary cart view".into()),
                links: Vec::new(),
                code: vec!["web:Cart.tsx:1-40".into()],
                code_refs: Vec::new(),
                when: None,
                choice: None,
                children: vec![UiNodeIr {
                    id: "main_card".into(),
                    explicit_id: true,
                    kind: "card".into(),
                    label: Some("Summary".into()),
                    value: None,
                    sub: None,
                    variant: None,
                    size: None,
                    cols: Some("2fr 1fr".into()),
                    gap: Some(12),
                    span_cols: Some(2),
                    align: Some("center".into()),
                    placeholder: None,
                    required: false,
                    checked: false,
                    disabled: false,
                    active: None,
                    icon: None,
                    items: Vec::new(),
                    table: Some(UiTableDataIr {
                        columns: vec!["Item".into(), "Price".into()],
                        rows: vec![vec!["Pro Plan".into(), "$29".into()]],
                    }),
                    media: None,
                    go: Some(RefTarget {
                        diagram: "checkout_ui".into(),
                        element: Some("confirm".into()),
                    }),
                    badges: Vec::new(),
                    note: None,
                    links: Vec::new(),
                    code: Vec::new(),
                    code_refs: Vec::new(),
                    when: None,
                    choice: None,
                    children: vec![UiNodeIr {
                        id: "n_button_1".into(),
                        explicit_id: false,
                        kind: "button".into(),
                        label: Some("Pay".into()),
                        value: None,
                        sub: None,
                        variant: Some("primary".into()),
                        size: None,
                        cols: None,
                        gap: None,
                        span_cols: None,
                        align: None,
                        placeholder: None,
                        required: false,
                        checked: false,
                        disabled: false,
                        active: None,
                        icon: None,
                        items: Vec::new(),
                        table: None,
                        media: None,
                        go: None,
                        badges: Vec::new(),
                        note: None,
                        links: Vec::new(),
                        code: Vec::new(),
                        code_refs: Vec::new(),
                        when: None,
                        choice: None,
                        children: Vec::new(),
                        span: None,
                    }],
                    span: None,
                }],
                span: None,
            }],
            choices: vec![UiChoiceGroupIr {
                id: "choice_0_pay".into(),
                decision: "pay".into(),
                screen: Some("cart".into()),
                options: vec!["A".into(), "B".into()],
                span: None,
            }],
            span: None,
        };

        assert!(ui.find_screen("cart").is_some());
        assert!(ui.find_screen("missing").is_none());
        assert_eq!(ui.find_node("main_card").unwrap().kind, "card");
        assert_eq!(ui.find_node("n_button_1").unwrap().kind, "button");
        assert!(ui.find_node("missing").is_none());

        let mut visited = Vec::new();
        ui.visit_nodes(&mut |n| visited.push(n.id.clone()));
        assert_eq!(visited, vec!["main_card", "n_button_1"]);

        ui.visit_nodes_mut(&mut |n| {
            if n.id == "n_button_1" {
                n.disabled = true;
            }
        });
        assert!(ui.find_node("n_button_1").unwrap().disabled);

        let val = serde_json::to_value(&ui).unwrap();
        let card_json = &val["screens"][0]["children"][0];
        assert_eq!(card_json["explicitId"], true);
        assert_eq!(card_json["spanCols"], 2);
        assert!(card_json.get("explicit_id").is_none());
        assert!(card_json.get("span_cols").is_none());
        assert!(card_json.get("codeRefs").is_some());
        assert_eq!(card_json["table"]["columns"][0], "Item");
        assert_eq!(card_json["table"]["rows"][0][1], "$29");

        // Round-trip deserialize with omitted default fields
        let minimal_screen: UiScreenIr =
            serde_json::from_str(r#"{"id":"s1","title":"S1"}"#).unwrap();
        assert_eq!(minimal_screen.device, "desktop");
    }
}
