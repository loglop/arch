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

    #[test]
    fn parses_and_validates_node_drilldown_and_cycles() {
        let ok_src = r#"
graph parent_flow "顶层主图" {
  N1 "复合步骤" {
    drilldown: @child_detail
  }
  N2 "时序步骤" {
    subgraph: @child_seq
  }
  N1 -> N2
}
graph child_detail "子图详情" {
  C1 "子步骤一"
  C2 "子步骤二"
  C1 -> C2
}
sequence child_seq "子时序" {
  participant A "A"
  participant B "B"
  A ->> B : "调用"
}
"#;
        let ir = compile_sources("/tmp/drilldown_ok", &[("main.arch".into(), ok_src.into())]);
        assert!(!ir.has_errors(), "diagnostics: {:?}", ir.diagnostics);
        assert!(ir.diagnostics.is_empty(), "diagnostics: {:?}", ir.diagnostics);
        assert_eq!(
            ir.graphs[0].nodes[0].drilldown.as_ref().map(|r| r.diagram.as_str()),
            Some("child_detail")
        );
        assert_eq!(
            ir.graphs[0].nodes[1].drilldown.as_ref().map(|r| r.diagram.as_str()),
            Some("child_seq")
        );

        let bad_src = r#"
graph g_a "图 A" {
  N_SELF "自引用" { drilldown: @g_a }
  N_CYC  "循环"   { drilldown: @g_b }
  N_MISS "缺失"   { drilldown: @missing_sub }
}
graph g_b "图 B" {
  NB "回到 A" { drilldown: @g_a }
}
"#;
        let bad = compile_sources("/tmp/drilldown_bad", &[("bad.arch".into(), bad_src.into())]);
        assert!(bad.has_errors());
        assert!(bad
            .diagnostics
            .iter()
            .any(|d| d.severity == "error" && d.message.contains("cannot drill down into its own graph")));
        assert!(bad
            .diagnostics
            .iter()
            .any(|d| d.severity == "error" && d.message.contains("missing_sub")));
        assert!(bad
            .diagnostics
            .iter()
            .any(|d| d.severity == "warning" && d.message.contains("Cyclic drilldown detected")));
    }

    #[test]
    fn parses_and_resolves_code_anchors_with_ghe_repos_across_all_views() {
        let src = r#"
workspace "代码锚点全视图测试" {
  git_host: "https://ghe.example.internal"
  repo core: "acme/order-core"
  repo web {
    url:  "https://github.com/acme/storefront"
    ref:  "release/v2"
    root: "packages/web/src"
  }
}

graph g "主图" {
  N1 "订单状态机" {
    code: [
      "core:src/OrderMachine.java:42-98",
      "web@v2.1.0:pages/Checkout.tsx#L12",
      "https://github.com/acme/shared/blob/main/types.ts#L5-L19",
      "LegacyOnly.java"
    ]
    note: "详见 @code(\"core:src/OrderValidator.java:10-20\")"
  }
}

sequence seq "时序" {
  participant ORD "订单服务" {
    code: ["core:src/OrderController.java:1-50"]
  }
  participant PAY "支付服务"
  ORD ->> PAY : "发起扣款" {
    note: "见 @code(core:src/PayClient.java:30-45)"
    code: ["core:src/PayClient.java:30-45"]
  }
}

er model "实体" {
  entity orders "订单表" {
    note: "迁移脚本 @code(core:sql/01-orders.sql:1-28)"
    code: ["core:sql/01-orders.sql:1-28"]
    code : varchar(64) [PK]
    order_no : varchar(64)
  }
}

timeline jobs "调度" {
  axis: time("00:00" .. "24:00", tick: 4h)
  lane L1 "主链" {
    bar B1 "日终对账" ["02:00" .. "03:00"] {
      code: ["core:src/ReconJob.java:80-120"]
    }
  }
}

table t "清册" {
  columns: [模块, 说明]
  | 订单 | 入口 @code("web:pages/OrderList.tsx:15-30") | #R1 @code("core:src/OrderService.java:1-15")
}

doc d "说明文档" {
  callout info "代码索引" {
    """
    核心逻辑见 @code("core:src/OrderMachine.java:42-98")。
    """
  }
}

board b "问题看板" {
  columns: [open, done]
  item BUG-1 "状态回退异常" {
    column: open
    code: ["core:src/OrderMachine.java:70-85"]
    description: "触发于 @code(web:pages/Checkout.tsx:12-20)"
  }
}
"#;
        let ir = compile_sources("/tmp/code_anchors_ok", &[("main.arch".into(), src.into())]);
        assert!(!ir.has_errors(), "diagnostics: {:?}", ir.diagnostics);
        assert!(ir.diagnostics.is_empty(), "diagnostics: {:?}", ir.diagnostics);

        assert_eq!(ir.meta.git_host.as_deref(), Some("https://ghe.example.internal"));
        assert_eq!(
            ir.meta.repos["core"].url,
            "https://ghe.example.internal/acme/order-core"
        );

        let node_refs = &ir.graphs[0].nodes[0].code_refs;
        assert_eq!(node_refs.len(), 4);
        assert_eq!(
            node_refs[0].url.as_deref(),
            Some("https://ghe.example.internal/acme/order-core/blob/main/src/OrderMachine.java#L42-L98")
        );
        assert_eq!(
            node_refs[1].url.as_deref(),
            Some("https://github.com/acme/storefront/blob/v2.1.0/packages/web/src/pages/Checkout.tsx#L12")
        );
        assert_eq!(
            node_refs[2].url.as_deref(),
            Some("https://github.com/acme/shared/blob/main/types.ts#L5-L19")
        );
        assert_eq!(node_refs[3].url, None);

        // Sequence participant & message
        assert_eq!(ir.sequences[0].participants[0].code_refs.len(), 1);
        match &ir.sequences[0].steps[0] {
            arch_ir::SequenceStepIr::Message { code_refs, .. } => {
                assert_eq!(code_refs.len(), 1);
                assert_eq!(code_refs[0].line_start, Some(30));
                assert_eq!(code_refs[0].line_end, Some(45));
            }
            _ => panic!("expected message step"),
        }

        // ER entity kept both `code: [...]` metadata and `code : varchar(64)` column
        let ent = &ir.ers[0].entities[0];
        assert_eq!(ent.code_refs.len(), 1);
        assert_eq!(ent.fields.len(), 2);
        assert_eq!(ent.fields[0].name, "code");

        // Timeline, Table, Board
        assert_eq!(ir.timelines[0].lanes[0].bars[0].code_refs.len(), 1);
        assert_eq!(ir.tables[0].rows[0].code_refs.len(), 1);
        assert_eq!(ir.boards[0].items[0].code_refs.len(), 1);

        // Negative checks: unknown repo alias warning + inverted line range error in doc
        let bad_src = r#"
workspace "校验测试" {
  repo core: "acme/order-core"
}
doc d "错误文档" {
  callout info "校验" {
    """
    错别名 @code("missing:src/A.java:10") 与倒置行号 @code("core:src/A.java:50-10")。
    """
  }
}
"#;
        let bad = compile_sources("/tmp/code_anchors_bad", &[("bad.arch".into(), bad_src.into())]);
        assert!(bad.diagnostics.iter().any(|d| d.severity == "warning" && d.message.contains("unknown repo alias 'missing'")));
        assert!(bad.diagnostics.iter().any(|d| d.severity == "error" && d.message.contains("end line (10) must be >= start line (50)")));
    }
}
