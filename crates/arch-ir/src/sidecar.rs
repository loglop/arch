use crate::diagrams::RefTarget;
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
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum CommentTarget {
    Node {
        diagram: String,
        id: String,
    },
    Edge {
        diagram: String,
        from: String,
        to: String,
        #[serde(default, alias = "edge_index")]
        edge_index: usize,
    },
    Group {
        diagram: String,
        id: String,
    },
    TableRow {
        table: String,
        #[serde(alias = "row_id")]
        row_id: String,
    },
    DocBlock {
        doc: String,
        #[serde(alias = "block_id")]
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
        #[serde(default, alias = "nearby_nodes")]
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

/// Persisted in `<workspace>/.arch/issues.json`.
/// Stores interactive kanban cards (bugs, tasks, tracking items) created/updated via UI or `arch issues`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IssuesStore {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub issues: Vec<IssueEntry>,
}

impl Default for IssuesStore {
    fn default() -> Self {
        Self {
            schema_version: 1,
            issues: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueEntry {
    pub id: String,
    pub board_id: String,
    pub title: String,
    pub column: String,
    #[serde(default = "default_priority")]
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
    pub author: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub resolution: Option<String>,
}

fn default_priority() -> String {
    "P2".to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn comment_target_serializes_camel_case_and_accepts_legacy_snake_case() {
        let table_target = CommentTarget::TableRow {
            table: "field_map".into(),
            row_id: "r1".into(),
        };
        let table_json = serde_json::to_value(&table_target).unwrap();
        assert_eq!(table_json["kind"], "table_row");
        assert_eq!(table_json["rowId"], "r1");
        assert!(table_json.get("row_id").is_none());

        let legacy_table: CommentTarget =
            serde_json::from_str(r#"{"kind":"table_row","table":"field_map","row_id":"r2"}"#)
                .unwrap();
        assert!(matches!(
            legacy_table,
            CommentTarget::TableRow { table, row_id } if table == "field_map" && row_id == "r2"
        ));

        let doc_target = CommentTarget::DocBlock {
            doc: "overview".into(),
            block_id: "b1".into(),
        };
        let doc_json = serde_json::to_value(&doc_target).unwrap();
        assert_eq!(doc_json["kind"], "doc_block");
        assert_eq!(doc_json["blockId"], "b1");

        let legacy_doc: CommentTarget =
            serde_json::from_str(r#"{"kind":"doc_block","doc":"overview","block_id":"b2"}"#)
                .unwrap();
        assert!(matches!(
            legacy_doc,
            CommentTarget::DocBlock { doc, block_id } if doc == "overview" && block_id == "b2"
        ));

        let edge_target = CommentTarget::Edge {
            diagram: "g1".into(),
            from: "a".into(),
            to: "b".into(),
            edge_index: 2,
        };
        let edge_json = serde_json::to_value(&edge_target).unwrap();
        assert_eq!(edge_json["edgeIndex"], 2);
        let legacy_edge: CommentTarget = serde_json::from_str(
            r#"{"kind":"edge","diagram":"g1","from":"a","to":"b","edge_index":3}"#,
        )
        .unwrap();
        assert!(matches!(
            legacy_edge,
            CommentTarget::Edge { edge_index: 3, .. }
        ));

        let canvas_target = CommentTarget::Canvas {
            diagram: "g1".into(),
            group: None,
            x: 10.0,
            y: 20.0,
            nearby_nodes: vec!["n1".into()],
        };
        let canvas_json = serde_json::to_value(&canvas_target).unwrap();
        assert_eq!(canvas_json["nearbyNodes"][0], "n1");
        let legacy_canvas: CommentTarget = serde_json::from_str(
            r#"{"kind":"canvas","diagram":"g1","x":1,"y":2,"nearby_nodes":["n2"]}"#,
        )
        .unwrap();
        assert!(matches!(
            legacy_canvas,
            CommentTarget::Canvas { nearby_nodes, .. } if nearby_nodes == vec!["n2".to_string()]
        ));
    }
}
