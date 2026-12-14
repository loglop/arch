#[derive(Debug, Clone)]
pub struct DslTopic {
    pub id: &'static str,
    pub aliases: &'static [&'static str],
    pub title: &'static str,
    pub summary: &'static str,
    pub body: &'static str,
}

impl DslTopic {
    pub fn to_json_value(&self) -> serde_json::Value {
        serde_json::json!({
            "id": self.id,
            "aliases": self.aliases,
            "title": self.title,
            "summary": self.summary,
            "body": self.body,
        })
    }
}

pub const DSL_TOPICS: &[DslTopic] = &[
    DslTopic {
        id: "overview",
        aliases: &["intro", "basics", "rules"],
        title: "ArchDSL 总览与核心原则",
        summary: "多文件工程结构、编译顺序、标识符/引用规则与分支建模铁律",
        body: r#"# ArchDSL 总览与核心原则

## 1. 工作区文件组织
- 一个 Arch 工作区是包含若干 `.arch` 文件的目录（递归深度 <= 3，自动忽略 `.` 开头目录、`node_modules`、`target`）。
- 编译器自动将 `workspace.arch` 排在最前加载，其余 `.arch` 文件按路径字典序拼接编译。
- 推荐按职责拆文件：`workspace.arch`（元信息/决策/预设/视图）、`01-*.arch`（主流程）、`02-*.arch`（拓扑/时间轴/时序）、`03-*.arch`（ER/清册表/说明文档）、`04-*.arch`（看板）、`05-*.arch`（交互 UI 原型）。
- 内置 8 类视图：`graph`（架构/流程图）、`sequence`（时序图）、`er`（数据模型 ER）、`timeline`（时间轴/甘特图）、`table`（联动清册表）、`doc`（架构文档与动态图表）、`board`（交互看板）、`ui`（交互式 UI/UX 原型线框图）。
- 注释支持 `// 行注释` 与 `/* 块注释 */`。

## 2. 核心建模铁律（Branch-as-Node）
- **每个互斥分支必须是画布上的独立节点**：在 `graph` 中使用 `choice <decision> { option <val> { ... } }` 声明互斥方案，禁止在节点内部使用 `when { ... }` 覆写文案/徽章（编译器直接报错）。
- **单开关旁路节点**可用 `when (<flag> == true) { ... }` 包裹独立旁路节点与边；避免把多个枚举选项用 `in [...]` 或 `||` 合并进同一个节点（编译器会告警）。
- **跨图互链**：统一用 `@diagram_id#element_id`（或 `@diagram_id`），编译器会静态校验目标是否存在。

## 3. 最小完整工程示例
```arch
workspace "示例系统架构" {
  theme: light
  badge 复用   { color: green, weight: 0 }
  badge 新开发 { color: red,   weight: 3 }
}

decision mode "同步方案" {
  status: pending
  default: inc
  options {
    inc  "增量同步" { note: "低风险复用" }
    full "全量重建" { note: "需新开发批处理" }
  }
}

graph main "核心流程" {
  group P1 "阶段 1" {
    N0 "入口" [复用]
    choice mode {
      option inc  { N1_INC  "增量链路" [复用];   N0 -> N1_INC }
      option full { N1_FULL "全量批处理" [新开发]; N0 ==> N1_FULL }
    }
  }
}
```"#,
    },
    DslTopic {
        id: "workspace",
        aliases: &["meta", "badge", "badges", "theme", "repo", "repos", "ghe", "github"],
        title: "workspace 元数据、仓库映射（GitHub/GHE）与 badge 徽章体系",
        summary: "定义工作区标题、主题、静态资产挂载、GitHub/GHE 仓库别名映射与自定义徽章",
        body: r#"# workspace、仓库映射与 badge 语法

```arch
workspace "工作区中文标题" {
  theme: light                  // light | dark
  description: "可选简述"
  asset media: "./assets"       // 受控只读静态媒体挂载目录

  // 代码仓库配置（供全视图代码锚点生成精确行号跳转链接）
  // 可选：企业 GHE 主机地址（省略则默认 https://github.com）
  git_host: "https://git.example.internal"
  // 简写：继承 git_host，默认 ref = "main"
  repo core: "org/order-platform"
  // 完整块：可独立覆盖 url（如指向公有 GitHub）、ref（分支/Tag/Commit）与可选 root 目录前缀
  repo gateway {
    url:  "https://github.com/example/api-gateway"
    ref:  "main"
    root: "src/main/java"
  }

  // badge <名称> { color: <颜色>, weight: <数值>, icon: <可选> }
  // 内置颜色：red | crimson | amber | yellow | green | blue | purple | cyan | slate
  badge 待确认 { color: slate }
  badge "?"    { color: amber } // 特殊角标：卡片右上角显示圆形问号图标（不重复占底部徽章位）
  badge 复用   { color: green,   weight: 0 }
  badge 微调   { color: amber,   weight: 1 }
  badge 新开发 { color: red,     weight: 3 }
  badge 卡点   { color: crimson }
  badge 主链   { color: blue }
  badge 上游   { color: purple }
  badge 前序   { color: cyan }
}
```

- 节点/实体/时间条上通过 `[徽章1, 徽章2]` 引用已定义徽章；第一个徽章决定节点左侧强调色条。
- 徽章名支持中文或英文标识符，无需引号；含空格或特殊符号（如 `"?"`）时用双引号包裹。
- 特殊徽章 `["?"]` 会自动在节点卡片右上角渲染圆形填充问号角标（配色跟随 `badge "?"` 定义），适合标记与主干无连线依赖的独立待确认事项卡。
- 仓库配置与全视图代码锚点详见 `arch dsl code`。"#,
    },
    DslTopic {
        id: "code",
        aliases: &["code_anchor", "anchor", "anchors", "git"],
        title: "code 精确行号代码锚点与 GitHub / GHE 全视图跳转",
        summary: "配置 GitHub / 企业 GHE 仓库别名，在全部 8 类视图与文档中精确锚定文件与行号范围",
        body: r#"# code 精确行号代码锚点（全视图与文档通用）

## 1. 在 `workspace.arch` 中声明仓库（GitHub / 企业 GHE）
```arch
workspace "项目标题" {
  // 可选：企业 GHE 主机地址；省略时默认 https://github.com
  git_host: "https://git.example.internal"

  // 多仓别名（简写继承 git_host，默认 ref = "main"）
  repo core: "org/order-platform"

  // 完整声明：支持独立 url（可混用 GHE 与 GitHub）、分支/Tag/Commit 锁定及 root 目录前缀
  repo gateway {
    url:  "https://github.com/example/api-gateway"
    ref:  "main"
    root: "src/main/java"
  }

  // 单仓项目也可直接省略别名（自动注册为 default）：
  // repo "org/my-single-repo"
}
```

## 2. 代码锚点字符串格式（100% 兼容旧纯文本）
- 仓库别名 + 相对路径 + 行号区间：`"core:order-service/src/OrderStateMachine.java:88-164"`
- 单行锚点与 `#L` 写法兼容：`"core:src/App.java:42"` 或 `"core:src/App.java#L42-L98"`
- 单条覆盖分支/Tag/Commit（防行号漂移）：`"core@v2.4.0:src/SplitLedgerService.java#L18-L90"`
- 完整外链透传：`"https://github.com/org/repo/blob/main/src/lib.rs#L10-L25"`
- 单仓缺省路径（当存在 `default` 或仅声明 1 个仓库且含 `/`）：`"src/main.rs:10-25"`
- 旧式纯类名或路由（如 `"OrderService.java"`、`"POST /ops/sync"`）：自动降级为纯文本展示，不产生 404 假链接。

## 3. 全 8 类视图与文档接入方式
1. **结构化 `code: [...]` 属性**：支持 `graph` 节点、`sequence` 参与方与消息、`er` 实体、`timeline` 任务条、`board` 种子卡片、`ui` 屏幕与组件节点；`table` 行尾支持 `@code("...")`。
2. **正文内联 `@code(...)` 芯片**：支持 `doc`（`markdown` / `callout` / `row`）、`table` 单元格、以及所有图元的 `note` / `risk` / `sub` / `meta` / `description` / `repro_steps` 正文：
   ```arch
   callout info "核心实现定位" {
     """
     状态机入口见 @code("core:order-service/src/OrderStateMachine.java:88-164")，
     网关鉴权见 @code(gateway:com/example/gateway/GatewayAuthFilter.java:45-112)。
     """
   }
   ```
3. **四端与导出一致**：Web Server、浏览器 WASM、原生桌面 GUI（经受控 `open_external` IPC 拉起系统浏览器）与离线 Markdown/HTML 导出均自动生成可点击的 `.../blob/{ref}/{path}#L{start}-L{end}` 链接。
4. **静态校验（`arch check`）**：自动校验非法 URL 协议（仅允许 `http://`/`https://`）、路径穿越 `..`、非法行号范围（`0` 或 `end < start`），并对未知 `repo` 别名发出告警。"#,
    },
    DslTopic {
        id: "decision",
        aliases: &["decisions", "preset", "presets", "when", "expr"],
        title: "decision 决策、preset 预设与条件表达式",
        summary: "定义 enum/bool/multi 决策变量、预设组合与 when 条件运算符",
        body: r#"# decision / preset / 条件表达式

## 1. 枚举决策（默认 `type: enum`）
```arch
decision payment_mode "支付清算模式" {
  status: pending              // pending | confirmed | deferred
  owner: "交易架构组"
  note: "可选背景说明"
  default: unified
  options {
    unified "方案 A：统一收单网关" { note: "复用现有渠道适配器" }
    split   "方案 B：多主体分账"   { note: "需新开发分账账本服务" }
    escrow  "方案 C：担保托管清算" { note: "接入第三方托管通道" }
  }
}
```

## 2. 布尔开关决策（`type: bool`）
```arch
decision enable_audit "开启审计归档" {
  type: bool
  status: pending
  owner: "合规组"
  default: true
  note: "开启后写入审计分区表"
}
```

## 3. 预设组合（preset）
```arch
preset "轻量基线" {
  payment_mode = unified
  enable_audit = false
}
```

## 4. 条件表达式（用于 `when (...)` / `@when(...)`）
- 等于 / 不等于：`d == A`、`d != C`、`flag == true`
- 布尔简写：`flag`、`!flag`
- 集合判断：`d in [A, B]`、`d not_in [C]`、`multi_d contains X`
- 逻辑组合：`&&`、`||`、`!` 与括号 `(...)`
- 注意：在 `graph` 节点中避免使用 `in` / `||` 合并多个枚举分支，应改用 `choice` 块拆成独立节点。"#,
    },
    DslTopic {
        id: "graph",
        aliases: &["node", "nodes", "edge", "edges", "group"],
        title: "graph 架构/流程图、分组、节点与连线",
        summary: "节点属性、形状、跨图跳转链接与 5 种有向/双向连线语法",
        body: r#"# graph 图谱语法

```arch
graph checkout_flow "订单履约架构图" {
  direction: TB                // TB | LR

  group S1 "阶段 1：接入与风控" {
    N_GW "API 网关" [复用] {
      shape: box               // box(默认) | db | queue
      sub:   "副标题：统一鉴权 · 限流"
      meta {                   // 可选：保序结构化摘要行（在卡片正面按行对齐展示）
        范围: "全站 HTTP / gRPC 入口流量"
        关系: "路由至风控与订单主服务"
      }
      note:  "侧栏详情详细说明"
      risk:  "告警提示（卡片右上角显示风险图标）"
      impact: "影响面说明"
      code:  ["gateway:com/example/GatewayAuthFilter.java:45-112", "core:config/RouteConfig.yaml:1-40"]
      jira:  [ARCH-101]
      drilldown: @gateway_detail // 可选（别名 subgraph）：指向内部细化子图，点击底栏原位下钻并带面包屑返回
      link:  [@checkout_seq#GW, @task_catalog#T_GW]
    }
    N_DB "订单主库" [底座] { shape: db, sub: "MySQL 8.0" }
    N_MQ "事件总线" [主链] { shape: queue, sub: "RabbitMQ" }

    // 组内连线（支持链式 A -> B -> C）
    N_GW -> N_DB : "写主库"
    N_GW ==> N_MQ : "强依赖事件"
  }

  // 跨组连线与可选属性
  N_MQ -.-> N_DB : "异步回写" { note: "最终一致" }
  // 显式端口：.top / .bottom / .left / .right
  N_GW.bottom ==> N_MQ.top : "指定端口"
}
```

## 连线箭头种类
- `->`  ：普通实线依赖（`solid`）
- `==>` ：主链/硬依赖粗实线（`strong`）
- `-.->`：可选/异步/弱依赖虚线（`dashed`，画布支持“仅看硬依赖”一键过滤）
- `<->` ：双向依赖（`both`）
- `~~~` ：隐藏排版约束边（`hidden`）

## 结构化摘要（`meta`）、子图下钻（`drilldown`）与自动反向引用（Backlinks）
- 在节点中使用 `meta { 键: "值" }` 可按声明顺序在卡片正面渲染结构化摘要行（如 `范围` / `关系` / `输出`），同时在检视器、SVG 与 Markdown 导出中完整保留。
- **节点子图下钻（`drilldown` / `subgraph`）**：对内部含多步流转或分支的复合节点，可声明 `drilldown: @<diagram_id>`（或 `@<diagram_id>#<elem>`），指向另一张独立 `graph`/`sequence`/`er`/`timeline`/`table`/`doc`/`board`/`ui`。画布卡片自动呈现双层背板与底部通栏子图入口（单击底栏原位下钻，双击节点仍打开详情与评论），并自带顶栏面包屑返回与默认收起的大纲层级归属；由于子图为独立图谱，父图 `metrics` 与 `chart` 工量统计不会重复叠加子图节点。编译器自动校验目标存在性、拦截自引用（`error`）并告警跨图循环下钻（`warning`）。
- 任意 `table` 行尾声明 `@ref(@<graph_id>#<node_id>)` 时，画布会自动为对应节点聚合动态计数胶囊（随决策状态实时变化）；点击胶囊即可在分屏表格中一键联动筛选出该节点关联的全部行。"#,
    },
    DslTopic {
        id: "choice",
        aliases: &["branch", "branches", "option", "xor"],
        title: "choice 显式互斥分支块（Branch-as-Node 铁律）",
        summary: "在画布上显式展示所有互斥分支节点、单选直切与覆盖度静态校验",
        body: r#"# choice 互斥分支块语法（核心规范）

为了在画布对比态（`ghost`）下直观看到全部候选分支并一键切换，**互斥方案必须使用 `choice <decision_id>` 建模为独立节点**，禁止在节点体内写 `when { ... }` 覆写属性。

```arch
group P2 "阶段 2：支付清算路由" {
  choice payment_mode {
    option unified {
      N_PAY_UNI "方案 A：统一收单网关" [微调] {
        sub:  "复用既有渠道适配器与收单回调"
        link: [@batch_dag#J_RECON]
      }
      N_ORD -.-> N_PAY_UNI
    }
    option split {
      N_PAY_SPLIT "方案 B：多主体分账清算" [新开发] {
        sub:  "新增分账账本服务与实时清分"
        link: [@batch_dag#J_SPLIT]
      }
      N_ORD -.-> N_PAY_SPLIT
    }
    option escrow {
      N_PAY_ESCROW "方案 C：第三方托管清算" [复用] {
        sub: "走标准托管通道，零自建账本"
      }
      N_ORD -.-> N_PAY_ESCROW
    }
  }
}
```

## 语法与校验规则
1. `choice <decision_id>` 可写在 `graph` 顶层或任意 `group` 内；每个 `option <val> { ... }` 块内可声明独立节点与该分支专属连线。
2. `enum` 决策用选项 ID（如 `option A`、`option recent_2y`）；`bool` 决策用 `option true` / `option false`。
3. **静态校验门禁**：
   - 在节点 `{ ... }` 内写 `when (...) { ... }` → 编译 **error**；
   - `choice` 引用未知决策或未知选项 → 编译 **error**；
   - `choice` 遗漏该决策的某些选项 → 编译 **warning**（列出缺失 option，防止漏画分支）；
   - 非 `choice` 节点用 `when (d in [a, b])` 或 `||` 合并多分支 → 编译 **warning**。
4. **叠加/旁路能力开关**：如果某节点只是布尔开关控制的单一旁路（不需画出“关闭”占位节点），可继续使用 `when (enable_audit == true) { N_AUD ... }`。"#,
    },
    DslTopic {
        id: "layout",
        aliases: &["grid", "row", "col", "manual", "order", "place", "align"],
        title: "layout 三层声明式排版与走线控制",
        summary: "容器流式排版、节点顺序/尺寸/相对定位与连线端口覆写",
        body: r#"# layout 声明式排版块

置于 `graph` 内部末尾，按三层控制画布布局：

```arch
layout {
  // 1. 画布与分组容器排版：col | row | grid | lanes | manual | auto
  canvas { mode: col(gap: 44, align: center), max_width: 1080 }
  P0     { mode: row(gap: 24, align: stretch), width: full }
  P1     { mode: grid(cols: 3, gap: [24, 20]), width: full }

  // 2. 显式顺序、对齐与相对定位
  order:     [P0, P1, P2]             // 分组顺序
  order(P1): [S1, S2_A, S2_B]         // 分组内节点顺序
  align(top): [S1, S2_A]              // top | left
  place B right-of A (gap: 48)        // right-of | left-of | below | above

  // 3. 节点尺寸/坐标与边走线覆写
  node S1 { width: 280, min_height: 100 }
  edge(S0 ==> S1) { from: bottom, to: top, route: ortho, label_pos: 0.5 }
}
```

- 推荐常规架构图使用 `canvas { mode: col(...) }` 纵向堆叠阶段 `group`，每个阶段内用 `row(gap: 20~36, align: stretch), width: full` 保持单行规整；多行或蛇形编排使用 `grid(cols: N, gap: [x, y]), width: full`（默认 `align: stretch` 同排等高、单列同宽，消除横向直连折弯），并可对节点声明 `at: [row, col]`（1-based）显式排布。
- 属于同一 `choice` 块的分支节点在对比态会自动包入轻量互斥决策槽，无需手工微调坐标。"#,
    },
    DslTopic {
        id: "er",
        aliases: &["entity", "schema", "database", "db"],
        title: "er 实体关系图与条件字段",
        summary: "表实体定义、字段类型/约束标签、表间基数关系与按决策显隐",
        body: r#"# er 实体关系图语法

```arch
er core_er "核心数据模型" {
  entity orders "orders · 订单主表" [已有] {
    order_id    : varchar(64) [PK]     { note: "全局主键" }
    customer_id : varchar(64) [FK,IDX] { note: "买家 ID" }
    total_amt   : decimal(12,2)
    when (payment_mode == split) {
      split_rule_id : varchar(64) [NEW] { note: "分账模式新增字段" }
    }
  }

  when (enable_audit == true) {
    entity order_audit "order_audit · 审计表" [新增] {
      audit_id : bigint      [PK]
      order_id : varchar(64) [FK,IDX]
    }
  }

  // 基数关系：1--1 | 1--N | N--1 | N--M
  orders 1--1 payments    : "order_id"
  when (enable_audit == true) {
    orders 1--N order_audit : "异步审计"
  }
}
```

- 字段标签常用值：`PK`、`FK`、`UK`、`IDX`、`NEW`。
- 支持在 `er` 体内用 `when (...)` 控制整张表/关系显隐，或在 `entity` 体内控制新增字段显隐。"#,
    },
    DslTopic {
        id: "timeline",
        aliases: &["gantt", "schedule", "lane", "bar", "milestone"],
        title: "timeline 跑批/甘特时间轴",
        summary: "时间刻度轴、泳道 lane、时间条 bar 与里程碑 milestone",
        body: r#"# timeline 时间轴语法

```arch
timeline daily_schedule "生产跑批时间轴 (00:00 - 24:00)" {
  axis: time("00:00" .. "24:00", tick: 2h)

  lane core "核心主链" {
    bar T1 "渠道对账拉取 (/10m)" ["05:00" .. "12:50"] [主链] {
      link: [@batch_dag#J_RECON, @task_catalog#T_RECON]
      note: "Cron: 0 0/10 5-12 * * ?"
    }
    // 单次定点触发任务可设起止时间相同，渲染为定点标识条
    bar T2 "字典同步" ["17:00" .. "17:00"] [卡点]
    // 新开发/时间未敲定的任务可设 tentative: true（虚线斜纹）与 risk（右上角感叹号角标）
    bar T3 "新聚合任务 (时间待定)" ["19:00" .. "21:00"] [新开发] {
      tentative: true
      risk: "新开发任务，最终生产执行窗口尚未敲定，当前按拟定区间占位"
    }
  }

  when (enable_audit == true) {
    lane audit "合规归档" {
      bar T_AUD "分区归档" ["18:00" .. "19:30"] [新开发]
    }
  }

  milestone M_CUT "关键时间窗" at "14:00" [卡点]
}

// 亦支持离散里程碑/阶段轴（用于版本路线图与迭代进度）：
timeline release_roadmap "版本迭代路线图" {
  axis: stages(["M1", "M2", "M3", "M4", "M5"])
  lane core "引擎底座" {
    bar R1 "核心底盘" ["M1" .. "M2"] [复用]
    bar R2 "能力扩展" ["M3" .. "M5"] [新开发] { tentative: true }
  }
  milestone MS_CUR "当前基线" at "M3" [微调]
}
```"#,
    },
    DslTopic {
        id: "sequence",
        aliases: &["seq", "participant", "message"],
        title: "sequence 时序图",
        summary: "参与者声明、同步/异步/普通消息、跨参与者备注与条件分支",
        body: r#"# sequence 时序图语法

```arch
sequence checkout_seq "核心链路时序" {
  participant GW  "API 网关"   [复用] { link: @checkout_flow#N_GW }
  participant ORD "订单服务"   [微调]
  participant MQ  "事件总线"   [主链] { shape: queue }

  // 箭头：->> 同步调用 | -->> 异步/回调消息 | -> 普通流转
  GW  ->>  ORD : "创建订单（幂等校验）"
  ORD -->> MQ  : "发布 order.paid"
  note over ORD, MQ : "事务落库后通过 Outbox 投递"

  when (enable_audit == true) {
    MQ -->> AUD : "异步落审计分区表"
  } else {
    note over MQ : "关闭审计流时跳过归档消费"
  }
}
```"#,
    },
    DslTopic {
        id: "table",
        aliases: &["tables", "row", "rows", "catalog"],
        title: "table 多维对照表与清册",
        summary: "管道符表格行、单元格内嵌徽章、#ROW_ID、@when 与 @ref 跨图跳转",
        body: r#"# table 表格语法

```arch
table scope_choices "方案对照表" {
  columns: [模块, 选项, 成本, 业务影响]

  // 语法：| 列1 | [徽章] | 列3 | ... | #行ID @when(条件) @ref(@图#元素, ...)
  | 1. 核心底盘 | 订单状态机     | [微调]   | 必选基线 | #S1  @ref(@checkout_flow#N_ORD)
  | 2. 支付清算 | 统一收单网关   | [微调]   | 低风险   | #S2A @when(payment_mode == unified) @ref(@checkout_flow#N_PAY_UNI)
  | 2. 支付清算 | 多主体分账清算 | [新开发] | 能力最全 | #S2B @when(payment_mode == split) @ref(@checkout_flow#N_PAY_SPLIT)
  | 2. 支付清算 | 第三方托管清算 | [复用]   | 零开发   | #S2C @when(payment_mode == escrow) @ref(@checkout_flow#N_PAY_ESCROW)
}
```

- 单元格内写 `[徽章名]` 会自动渲染为与 `workspace` 配色一致的胶囊徽章。
- 行尾可附 `#ROW_ID`（供其他视图 `@table_id#ROW_ID` 反链）、`@when(...)`（随决策灰显或隐藏）、`@ref(...)`（双向联动：既可在表格中点击跳往图谱元素，也会自动在目标图谱节点卡片生成计数胶囊）与 `@code("alias:path:start-end")`（行级精确代码锚点，单元格内也支持直接写 `@code(...)`）。"#,
    },
    DslTopic {
        id: "doc",
        aliases: &["docs", "callout", "markdown", "md", "chart", "row", "grid"],
        title: "doc 架构说明文档、分栏布局与动态图表块",
        summary: "row/grid 响应式分栏容器、ECharts 分支工量对比图、info/warn/tip 告警卡片与条件提示",
        body: r#"# doc 文档语法

```arch
doc arch_notes "核心判断与风险提示" {
  // 响应式分栏容器：容器宽 >= 720px 时按 cols 比例并排，窄屏自动单列折行；支持嵌套任意块
  row(cols: "1fr 1fr", gap: 12) {
    chart preset_effort "方案总工量对比" {
      source: graph(checkout_flow)
      kind: preset_compare            // preset_compare（全部预设+当前组合）| decision_breakdown（逐决策分支拆解）
      stack_by: [新开发, 微调, 复用]   // 堆叠徽章顺序（消费 workspace 中的 badge.weight）
      baseline: "轻量基线"            // 可选：相对基线标出 +Δ 增量
      unit: "工量分"                  // 可选：默认 "分"
    }

    chart decision_effort "逐决策分支影响拆解" {
      source: graph(checkout_flow)
      kind: decision_breakdown
      stack_by: [新开发, 微调, 复用]
      unit: "工量分"
    }
  }

  callout info "总体策略" {
    """
    正文支持跨图引用，如 @checkout_flow#N_GW 与 @er_model#orders。
    """
  }

  when (payment_mode == split) {
    callout warn "高投入分支提醒" {
      """
      当前已选多主体分账清算方案，需额外排期开发分账账本与清分服务。
      """
    }
  }

  callout tip "基线结论" {
    """
    所有关键约束均已同步至对应节点。
    """
  }
}
```

- **分栏布局**：支持 `row(cols: "1fr 1fr", gap: 12) { ... }`（别名 `grid(...)`），可任意编排 `chart` / `callout` / `markdown` / `when` 子块。
- **动态图表 (`chart`)**：支持四类单一真相源图表：
  - `preset_compare`（数据源 `graph(...)`）：横向对比全部 `preset` 与当前自定义选择的总工量，点击柱条一键切换预设；
  - `decision_breakdown`（数据源 `graph(...)`）：逐个决策拆解各选项自身带来的改动工量，点击任意选项条直接切换分支；
  - `status_summary`（数据源 `table(...)` 或 `board(...)`）：实时统计表格各状态徽章或看板各列条目数量与占比；
  - `parity_overview`（多源聚合 `sources: [table(id) "标签", board(id) "标签"]`）：跨多张清单与看板聚合完成率（`done_badges` / `partial_badges`），点击行直接跳转至对应表格或看板；
  - 静态导出时自动生成独立 SVG 与 GFM 对照表。
- **受控静态媒体与裁切 (`@img` / `@audio`)**：
  - 先在 `workspace { ... }` 中声明受控只读挂载目录：`asset media: "../assets/static"`（服务端与桌面端强制 canonicalize 防越权，并限制静态图片/音频扩展名白名单）；
  - 在 `table` 单元格、`doc` 正文或 `graph` 节点属性（`media:` / `audio:`）中直接引用：
    - `@img(media, "sheets/atlas.png", crop: [0, 0, 32, 32], scale: 2, pixelated: true)`（或 `tile: [index, cols, size]`、`grid: [col, row, w, h]`）；
    - `@audio(media, "audio/sample.wav", label: "提示音")`（支持原生 Range 拖动与内联播放）。
- **主题切换**：支持 `workspace { theme: light | dark }` 默认值与顶栏「浅色 / 暗色 / 跟随系统」即时切换。
- 除 `callout info|warn|tip "标题" { """...""" }` 外，也可直接写 `markdown { """...""" }` 输出纯 Markdown 章节。"#,
    },
    DslTopic {
        id: "board",
        aliases: &["kanban", "issues", "bugs", "tracker"],
        title: "board 可录入交互式看板（Bug / 任务 / 议题）",
        summary: "声明多列看板与优先级/标签体系，配合 .arch/issues.json 支持 UI 直接录入、拖拽流转与 CLI 闭环",
        body: r#"# board 交互式看板语法

```arch
board defect_board "缺陷与问题看板" {
  kind: bug                        // issue（默认）| bug | task
  prefix: "BUG"                    // 新建条目自动编号前缀（如 BUG-001）
  priorities: [P0, P1, P2, P3]
  tags: [核心链路, 数据模型, UI, 性能]

  columns {
    open        "待处理" { color: red }
    in_progress "修复中" { color: amber }
    verify      "待验证" { color: blue }
    done        "已关闭" { color: green, terminal: true }
  }

  // 可选：在 .arch 中声明基线/种子条目；在 UI 或 CLI 新增/编辑/移动的条目均实时持久化到 .arch/issues.json
  item BUG-001 "示例缺陷条目" {
    column: open
    priority: P1
    tags: [核心链路]
    note: "现象与上下文说明"
    steps: "1. 触发条件 2. 复现操作"
    link: @checkout_flow#N_ORD
  }
}
```

- **动态录入与侧车持久化**：用户在 Studio 看板界面点击「录入 Bug / 新建条目」或拖拽卡片切列时，变更会原子写入 `<workspace>/.arch/issues.json`，无需手动修改 `.arch` 源码；修改种子条目会自动在侧车生成覆盖记录。
- **指标联动**：在 `view.metrics` 中可用 `count(defect_board.items where open == true)`、`count(defect_board.items where column == open)` 或 `count(defect_board.items where priority == P0)` 实时统计。"#,
    },
    DslTopic {
        id: "ui",
        aliases: &["wireframe", "screen", "prototype", "ux"],
        title: "ui 交互式界面线框图与多屏 UX 原型",
        summary: "声明多屏/单屏交互原型（desktop/tablet/mobile/modal/drawer）、34 类组件原语、choice 方案对比与 go 跳转",
        body: r#"# ui 交互式界面原型与线框图语法

`ui` 视图用于在前后端编码前快速对齐页面信息架构、交互流转、弹窗/抽屉与决策分支下的 UX 差异；配合 MCP `arch_inline` 可在对话内零落盘渲染可点击原型供人工确认。

## 1. 多屏原型与单屏简写
```arch
// 多屏模式：通过 `screen <id> "<标题>" [徽章]? { ... }` 声明多个页面与浮层
ui order_console "订单履约工作台原型" {
  screen workbench "订单工作台" [微调] {
    device: desktop              // desktop(默认) | tablet | mobile | modal | drawer
    note: "主工作台，详见 @checkout_flow#N_ORD 与 @er_model#orders"
    link: [@checkout_flow#N_ORD]
    code: ["core:web/src/pages/OrderWorkbench.tsx:1-120"]

    header {
      heading "订单与履约控制台"
      row(gap: 8, align: center) {
        search q_order { placeholder: "搜索订单号 / 买家" }
        button create_btn "新建订单" [新开发] { variant: primary, go: #create_drawer }
      }
    }

    main {
      grid(3, gap: 12) {
        stat kpi_orders "今日订单" "1,284" { sub: "+12.4% 环比" }
        stat kpi_pending "待发货" "38" [微调]
        choice payment_mode {
          option unified {
            stat kpi_pay "统一收单成功率" "99.92%" [复用]
          }
          option split {
            stat kpi_split "待清分分账单" "16" [新开发] { note: "需人工关注挂起提现" }
          }
        }
      }

      card "订单列表" {
        tabs(active: "all") {
          tab "全部"
          tab "待发货"
          tab "异常挂起"
        }
        table order_tbl "订单明细表" {
          columns: [订单号, 金额, 状态, 操作]
          | ORD-9001 | ¥299.00 | 待发货 | 详情 |
          | ORD-9002 | ¥1,480.00 | 异常挂起 | 处理 |
        }
        button exc_btn "处理异常单" { variant: danger, go: #exception_modal }
      }
    }
  }

  screen create_drawer "新建订单抽屉" [新开发] {
    device: drawer               // 从右侧滑出的抽屉浮层，可通过 `go: #create_drawer` 唤起
    input customer "客户名称" { required, placeholder: "请输入买家姓名" }
    select pay_channel "支付方式" ["统一收单", "分账支付"]
    switch notify_sms "短信通知" { checked }
    row(gap: 8, align: end) {
      button cancel_btn "取消" { variant: ghost, go: #workbench }
      button save_btn "确认下单" { variant: primary, go: #workbench }
    }
  }

  screen exception_modal "异常订单确认弹窗" {
    device: modal                // 居中模态确认框，可通过 `go: #exception_modal` 唤起
    alert "冻结提醒" { variant: warn, sub: "确认后将暂停商户结算打款，直至差异核平。" }
    row(gap: 8, align: end) {
      button close_btn "返回" { variant: ghost, go: #workbench }
      button confirm_btn "确认挂起" { variant: danger, go: #workbench }
    }
  }
}

// 单屏简写：省略 `screen`，直接在 `ui { ... }` 内写 `device:` 与组件，编译器自动包进 `default` 屏幕
ui quick_login "登录页草案" {
  device: mobile
  heading "欢迎登录"
  input phone "手机号" { required, placeholder: "138****0000" }
  button submit "下一步" { variant: primary }
}
```

## 2. 全部 34 类内置 UI 原语
- **布局与容器（11）**：`header`、`sidebar`、`main`、`footer`、`row`、`col`、`grid`、`card`、`section`、`tabs`、`tab`
- **信息展示（12）**：`heading`、`text`、`badge`、`stat`、`alert`、`list`、`table`、`avatar`、`image`、`divider`、`empty`、`skeleton`
- **导航控件（3）**：`nav`、`breadcrumb`、`pagination`
- **表单与动作（8）**：`button`、`input`、`textarea`、`select`、`switch`、`checkbox`、`radio`、`search`

## 3. 节点简写、属性与特殊语法
- **显式 ID 与自动 ID**：支持前置标识符（`button save_btn "保存"`）、`#id`（`button #save_btn "保存"`）或尾置 `#id`（`button "保存" #save_btn`）；省略时编译器按序分配确定性 ID `n_<kind>_<seq>`。
- **括号快捷参数**：紧跟组件名可写 `(...)`，如 `grid(3, gap: 12)`、`row(cols: "2fr 1fr", gap: 12, align: center)`、`card(span: 2)`、`button(variant: primary, size: sm, disabled, go: #detail)`。
- **行内项与徽章消歧**：
  - `nav ["概览", "订单", "结算"]`、`breadcrumb ["首页", "订单详情"]`、`list ["条目 A", "条目 B"]`、`select "状态" ["全部", "待发货"]`、`radio "周期" ["T+1", "T+7"]` 中字符串列表自动解析为 `items`；
  - 可在同一行同时声明项列表与徽章：`nav ["概览", "订单"] [复用]`；
  - 块内写 `badge "Beta"` 表示子组件，写 `badge: [新开发]`（带冒号）表示当前节点徽章属性。
- **表单布尔标志**：支持简写裸标志 `required`、`checked`、`disabled` 或键值写法 `required: true`。
- **内嵌 `table`**：在 `table` 块内写 `columns: [列1, 列2]` 与 Markdown 管道行 `| 值1 | 值2 |`（自动跳过 `| --- | --- |` 分隔行）。
- **决策分支对比（`choice` / `when`）**：在 `ui` 顶层、`screen` 内或任意容器节点内均可使用 `choice <decision> { option <val> { ... } }` 与 `when (...) { ... } [else { ... }]`，Studio 与 `arch_inline` 支持一键切换方案即时对比 UX。
- **交互跳转（`go`）**：
  - `go: #screen_id`：切换到当前 `ui` 内的目标屏幕；若目标屏幕 `device` 为 `modal` 或 `drawer`，则以浮层形态叠在当前屏幕上方预览；
  - `go: @other_ui#screen_id` 或 `go: @checkout_flow#N_ORD`：跨图谱跳转至其他原型或架构图。
- **批注、互链、代码锚点与媒体**：
  - `note: "..."`（UX 交互规格说明，支持内联 `@diagram#id` 与 `@code(...)`）；
  - `link: [@checkout_flow#N_ORD, @er_model#orders]`；
  - `code: ["core:web/src/OrderForm.tsx:12-88"]`；
  - `image hero @img(media, "service-icons.svg")` 或块内 `img: @img(media, "service-icons.svg", crop: [0, 0, 32, 32], scale: 2)`。

## 4. 静态校验规则（`arch check`）
- 校验 `choice` 引用的决策及枚举/布尔选项合法性（未知决策/选项报 `error`，重复或漏枚举项报 `warning`）；
- 校验全部 `when` 条件表达式；
- 校验 `screen.device`（合法值：`desktop | tablet | mobile | modal | drawer`，否则报 `warning`）；
- 同一个 `ui` 内重复的 `screen` ID 或重复显式节点 ID 报 `warning`；
- 校验 `go` 的本地 `#screen_id` 与跨图 `@diagram#element`、`link`、`@img(...)` 挂载与越权路径、内嵌 `table` 列数、`code` / `@code(...)` 锚点以及 `view` 中 `panel ui(id)` / `tabs: [ui(id)]` 引用合法性。

## 5. 与 `view` 指标联动及导出
- 在 `view.metrics` 中支持 `count(<ui_id>.active_nodes where badge == 新开发)`、`where kind == button`、`where device == modal` 及 `count(<ui_id>.active_screens)`；
- 离线导出（`arch export --format md|zip|bundle`）会自动将每个 `ui` 渲染为结构化 GFM 规格书（设备徽章、递归组件树、内嵌 GFM 表格、页面流转导航表与评审评论）。"#,
    },
    DslTopic {
        id: "view",
        aliases: &["views", "panel", "metrics", "dashboard"],
        title: "view 预设分屏工作台与实时指标卡",
        summary: "多面板网格布局、多标签页签、固定决策栏与动态 count 指标",
        body: r#"# view 预设视图语法

```arch
view meeting_main "评审会主控屏" {
  pin_decisions: [payment_mode, search_backend]
  mode: ghost                  // ghost（对比态，显示所有分支）| clean（终态，仅显选中分支）

  metrics {
    // 支持目标：<graph>.active_nodes | <ui>.active_nodes | <ui>.active_screens | decisions | <table_id>.active_rows | <board_id>.items
    "激活新开发项" = count(checkout_flow.active_nodes where badge == 新开发)
    "微调复用项"   = count(checkout_flow.active_nodes where badge == 微调)
    "待确认议题"   = count(decisions where status == pending)
    "未关闭缺陷"   = count(defect_board.items where open == true)
  }

  layout: grid(cols: "3fr 2fr", rows: "1fr", gap: 12) {
    panel graph(checkout_flow) {
      at: [1, 1]
      tabs: [graph(batch_dag), timeline(daily_schedule), er(er_model), ui(order_console)]
    }
    panel table(scope_choices) {
      at: [1, 2]
      tabs: [doc(arch_notes), board(defect_board)]
    }
  }
}
```

- `panel` 与 `tabs` 支持的 8 类视图类型：`graph(...)`、`sequence(...)`、`er(...)`、`timeline(...)`、`table(...)`、`doc(...)`、`board(...)`、`ui(...)`。"#,
    },
    DslTopic {
        id: "workflow",
        aliases: &["agent", "cli", "loop", "commands"],
        title: "Agent 无源码上下文改图闭环指南",
        summary: "从查阅 DSL、静态校验、拉取评审评论到解评与导出的完整命令流",
        body: r#"# Agent 端到端使用闭环（无需阅读 arch 源码）

1. **查语法 / 新建工程**
   - `arch dsl --list`：列出全部 DSL 语法主题。
   - `arch dsl <topic>`：按需查看对应语法（如 `arch dsl choice`、`arch dsl graph`、`arch dsl layout`、`arch dsl ui`）。
   - `arch init <dir> --title "方案名"`：生成包含 `choice`、表格与分屏视图的最小可运行工程。

2. **编译与静态校验门禁（每次改完 `.arch` 必跑）**
   - `arch check <dir> --json`
   - 确认输出中 `"ok": true` 且 `"diagnostics": []`（零 error、零 warning；若存在 `choice` 漏分支或跨图悬空引用会精确指出文件与行列号）。

3. **消费人工评审评论、看板任务与表格检索（低 token 精准查询）**
   - 评审评论：
     - `arch comments <dir> --open --diagram <id> -q <kw> --limit 20 --json`（支持 `--open`/`--resolved`/`--diagram`/`--target`/`-q`/`--offset`/`--limit`/`--count`）
     - 解评与重开：`arch resolve <dir> <comment-id> --note "..."` / `arch reopen <dir> <comment-id>`（或 `arch resolve --reopen`）
   - 看板缺陷/任务：
     - `arch issues list <dir> --open --compact --json`：条件查询并精简 JSON（支持逗号多值 `--board`/`--column`/`--exclude-column`/`--priority`/`--tag` + `--tag-all`、`-q`、`--ref`、`--author`、`--since`、`--closed`、`--sort priority|updated|created|column|id`、`--desc`、`--offset`/`--limit`、`--count`）
     - `arch issues get <dir> <id> --json`：按 ID 直查单卡完整详情（含 `description`/`reproSteps`/`resolution`/`target`）
     - `arch issues stats <dir> [--board <id>] --json`：按看板/列/优先级汇总卡数分布
     - `arch issues add <dir> --board defect_board --title "..." --priority P1 --tags ui`：录入新条目（校验目标列合法性）
     - `arch issues update <dir> <id1> [id2...] --column verify --add-tag map --resolution "已修复"`：批量/单卡更新（支持逗号多 ID、列名校验、`--board`/`--add-tag`/`--remove-tag`/`--ref`/`--clear-ref`/`--clear-resolution`）
     - `arch issues move <dir> <column> <id1> [id2...] [--resolution "..."]`：快捷批量改状态列
     - `arch issues delete <dir> <id>`：删除侧车动态条目
   - `.arch` 表格内容条件检索：
     - `arch query <dir> --list-tables`：列出全部表格 ID、列头与有效行数
     - `arch query <dir> --table task_catalog --status 新开发,微调 --where 任务项~支付 --select "任务项,状态,工作量" --limit 20 --json`（支持重复 `-w/--where <col>=<val>|<col>!=<val>|<col>~<substr>`、`--id`、`-q`、`--sort`/`--desc`、`--offset`/`--limit`、`--count`、`--stats <col>`、`--all-branches`）

4. **安装或分发通用 Agent Skill（跨 AGY / Claude Code / Codex / Cursor）**
   - `arch skill install`：将内置 `SKILL.md` 安装到 `.agents/skills/arch/SKILL.md`（支持 `--target claude|cursor|codex`、`--global`、`--dir <path>`、`--force`）。
   - `arch skill print` / `arch skill export --format md|zip -o ./arch-skill.zip`：输出或导出单文件 / ZIP 技能包。

5. **导出当前/指定预设终态文档、离线项目包或 IR**
   - `arch export <dir> --format zip -o ./arch-export.zip`（一键导出离线 ZIP 包：按左侧大纲目录组织的标准 Markdown 文件树 + 静态 SVG 矢量图 + 双击即开的零依赖 `index.html` 壳 + 全部待处理/已解决评论；可加 `--no-svg` 回退纯标准 Markdown）。
   - `arch export <dir> --format bundle -o ./arch-docs`（直接输出同结构目录树，便于归档或静态托管）。
   - `arch export <dir> --preset "推荐演进方案" --format md -o ./architecture.md`（单文件汇总标准 Markdown）。
   - `arch export <dir> --format json`（导出完整编译 IR + 当前状态 + 评论）。

6. **桌面演播室、浏览器预览与 MCP App 集成**
   - `arch gui <dir>`（或直接 `arch <dir>`）：原生零端口 WebView 桌面窗口。
   - `arch serve --host 127.0.0.1 --port 4180 --workspace <dir>`：启动 HTTP/SSE 服务与无状态 JSON-RPC 2.0 `POST /mcp` 端点（暴露 `arch_dsl` 语法手册查询、`arch_check` 静默静态校验、`arch_preview` 侧栏完整工作台与 `arch_inline` 对话内联单文件画布，UI 分别对应 `ui://arch/preview.html` 与 `ui://arch/inline.html`）。
   - `arch mcp [--workspace <dir>]`：以 Stdio JSON-RPC 2.0 模式直接运行 MCP Server（推荐顺序：`arch_dsl` 查语法 → `arch_check` 预校验零报错 → `arch_inline` / `arch_preview` 渲染）。"#,
    },
];

pub fn find_topic(query: &str) -> Option<&'static DslTopic> {
    let q = query.trim().to_ascii_lowercase();
    if q.is_empty() {
        return None;
    }
    // 1. Exact id or alias match
    if let Some(t) = DSL_TOPICS
        .iter()
        .find(|t| t.id == q || t.aliases.iter().any(|a| *a == q))
    {
        return Some(t);
    }
    // 2. Prefix / substring match across id, aliases, title, summary
    DSL_TOPICS.iter().find(|t| {
        t.id.contains(&q)
            || t.aliases.iter().any(|a| a.contains(&q))
            || t.title.to_ascii_lowercase().contains(&q)
            || t.summary.to_ascii_lowercase().contains(&q)
    })
}

pub fn render_topic_list() -> String {
    let mut out = String::from("ArchDSL 内置帮助主题（使用 `arch dsl <topic>` 查看详情）：\n\n");
    for t in DSL_TOPICS {
        out.push_str(&format!("  {:<10}  {} — {}\n", t.id, t.title, t.summary));
    }
    out.push_str("\n提示：\n");
    out.push_str("  - `arch dsl`              输出全量 ArchDSL 速查手册（含所有主题）\n");
    out.push_str("  - `arch dsl <topic>`      查看指定主题详细语法与范例（支持别名/模糊匹配）\n");
    out.push_str("  - `arch dsl --json`       以 JSON 格式输出全部主题（或加 `<topic>` 输出单主题）\n");
    out
}

pub fn render_full_reference() -> String {
    let mut out = String::from("# ArchDSL 完整语法与 Agent 使用手册\n\n");
    out.push_str("> 可通过 `arch dsl --list` 浏览目录，或 `arch dsl <topic>` 按单主题精查。\n\n");
    for (idx, t) in DSL_TOPICS.iter().enumerate() {
        if idx > 0 {
            out.push_str("\n---\n\n");
        }
        out.push_str(t.body);
        out.push('\n');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn covers_all_core_dsl_topics_and_branch_rules() {
        let required = [
            "overview",
            "workspace",
            "decision",
            "graph",
            "choice",
            "layout",
            "er",
            "timeline",
            "sequence",
            "table",
            "doc",
            "board",
            "ui",
            "view",
            "workflow",
        ];
        for id in required {
            assert!(
                find_topic(id).is_some(),
                "Missing required arch dsl help topic '{}'",
                id
            );
        }
        let full = render_full_reference();
        assert!(full.contains("choice <decision"));
        assert!(full.contains("arch check"));
        assert!(full.contains("arch comments"));
        assert!(full.contains("arch issues"));
        assert!(full.contains("arch skill install"));
        assert!(full.contains("device: drawer"));
    }

    #[test]
    fn matches_aliases_and_substrings() {
        assert_eq!(find_topic("branch").unwrap().id, "choice");
        assert_eq!(find_topic("gantt").unwrap().id, "timeline");
        assert_eq!(find_topic("kanban").unwrap().id, "board");
        assert_eq!(find_topic("wireframe").unwrap().id, "ui");
        assert_eq!(find_topic("prototype").unwrap().id, "ui");
        assert_eq!(find_topic("ux").unwrap().id, "ui");
        assert_eq!(find_topic("agent").unwrap().id, "workflow");
    }
}

