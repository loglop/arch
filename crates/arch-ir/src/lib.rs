pub mod code;
pub mod diagrams;
pub mod expr;
pub mod layout;
pub mod media;
pub mod sidecar;

pub use code::*;
pub use diagrams::*;
pub use expr::*;
pub use layout::*;
pub use media::*;
pub use sidecar::*;

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceSpan {
    pub file: String,
    pub line: usize,
    pub col: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostic {
    /// "error" | "warning"
    pub severity: String,
    pub file: String,
    pub line: usize,
    pub col: usize,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceFileInfo {
    pub rel_path: String,
    pub bytes: usize,
    pub lines: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BadgeDef {
    pub name: String,
    /// "red" | "amber" | "green" | "blue" | "purple" | "crimson" | "slate" | "cyan"
    pub color: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub weight: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionOption {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionDef {
    pub id: String,
    pub title: String,
    /// "enum" | "bool" | "multi"
    #[serde(default = "default_decision_type")]
    pub kind: String,
    /// "pending" | "confirmed" | "deferred"
    #[serde(default = "default_decision_status")]
    pub status: String,
    #[serde(default)]
    pub owner: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub default_value: Option<DecisionValue>,
    #[serde(default)]
    pub options: Vec<DecisionOption>,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

fn default_decision_type() -> String {
    "enum".to_string()
}

fn default_decision_status() -> String {
    "pending".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetDef {
    pub name: String,
    #[serde(default)]
    pub values: BTreeMap<String, DecisionValue>,
    #[serde(default)]
    pub span: Option<SourceSpan>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceMeta {
    pub title: String,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub badges: BTreeMap<String, BadgeDef>,
    /// 受控只读静态媒体挂载目录：`alias -> relative_path_from_workspace`
    #[serde(default)]
    pub assets: BTreeMap<String, String>,
    /// 默认 Git 代码托管主机（省略时默认为 `https://github.com`，企业 GHE 可设为 `https://ghe.example.com`）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub git_host: Option<String>,
    /// 代码仓库别名映射（`alias -> RepoDef`），供全工作区代码锚点解析为精确行号跳转链接
    #[serde(default)]
    pub repos: BTreeMap<String, RepoDef>,
}

fn default_theme() -> String {
    "light".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceIr {
    pub workspace_dir: String,
    pub hash: String,
    pub meta: WorkspaceMeta,
    #[serde(default)]
    pub decisions: Vec<DecisionDef>,
    #[serde(default)]
    pub presets: Vec<PresetDef>,
    #[serde(default)]
    pub graphs: Vec<GraphIr>,
    #[serde(default)]
    pub sequences: Vec<SequenceIr>,
    #[serde(default)]
    pub ers: Vec<ErIr>,
    #[serde(default)]
    pub timelines: Vec<TimelineIr>,
    #[serde(default)]
    pub tables: Vec<TableIr>,
    #[serde(default)]
    pub docs: Vec<DocIr>,
    #[serde(default)]
    pub boards: Vec<BoardIr>,
    #[serde(default)]
    pub uis: Vec<UiIr>,
    #[serde(default)]
    pub views: Vec<ViewIr>,
    #[serde(default)]
    pub diagnostics: Vec<Diagnostic>,
    #[serde(default)]
    pub files: Vec<SourceFileInfo>,
}

impl WorkspaceIr {
    pub fn default_decision_map(&self) -> BTreeMap<String, DecisionValue> {
        let mut map = BTreeMap::new();
        for d in &self.decisions {
            if let Some(val) = &d.default_value {
                map.insert(d.id.clone(), val.clone());
            } else if d.kind == "bool" {
                map.insert(d.id.clone(), DecisionValue::Bool(false));
            } else if let Some(first) = d.options.first() {
                map.insert(d.id.clone(), DecisionValue::String(first.id.clone()));
            }
        }
        map
    }

    pub fn has_errors(&self) -> bool {
        self.diagnostics.iter().any(|d| d.severity == "error")
    }
}

/// Generate the default starter workspace files (`[rel_path, content]`) shared by CLI `arch init`,
/// server API `/api/workspaces/init`, and browser WASM `scaffold_starter_files_json`.
pub fn starter_workspace_files(title: &str) -> Vec<(String, String)> {
    let safe_title = title.replace('"', "\\\"");
    let ws = format!(
        r#"workspace "{safe_title}" {{
  theme: light
  badge 新开发 {{ color: red, weight: 3 }}
  badge 微调   {{ color: amber, weight: 1 }}
  badge 复用   {{ color: green, weight: 0 }}
  badge 待确认 {{ color: slate }}
}}

decision mode "同步策略" {{
  status: pending
  owner: "产品 / 架构"
  default: incremental
  options {{
    incremental "增量同步 (低风险)" {{ note: "复用既有队列" }}
    full_rebuild "全量重建 (彻底)"   {{ note: "需新增批处理底座" }}
  }}
}}

preset "默认基线" {{
  mode = incremental
}}

graph overview "主流程架构图" {{
  group P0 "阶段 0：准备" {{
    N0 "前置校验" [待确认] {{ sub: "确认上下游边界" }}
  }}
  group P1 "阶段 1：执行" {{
    choice mode {{
      option incremental {{
        N1_INC "增量同步链路" [复用] {{ sub: "复用日常队列" }}
        N0 ==> N1_INC
      }}
      option full_rebuild {{
        N1_FULL "全量重建批处理" [新开发] {{ sub: "断点续跑 + 隔离开关" }}
        N0 ==> N1_FULL
      }}
    }}
  }}
  layout {{
    canvas {{ mode: col(gap: 40, align: center) }}
    P0 {{ mode: row(gap: 24) }}
    P1 {{ mode: row(gap: 24) }}
  }}
}}

table summary "方案对照表" {{
  columns: [方案, 成本, 适用场景]
  | 增量同步 | [复用]   | 无历史脏数据 | #R1 @when(mode == incremental) @ref(@overview#N1_INC)
  | 全量重建 | [新开发] | 存量口径变更 | #R2 @when(mode == full_rebuild) @ref(@overview#N1_FULL)
}}

view main "主控屏" {{
  pin_decisions: [mode]
  metrics {{
    "激活新开发" = count(overview.active_nodes where badge == 新开发)
    "待确认项"   = count(decisions where status == pending)
  }}
  layout: grid(cols: "3fr 2fr", gap: 16) {{
    panel graph(overview) {{ at: [1, 1] }}
    panel table(summary)  {{ at: [1, 2] }}
  }}
}}
"#
    );
    vec![("workspace.arch".to_string(), ws)]
}
