pub mod lexer;
pub mod parser;
pub mod parser_diagrams;
pub mod parser_helpers;
pub mod validate;

#[cfg(feature = "fs")]
use anyhow::{Context, Result};
use arch_ir::{Diagnostic, SourceFileInfo, WorkspaceIr};
#[cfg(feature = "fs")]
use std::fs;
use std::path::Path;
#[cfg(feature = "fs")]
use walkdir::WalkDir;

pub fn compile_sources(workspace_dir: &str, sources: &[(String, String)]) -> WorkspaceIr {
    let mut ir = WorkspaceIr {
        workspace_dir: workspace_dir.to_string(),
        ..Default::default()
    };

    let mut hasher = blake3::Hasher::new();
    for (rel_path, content) in sources {
        hasher.update(rel_path.as_bytes());
        hasher.update(b"\0");
        hasher.update(content.as_bytes());
        hasher.update(b"\0");

        ir.files.push(SourceFileInfo {
            rel_path: rel_path.clone(),
            bytes: content.len(),
            lines: content.lines().count(),
        });

        match lexer::tokenize(content) {
            Ok(tokens) => {
                let mut parser = parser_helpers::Parser::new(rel_path.clone(), content, tokens);
                parser.parse_file(&mut ir);
                ir.diagnostics.extend(parser.diagnostics);
            }
            Err((line, col, msg)) => {
                ir.diagnostics.push(Diagnostic {
                    severity: "error".into(),
                    file: rel_path.clone(),
                    line,
                    col,
                    message: msg,
                });
            }
        }
    }

    if ir.meta.title.is_empty() {
        ir.meta.title = Path::new(workspace_dir)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("Arch Workspace")
            .to_string();
    }

    ir.hash = hasher.finalize().to_hex()[..16].to_string();
    validate::validate_workspace(&mut ir);
    ir
}

#[cfg(feature = "fs")]
pub fn compile_workspace_dir(dir: &Path) -> Result<WorkspaceIr> {
    let mut entries: Vec<(String, String)> = Vec::new();
    for entry in WalkDir::new(dir)
        .max_depth(3)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            !name.starts_with('.') && name != "node_modules" && name != "target"
        })
        .flatten()
    {
        if entry.file_type().is_file()
            && entry.path().extension().and_then(|s| s.to_str()) == Some("arch")
        {
            let rel = entry
                .path()
                .strip_prefix(dir)
                .unwrap_or(entry.path())
                .to_string_lossy()
                .replace('\\', "/");
            let content = fs::read_to_string(entry.path())
                .with_context(|| format!("Failed reading {}", entry.path().display()))?;
            entries.push((rel, content));
        }
    }
    entries.sort_by(|a, b| {
        // Put workspace.arch first for consistent metadata ordering
        let a_ws = a.0 == "workspace.arch";
        let b_ws = b.0 == "workspace.arch";
        b_ws.cmp(&a_ws).then_with(|| a.0.cmp(&b.0))
    });

    Ok(compile_sources(&dir.to_string_lossy(), &entries))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merges_unquoted_multi_token_table_column_and_detects_column_mismatch() {
        let src = r#"
workspace "表格列校验" {}
table t_ok "正常表" {
  columns: [所属层级, 业务名称与 Job 入口, 备注]
  | L1 | 订单同步 | OK | #R1
}
table t_bad "错位表" {
  columns: [列A, 列B, 列C]
  | 只有两列 | 值2 | #R2
}
"#;
        let ir = compile_sources("/tmp/table-col-test", &[("main.arch".into(), src.into())]);
        assert_eq!(
            ir.tables[0].columns,
            vec!["所属层级", "业务名称与 Job 入口", "备注"]
        );
        assert!(
            ir.diagnostics
                .iter()
                .any(|d| d.severity == "error" && d.message.contains("t_bad") && d.message.contains("expected 3 column(s)")),
            "expected column mismatch diagnostic, got: {:?}",
            ir.diagnostics
        );
    }

    #[test]
    fn parses_ordered_node_meta_block() {
        let src = r#"
workspace "Meta 测试" {
  badge 复用 { color: green }
}
graph g "流程图" {
  N1 "步骤一" [复用] {
    meta {
      范围: "全量数据"
      关系: "A -> B"
      标签: "T1 ~ T10"
    }
  }
}
"#;
        let ir = compile_sources("/tmp/meta-test", &[("main.arch".into(), src.into())]);
        assert!(!ir.has_errors(), "diagnostics: {:?}", ir.diagnostics);
        let node = &ir.graphs[0].nodes[0];
        let pairs: Vec<(&str, &str)> = node
            .meta
            .iter()
            .map(|m| (m.key.as_str(), m.value.as_str()))
            .collect();
        assert_eq!(
            pairs,
            vec![("范围", "全量数据"), ("关系", "A -> B"), ("标签", "T1 ~ T10")]
        );
    }

    #[test]
    fn compiles_full_arch_dsl_with_layout_when_table_doc_view() {
        let src = r#"
workspace "测试方案" {
  badge 新开发 { color: red, weight: 3 }
  badge 微调   { color: amber, weight: 1 }
  badge 复用   { color: green, weight: 0 }
}

decision payment_mode "支付清算模式" {
  status: pending
  default: A
  options {
    A "统一收单网关"
    B "多主体分账清算"
  }
}

preset "轻量基线" {
  payment_mode = A
}

graph checkout_flow "核心履约路径" {
  group P0 "阶段 0" {
    S0 "请求接入" [新开发] {
      sub: "鉴权与限流"
    }
  }
  group P1 "阶段 1" {
    S1 "订单落库" [微调] {
      link: [@batch_dag#J4]
    }
    choice payment_mode {
      option A {
        S2_A "统一收单网关" [微调]
        S1 -.-> S2_A : "方案 A"
      }
      option B {
        S2 "多主体分账清算" [新开发]
        S1 -.-> S2 : "方案 B"
      }
    }
  }
  S0.bottom ==> S1.top : "硬依赖"

  layout {
    canvas { mode: col(gap: 40, align: center) }
    P0     { mode: row(gap: 24) }
    order(P1): [S1, S2_A, S2]
    edge(S0 ==> S1) { from: bottom, to: top, route: ortho, label_pos: 0.5 }
  }
}

graph batch_dag "批处理依赖" {
  J4 "渠道对账同步" [复用]
}

timeline daily_schedule "每日跑批时间轴" {
  axis: time("00:00" .. "24:00", tick: 2h)
  lane L1 "主链" {
    bar T4 "对账同步 #4" ["05:00" .. "12:50"] [复用] { link: @batch_dag#J4 }
  }
  milestone M1 "08:30 线" at "08:30"
}

er schema "核心表" {
  entity orders "orders" {
    order_id : varchar(64) [PK]
  }
  entity order_ext "order_ext" {
    order_id : varchar(64) [PK, FK]
    when (payment_mode == B) {
      split_flag : tinyint(1) [NEW]
    }
  }
  orders 1--1 order_ext : "1:1 扩展"
}

sequence seq1 "下单时序" {
  participant SCH "Scheduler"
  participant ORD "OrderService"
  SCH ->> ORD : "触发同步"
  note over ORD : "异步落审计事件"
}

table t1 "对照表" {
  columns: [模块, 成本]
  | 分账方案 B | [新开发] | #R1 @when(payment_mode == B) @ref(@checkout_flow#S2)
}

doc d1 "说明" {
  row(cols: "1fr 1fr", gap: 12) {
    chart c_preset "方案对比" {
      source: graph(checkout_flow)
      kind: preset_compare
      stack_by: [新开发, 复用]
    }
    chart c_decision "分支拆解" {
      source: graph(checkout_flow)
      kind: decision_breakdown
      stack_by: [新开发, 复用]
    }
  }
  callout warn "注意事项" {
    """
    请先核对 @checkout_flow#S0。
    """
  }
}

view main_deck "主视图" {
  pin_decisions: [payment_mode]
  metrics {
    "新开发数" = count(checkout_flow.active_nodes where badge == 新开发)
  }
  layout: grid(cols: "3fr 2fr", gap: 16) {
    panel graph(checkout_flow) { at: [1, 1], tabs: [graph(batch_dag), timeline(daily_schedule), er(schema), sequence(seq1)] }
    panel table(t1)            { at: [1, 2] }
  }
}
"#;
        let ir = compile_sources("/tmp/demo", &[("workspace.arch".into(), src.into())]);
        assert!(
            ir.diagnostics.is_empty(),
            "Expected zero diagnostics, got: {:?}",
            ir.diagnostics
        );
        assert_eq!(ir.decisions.len(), 1);
        assert_eq!(ir.graphs.len(), 2);
        assert_eq!(ir.timelines.len(), 1);
        assert_eq!(ir.ers.len(), 1);
        assert_eq!(ir.sequences.len(), 1);
        assert_eq!(ir.tables.len(), 1);
        assert_eq!(ir.docs.len(), 1);
        assert_eq!(ir.views.len(), 1);
        assert_eq!(ir.graphs[0].choices.len(), 1);
        assert_eq!(ir.graphs[0].choices[0].decision, "payment_mode");
        assert_eq!(ir.graphs[0].choices[0].options, vec!["A", "B"]);
        let s2_node = ir.graphs[0].nodes.iter().find(|n| n.id == "S2").unwrap();
        assert_eq!(s2_node.choice.as_ref().unwrap().option, "B");
        assert_eq!(ir.graphs[0].layout.edges.len(), 1);
        assert_eq!(ir.tables[0].rows[0].id, "R1");
    }

    #[test]
    fn disallows_inline_node_when_override_and_warns_missing_choice_options() {
        let src = r#"
decision mode "模式" {
  options {
    A "A"
    B "B"
  }
}
graph g1 "G" {
  N0 "主节点" {
    when (mode == B) {
      sub: "不允许原地覆写"
    }
  }
  choice mode {
    option A {
      NA "仅写 A"
    }
  }
}
"#;
        let ir = compile_sources("/tmp/choice_check", &[("bad.arch".into(), src.into())]);
        assert!(ir.has_errors());
        assert!(ir.diagnostics.iter().any(|d| d.severity == "error" && d.message.contains("Inline 'when' overrides inside node 'N0' are disallowed")));
        assert!(ir.diagnostics.iter().any(|d| d.severity == "warning" && d.message.contains("missing option(s) [B]")));
    }

    #[test]
    fn reports_invalid_decision_option_and_dangling_edge() {
        let src = r#"
decision mode "模式" {
  options { A "A" }
}
graph g1 "G" {
  when (mode == Z) {
    N1 "N1"
  }
  N1 -> NO_SUCH_NODE
}
"#;
        let ir = compile_sources("/tmp/bad", &[("bad.arch".into(), src.into())]);
        assert!(ir.has_errors());
        assert!(ir.diagnostics.iter().any(|d| d.message.contains("unknown option 'Z'")));
        assert!(ir.diagnostics.iter().any(|d| d.message.contains("NO_SUCH_NODE")));
    }
}
