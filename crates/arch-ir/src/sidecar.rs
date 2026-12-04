use crate::expr::DecisionValue;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// A user-saved multi-tab split workbench layout persisted inside `<workspace>/.arch/state.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedWorkbenchLayout {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub updated_at: String,
    pub tree: serde_json::Value,
    #[serde(default)]
    pub active_pane_id: Option<String>,
}

/// Persisted in `<workspace>/.arch/state.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceState {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub decisions: BTreeMap<String, DecisionValue>,
    #[serde(default)]
    pub active_preset: Option<String>,
    /// "ghost" | "clean"
    #[serde(default = "default_render_mode")]
    pub render_mode: String,
    #[serde(default)]
    pub active_view: Option<String>,
    #[serde(default)]
    pub active_layout_id: Option<String>,
    #[serde(default)]
    pub saved_layouts: Vec<SavedWorkbenchLayout>,
}

impl Default for WorkspaceState {
    fn default() -> Self {
        Self {
            schema_version: 1,
            decisions: BTreeMap::new(),
            active_preset: None,
            render_mode: default_render_mode(),
            active_view: None,
            active_layout_id: None,
            saved_layouts: Vec::new(),
        }
    }
}

fn default_schema_version() -> u32 {
    1
}

fn default_render_mode() -> String {
    "ghost".to_string()
}

/// Persisted in `<workspace>/.arch/comments.json`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommentsStore {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub comments: Vec<CommentEntry>,
}

impl Default for CommentsStore {
    fn default() -> Self {
        Self {
            schema_version: 1,
            comments: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommentEntry {
    pub id: String,
    /// "open" | "resolved"
    pub status: String,
    pub created_at: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub active_decisions: BTreeMap<String, DecisionValue>,
    pub target: CommentTarget,
    pub body: String,
    #[serde(default)]
    pub resolution: Option<CommentResolution>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CommentTarget {
    Node {
        diagram: String,
        id: String,
    },
    Edge {
        diagram: String,
        from: String,
        to: String,
        #[serde(default)]
        edge_index: usize,
    },
    Group {
        diagram: String,
        id: String,
    },
    TableRow {
        table: String,
        row_id: String,
    },
    DocBlock {
        doc: String,
        block_id: String,
    },
    Decision {
        id: String,
    },
    Canvas {
        diagram: String,
        #[serde(default)]
        group: Option<String>,
        x: f64,
        y: f64,
        #[serde(default)]
        nearby_nodes: Vec<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommentResolution {
    pub resolved_at: String,
    #[serde(default)]
    pub note: Option<String>,
}
