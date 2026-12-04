use crate::expr::ConditionExpr;
use crate::layout::LayoutSpec;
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
    #[serde(default)]
    pub jira: Vec<String>,
    #[serde(default)]
    pub links: Vec<RefTarget>,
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
pub struct DocChartSpec {
    /// 图表语义类型："preset_compare" | "decision_breakdown"
    pub chart_kind: String,
    /// 数据源图谱 ID（如 `graph(checkout_flow)` 中的 `checkout_flow`）
    pub source_graph: String,
    /// 堆叠/统计维度使用的徽章顺序，为空时自动取已定义 weight 的徽章
    #[serde(default)]
    pub stack_by: Vec<String>,
    /// 可选基线预设名称，用于标注相对增量 (+Δ)
    #[serde(default)]
    pub baseline: Option<String>,
    /// 可选单位标签（如 "工量分"），默认 "分"
    #[serde(default)]
    pub unit: Option<String>,
    /// 可选图表高度（px）
    #[serde(default)]
    pub height: Option<u32>,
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
    /// "graph" | "sequence" | "er" | "timeline" | "table" | "doc"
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
