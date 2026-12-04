use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutSpec {
    #[serde(default)]
    pub canvas: Option<ContainerLayout>,
    #[serde(default)]
    pub containers: BTreeMap<String, ContainerLayout>,
    #[serde(default)]
    pub nodes: BTreeMap<String, NodeLayoutRule>,
    #[serde(default)]
    pub edges: Vec<EdgeLayoutRule>,
    #[serde(default)]
    pub orders: Vec<OrderRule>,
    #[serde(default)]
    pub ranks: Vec<RankRule>,
    #[serde(default)]
    pub aligns: Vec<AlignRule>,
    #[serde(default)]
    pub placements: Vec<PlaceRule>,
    /// Extra diagram-specific numeric/string hints (e.g. participant_gap, lane_height)
    #[serde(default)]
    pub options: BTreeMap<String, serde_json::Value>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContainerLayout {
    /// "auto" | "row" | "col" | "grid" | "lanes" | "manual"
    #[serde(default)]
    pub mode: Option<String>,
    /// "TB" | "LR" | "BT" | "RL" | "horizontal" | "vertical"
    #[serde(default)]
    pub dir: Option<String>,
    #[serde(default)]
    pub cols: Option<u32>,
    #[serde(default)]
    pub rows: Option<u32>,
    #[serde(default)]
    pub gap: Option<[f64; 2]>,
    /// "start" | "center" | "end" | "stretch"
    #[serde(default)]
    pub align: Option<String>,
    /// "full" | number px string
    #[serde(default)]
    pub width: Option<String>,
    #[serde(default)]
    pub max_width: Option<f64>,
    #[serde(default)]
    pub unit: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeLayoutRule {
    #[serde(default)]
    pub at: Option<[f64; 2]>,
    #[serde(default)]
    pub span: Option<[u32; 2]>,
    #[serde(default)]
    pub width: Option<f64>,
    #[serde(default)]
    pub min_height: Option<f64>,
    #[serde(default)]
    pub z_index: Option<i32>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdgeLayoutRule {
    pub from_node: String,
    pub to_node: String,
    #[serde(default)]
    pub from_port: Option<String>,
    #[serde(default)]
    pub to_port: Option<String>,
    /// "ortho" | "smooth" | "straight"
    #[serde(default)]
    pub route: Option<String>,
    #[serde(default)]
    pub detour_dir: Option<String>,
    #[serde(default)]
    pub detour_px: Option<f64>,
    #[serde(default)]
    pub label_pos: Option<f64>,
    #[serde(default)]
    pub via: Vec<[f64; 2]>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderRule {
    pub scope: Option<String>,
    pub items: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RankRule {
    /// "same" | "min" | "max"
    pub kind: String,
    pub items: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlignRule {
    /// "top" | "bottom" | "left" | "right" | "center-x" | "center-y"
    pub axis: String,
    pub items: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaceRule {
    pub node: String,
    /// "right-of" | "left-of" | "below" | "above"
    pub relation: String,
    pub anchor: String,
    #[serde(default)]
    pub gap: Option<f64>,
}
