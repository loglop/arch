//! MCP 只读辅助工具实现：`arch_dsl`（按需查询内置 ArchDSL 语法手册）与 `arch_check`（无 UI 渲染的静态编译校验）。
//! 与 CLI 共享 `crate::dsl_help` 和 `arch_compiler`，保持单源一致。

use crate::dsl_help::{self, DslTopic, DSL_TOPICS};
use crate::fs_browser;
use crate::mcp::inline::{collect_diagram_catalog, MAX_INLINE_SOURCE_BYTES};
use crate::mcp::preview::resolve_workspace_dir;
use arch_ir::{Diagnostic, WorkspaceIr};
use serde::Deserialize;
use serde_json::{json, Value};
use std::fs;
use std::path::Path;

/// Markdown 诊断列表单次输出上限（完整数组仍在 `structuredContent.diagnostics` 中返回）。
const MAX_MARKDOWN_DIAGNOSTICS: usize = 50;

/// `arch_dsl` MCP 工具入参。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DslArgs {
    #[serde(default)]
    pub topic: Option<String>,
    #[serde(default)]
    pub list: Option<bool>,
}

/// `arch_check` MCP 工具入参。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckArgs {
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub file: Option<String>,
    #[serde(default)]
    pub workspace: Option<String>,
    #[serde(default)]
    pub strict: bool,
}

/// 格式化诊断列表供 Markdown 与错误消息复用。
pub(crate) fn format_diagnostic_lines(
    diagnostics: &[Diagnostic],
    only_errors: bool,
    limit: usize,
) -> Vec<String> {
    let filtered: Vec<&Diagnostic> = diagnostics
        .iter()
        .filter(|d| !only_errors || d.severity == "error")
        .collect();
    let mut lines: Vec<String> = filtered
        .iter()
        .take(limit)
        .map(|d| {
            format!(
                "- `[{}]` `{}:{}:{}`: {}",
                d.severity, d.file, d.line, d.col, d.message
            )
        })
        .collect();
    if filtered.len() > limit {
        lines.push(format!(
            "- ... and {} more diagnostic(s) omitted",
            filtered.len() - limit
        ));
    }
    lines
}

/// 统计工作区全部 8 类可渲染图谱总数。
pub(crate) fn total_diagram_count(ir: &WorkspaceIr) -> usize {
    ir.graphs.len()
        + ir.sequences.len()
        + ir.ers.len()
        + ir.timelines.len()
        + ir.tables.len()
        + ir.docs.len()
        + ir.boards.len()
        + ir.uis.len()
}

/// 构建 `arch_dsl` 响应；缺省返回精简主题目录，避免单次灌入全量手册撑爆上下文。
pub fn build_dsl_result(args: &DslArgs) -> Result<(String, Value), String> {
    let raw_topic = args
        .topic
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if args.list == Some(true) || raw_topic.is_none() {
        let summaries: Vec<Value> = DSL_TOPICS
            .iter()
            .map(|t| {
                json!({
                    "id": t.id,
                    "aliases": t.aliases,
                    "title": t.title,
                    "summary": t.summary,
                })
            })
            .collect();

        let mut md = String::from("### ArchDSL Syntax Reference Topics\n\n");
        md.push_str("Call `arch_dsl` with `topic` (id, alias, or `'all'`) to read exact syntax and examples:\n\n");
        for t in DSL_TOPICS {
            let aliases = if t.aliases.is_empty() {
                String::new()
            } else {
                format!(" (aliases: `{}`)", t.aliases.join("`, `"))
            };
            md.push_str(&format!(
                "- **`{}`**: {} — {}{}\n",
                t.id, t.title, t.summary, aliases
            ));
        }

        return Ok((
            md,
            json!({
                "mode": "list",
                "count": summaries.len(),
                "topics": summaries,
            }),
        ));
    }

    let query = raw_topic.unwrap_or_default();
    if query.eq_ignore_ascii_case("all") || query.eq_ignore_ascii_case("full") {
        let all: Vec<Value> = DSL_TOPICS.iter().map(DslTopic::to_json_value).collect();
        return Ok((
            dsl_help::render_full_reference(),
            json!({
                "mode": "all",
                "count": all.len(),
                "topics": all,
            }),
        ));
    }

    let Some(found) = dsl_help::find_topic(query) else {
        let valid_ids: Vec<&str> = DSL_TOPICS.iter().map(|t| t.id).collect();
        return Err(format!(
            "Unknown ArchDSL topic '{}'. Available topics: {} (or 'all').",
            query,
            valid_ids.join(", ")
        ));
    };

    Ok((
        found.body.to_string(),
        json!({
            "mode": "topic",
            "topic": found.to_json_value(),
        }),
    ))
}

/// 编译并静态校验 ArchDSL（支持内存 `source`、单文件 `file` 或多文件 `workspace`），不触发任何 UI 渲染。
pub fn build_check_result(
    data_dir: &Path,
    default_workspace: Option<&Path>,
    args: &CheckArgs,
) -> Result<(String, Value), String> {
    let raw_source = args
        .source
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let raw_file = args
        .file
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let raw_workspace = args
        .workspace
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let provided = usize::from(raw_source.is_some())
        + usize::from(raw_file.is_some())
        + usize::from(raw_workspace.is_some());
    if provided > 1 {
        return Err("Provide at most one of 'source', 'file', or 'workspace'.".to_string());
    }

    let (target_kind, target_label, ir): (&'static str, String, WorkspaceIr) =
        if let Some(src) = raw_source {
            if src.len() > MAX_INLINE_SOURCE_BYTES {
                return Err(format!(
                    "Inline ArchDSL source exceeds {} KiB limit; save it to a workspace and pass 'workspace' instead.",
                    MAX_INLINE_SOURCE_BYTES / 1024
                ));
            }
            let full_source = args.source.clone().unwrap_or_default();
            let ir = arch_compiler::compile_sources(
                "inline://arch",
                &[("inline.arch".to_string(), full_source)],
            );
            ("source", "inline.arch".to_string(), ir)
        } else if let Some(file_arg) = raw_file {
            let expanded = fs_browser::expand_tilde_path(file_arg);
            if !expanded.is_file() {
                return Err(format!("Arch file not found: '{file_arg}'"));
            }
            let canon = fs::canonicalize(&expanded).unwrap_or(expanded);
            let meta = fs::metadata(&canon)
                .map_err(|e| format!("Failed to stat '{}': {e}", canon.display()))?;
            if meta.len() as usize > MAX_INLINE_SOURCE_BYTES {
                return Err(format!(
                    "File '{}' exceeds {} KiB single-file limit; pass 'workspace' instead.",
                    canon.display(),
                    MAX_INLINE_SOURCE_BYTES / 1024
                ));
            }
            let content = fs::read_to_string(&canon)
                .map_err(|e| format!("Failed to read '{}': {e}", canon.display()))?;
            let fname = canon
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| "inline.arch".to_string());
            let parent_dir = canon
                .parent()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_else(|| "inline://arch".to_string());
            let ir = arch_compiler::compile_sources(&parent_dir, &[(fname, content)]);
            ("file", canon.to_string_lossy().to_string(), ir)
        } else {
            let ws_dir = resolve_workspace_dir(data_dir, default_workspace, raw_workspace)?
                .ok_or_else(|| {
                    "No ArchDSL workspace is registered yet. Pass 'source', 'file', or 'workspace' to arch_check."
                        .to_string()
                })?;
            let ir = arch_compiler::compile_workspace_dir(&ws_dir)
                .map_err(|e| format!("Failed to compile workspace '{}': {e}", ws_dir.display()))?;
            ("workspace", ws_dir.to_string_lossy().to_string(), ir)
        };

    let errors_count = ir
        .diagnostics
        .iter()
        .filter(|d| d.severity == "error")
        .count();
    let warnings_count = ir
        .diagnostics
        .iter()
        .filter(|d| d.severity == "warning")
        .count();
    let ok = errors_count == 0 && (!args.strict || warnings_count == 0);
    let diagram_total = total_diagram_count(&ir);
    let renderable = errors_count == 0 && diagram_total > 0;
    let catalog = collect_diagram_catalog(&ir);

    let status_label = if ok { "PASS" } else { "FAIL" };
    let mut md_lines = vec![
        format!("### Arch Check: {status_label}"),
        format!("- **Target**: `{target_label}` ({target_kind})"),
        format!(
            "- **Summary**: {} file(s), {} decision(s), {} diagram(s), {} view(s)",
            ir.files.len(),
            ir.decisions.len(),
            diagram_total,
            ir.views.len()
        ),
        format!(
            "- **Diagnostics**: {} error(s), {} warning(s){}",
            errors_count,
            warnings_count,
            if args.strict { " (strict mode)" } else { "" }
        ),
    ];
    if !catalog.is_empty() {
        md_lines.push(format!("- **Diagrams**: {}", catalog.join(", ")));
    } else if errors_count == 0 {
        md_lines.push(
            "- **Renderable**: no (no diagram blocks found; add at least one graph/sequence/er/timeline/table/doc/board/ui block before calling `arch_inline`)".to_string(),
        );
    }

    if !ir.diagnostics.is_empty() {
        md_lines.push(String::new());
        md_lines.extend(format_diagnostic_lines(
            &ir.diagnostics,
            false,
            MAX_MARKDOWN_DIAGNOSTICS,
        ));
    }
    if errors_count > 0 {
        md_lines.push(String::new());
        md_lines.push(
            "_Hint: call `arch_dsl` with a topic (e.g. `ui`, `graph`, `choice`, `sequence`, `er`) to verify exact syntax before re-checking._"
                .to_string(),
        );
    }

    let structured = json!({
        "ok": ok,
        "strict": args.strict,
        "renderable": renderable,
        "targetKind": target_kind,
        "target": target_label,
        "title": ir.meta.title,
        "hash": ir.hash,
        "files": ir.files.len(),
        "decisions": ir.decisions.len(),
        "diagrams": {
            "total": diagram_total,
            "graphs": ir.graphs.len(),
            "sequences": ir.sequences.len(),
            "ers": ir.ers.len(),
            "timelines": ir.timelines.len(),
            "tables": ir.tables.len(),
            "docs": ir.docs.len(),
            "boards": ir.boards.len(),
            "uis": ir.uis.len(),
            "views": ir.views.len(),
            "catalog": catalog,
        },
        "errorCount": errors_count,
        "warningCount": warnings_count,
        "diagnostics": ir.diagnostics,
    });

    Ok((md_lines.join("\n"), structured))
}
