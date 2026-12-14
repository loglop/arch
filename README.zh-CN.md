# Arch — 有状态架构与人机协作演播室

[English](./README.md) | **简体中文**

[![CI](https://github.com/loglop/arch/actions/workflows/ci.yml/badge.svg)](https://github.com/loglop/arch/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/loglop/arch)](https://github.com/loglop/arch/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

**Arch** 是一套以 **ArchDSL** 为核心、基于 Rust 编译的**有状态架构与人机协作演播室**。你可以用纯文本描述包含互斥技术分支的架构方案并在 8 类互链视图（含交互式 `ui` 线框原型）间实时推演，也能依托纯文本 `.arch` + 结构化 JSON 侧车或原生 MCP Apps 跑通「人类可视化评审/拍板/提单 ↔ AI Agent 低 Token 读写与静态校验」双向闭环，一行命令安装跨 Agent 通用 `SKILL.md`，并一键导出零依赖离线 Markdown + SVG + HTML 项目包。

- **在线无服务演播室（纯前端 WASM）**：[https://arch.loglop.app](https://arch.loglop.app)
- **产品官网与 Skill 下载**：[https://arch.loglop.org](https://arch.loglop.org)
- **通用 Agent Skill（单一真相源）**：[`skills/arch/SKILL.md`](./skills/arch/SKILL.md)
- **预编译发布包**：[GitHub Releases (`v0.3.0`)](https://github.com/loglop/arch/releases) · [更新日志 (CHANGELOG)](./CHANGELOG.md)

---

## 核心特性（双支柱架构）

传统画图工具每次只能冻结一种静态画法，同时也让 AI 编程 Agent 无法结构化消费评审批注、看板任务与动态决策。Arch 在同一份纯文本单一真相源上打通了**两大互补能力**：

### 1. 实时有状态分支演播室
- **Branch-as-Node 显式分支建模（`choice`）**：互斥分支通过 `choice <decision> { option <val> { ... } }` 声明为画布上的独立节点。评审时可在对比态（`ghost`）同屏比较所有候选方案，或在终态（`clean`）一键收敛到最终选型。
- **8 类互链视图**：支持 `graph`（架构/拓扑图）、`sequence`（时序图）、`er`（实体关系图）、`timeline`（跑批与 `stages` 阶段路线图）、`table`（联动对照表）、`board`（交互式任务/缺陷看板）、`doc`（说明文档、动态 `chart` / `status_summary` / `parity_overview` 图表与受控 `@img` / `@audio` 内联预览）以及 `ui`（交互式多屏线框原型，内置 34 原语、`modal`/`drawer` 跳转与 `choice`/`when` 交互方案对比），跨图统一使用 `@diagram#element` 引用并由编译器静态校验。
- **键盘优先演播室体验**：内置 `Cmd/Ctrl+K` 命令面板与全站统一快捷键（按 `?` 查看快捷键清单），单键或模糊检索即可秒切视图、决策与高频动作。
- **零依赖离线打包导出**：一键导出与侧栏大纲一致的标准 GFM Markdown 文件树、静态矢量 SVG（自动降级纯 GFM）以及双击即开的零依赖离线 `index.html` 浏览壳。

### 2. 双向人机协作状态面
- **人类视觉拍板 ↔ Agent 低 Token CLI**：人类在演播室里锁定决策（`.arch/state.json`）、对任意节点/连线/表格行/文档块挂源码锚点评论（`.arch/comments.json`）、在看板拖拽流转或从表格行一键提单（`.arch/issues.json`）、并用 `@img`/`@audio` 核验交付物；AI Agent 通过 `arch comments --open --json`（精准 `file:line:col`）、`arch issues list --open --compact --json`、`arch query --where ... --stats --json` 精准读写，改完跑 `arch check --json` 门禁，演播室画布同步实时热刷新。
- **内置跨 Agent Skill 与演播室一键交接**：内置 [`skills/arch/SKILL.md`](./skills/arch/SKILL.md) 支持 AGY、Claude Code、Codex 与 Cursor，一行 `arch skill install` 离线安装，亦可在 Studio 顶栏 **Agent** 菜单或 [arch.loglop.org](https://arch.loglop.org) 直接下载 `SKILL.md` / `arch-skill.zip`，或点击 **一键复制交接给 Agent** 将当前未解评论、高优看板待办与标准 CLI 指令打包复制给任意编程 Agent。

---

## 四种运行模式

| 运行模式 | 启动方式 / 入口 | 适用场景 |
| --- | --- | --- |
| **1. 无服务纯前端演播室（WASM）** | [https://arch.loglop.app](https://arch.loglop.app) | 在浏览器纯内存中运行 `arch-wasm`（绝不上传、不写本地缓存）。支持内置电商架构示例与拖拽/选择本机 `.arch` 目录（Chromium 支持完整读写；Safari / Firefox 支持只读浏览及 `comments.json` 载入/拖放/导出）。 |
| **2. 原生桌面 WebView 客户端** | `arch` 或 `arch gui ./my-arch` | 零端口原生桌面应用（macOS / Windows），Rust 进程内嵌 WebView 并实时监听本地文件变更。 |
| **3. 单二进制 HTTP / SSE + MCP 服务端** | `arch serve --host 127.0.0.1 --port 4180 --workspace ./my-arch` | 单文件内嵌 Studio 与 MCP App 静态资源，支持 SSE 热更新、应用内目录浏览器、`POST /mcp` JSON-RPC 接口以及 `--unix-socket` / `ARCH_UNIX_SOCKET` 反向代理接入。 |
| **4. Agent CLI 与 Stdio MCP 服务端** | `arch mcp` / `skill` / `dsl` / `check` / `comments` / `resolve` / `reopen` / `issues` / `query` / `export` / `init` | 内置原生 MCP Apps 服务（`arch_preview`、`arch_inline`、`arch_dsl`、`arch_check`）、跨 Agent Skill 安装器与语法手册、低 Token `--json` 查询与批量校验更新。 |

---

## ArchDSL 语法速览

完整多文件全功能范例请参考 [`examples/order-platform-showcase/`](./examples/order-platform-showcase/)。

```arch
workspace "订单与履约平台架构演进" {
  theme: light
  badge 复用   { color: green, weight: 0 }
  badge 微调   { color: amber, weight: 1 }
  badge 新开发 { color: red,   weight: 3 }
}

decision payment_mode "支付清算模式" {
  status: pending
  default: unified
  options {
    unified "统一收单网关（推荐）"
    split   "多主体分账清算"
  }
}

graph checkout_flow "核心履约路径" {
  group P1 "支付与清算" {
    N_ORD "订单主服务" [微调]
    choice payment_mode {
      option unified {
        N_PAY_UNI "统一收单网关" [复用]
        N_ORD ==> N_PAY_UNI
      }
      option split {
        N_PAY_SPLIT "多主体分账账本" [新开发]
        N_ORD ==> N_PAY_SPLIT
      }
    }
  }
}
```

无需翻阅源码，随时在终端运行 `arch dsl --list` 或 `arch dsl <topic>`（如 `arch dsl choice`、`arch dsl layout`、`arch dsl workflow`）即可查阅全部内置语法说明。

---

## 安装与构建

### 下载预编译发布包（`v0.3.0`）

前往 [GitHub Releases](https://github.com/loglop/arch/releases/tag/v0.3.0) 下载对应平台产物，并可用 `SHA256SUMS.txt` 校验完整性：

- **macOS (Apple Silicon)**：`arch-v0.3.0-aarch64-apple-darwin.tar.gz`（桌面 GUI + Web/MCP 服务端 + CLI）
- **macOS (Intel)**：`arch-v0.3.0-x86_64-apple-darwin.tar.gz`（桌面 GUI + Web/MCP 服务端 + CLI）
- **Windows (x64)**：`arch-v0.3.0-x86_64-pc-windows-msvc.zip`（WebView2 GUI + Web/MCP 服务端 + CLI）
- **Linux (x64 静态 musl)**：`arch-v0.3.0-x86_64-unknown-linux-musl.tar.gz`（无头 Web/MCP 服务端 + CLI）
- **纯前端自托管静态包**：`arch-v0.3.0-web-standalone.tar.gz`（无服务 WASM 演播室）
- **跨 Agent 技能压缩包**：`arch-v0.3.0-skill.zip`（含 `arch/SKILL.md`，适配 AGY / Claude Code / Codex / Cursor）

### 从源码构建

环境要求：Rust（edition 2024 / 1.89+）、Node.js 20+；如需构建纯前端 WASM 包，额外需要 `wasm-pack`。

```bash
# 1. 构建内嵌 Studio 与 MCP App 前端静态资源
npm --prefix ui ci
npm --prefix ui run build
npm --prefix ui run build:mcp

# 2. 构建完整单二进制（桌面 GUI + HTTP/SSE/MCP 服务端 + CLI）
cargo build --release --bin arch

# 可选：构建无头 Linux 服务端 + CLI（不依赖桌面 WebView 系统库）
cargo build --release --bin arch --no-default-features --features server

# 可选：构建纯前端无服务 WASM 产物至 dist/web-standalone/
rustup target add wasm32-unknown-unknown
wasm-pack build crates/arch-wasm --target web --out-dir ../../ui/src/wasm-pkg
npm --prefix ui run build:standalone
```

---

## 人机协作闭环与 Agent Skill 安装

外部业务仓的 AI Agent 无需 `arch` 源码上下文，直接安装内置 Skill 即可按低 Token 闭环协作：

```bash
# 0. 安装跨 Agent 通用 Skill（支持 --target agents|claude|cursor|codex 与 --global）
arch skill install
# 或导出单文件 SKILL.md / 压缩包 arch-skill.zip 供团队分发
arch skill export --format zip -o ./arch-skill.zip

# 1. 按需查阅内置 ArchDSL 语法（避免凭记忆漂移）
arch dsl --list
arch dsl choice

# 2. 初始化或校验工作区（存在语法/跨图引用错误时返回非零退出码）
arch init ./my-spec --title "订单系统演进"
arch check ./examples/order-platform-showcase --json

# 3. 低 Token 拉取待处理评审评论（含 file:line:col）、看板高优待办与表格统计
arch comments ./my-spec --open --json
arch issues list ./my-spec --open --priority P0,P1 --compact --json
arch query ./my-spec --table task_catalog --status 新开发,微调 --stats 状态 --json

# 4. 改完 .arch 并通过 check 后消评 / 打回重开 / 推进看板状态（演播室自动热刷新）
arch resolve ./my-spec <comment-id> --note "已拆分为独立 choice 分支节点"
arch reopen  ./my-spec <comment-id>
arch issues update ./my-spec ISS-001 --column verify --resolution "已补齐清分子单幂等键"

# 5. 导出离线 ZIP 项目包（Markdown 目录树 + 静态 SVG + 离线 index.html）
arch export ./my-spec --format zip -o ./architecture-export.zip
```

---

## 仓库结构

- `crates/arch-ir` — 核心 IR 数据结构、条件表达式求值器与起步模板定义
- `crates/arch-compiler` — 词法分析器、递归下降解析器与静态校验门禁（`fs` feature 可裁剪以适配 WASM）
- `crates/arch-runtime` — 决策/评论侧车存储、实时指标计算与 Markdown / SVG / HTML / ZIP 导出引擎
- `crates/arch-wasm` — 编译至 `wasm32-unknown-unknown` 的 `wasm-bindgen` 浏览器编译与导出引擎
- `crates/arch-assets` — `rust-embed` 内嵌静态前端资源加载层
- `crates/arch-app` — 传输无关的 API 分发器、MCP Server 与 MCP Apps 处理器（`arch_preview`、`arch_inline`、`arch_dsl`、`arch_check`）、文件系统监听器与只读目录浏览器
- `crates/arch-desktop` — 零端口原生 WebView 桌面外壳（`tao` + `wry`）
- `crates/arch-cli` — 统一 `arch` 可执行入口（`gui` / `serve` / `mcp` / `dsl` / `skill` / `check` / `comments` / `resolve` / `reopen` / `issues` / `query` / `export` / `init`）
- `skills/arch/SKILL.md` — 单一真相源跨 Agent 技能文档（内嵌于 CLI、Studio UI 与官网分发）
- `ui/` — React + TypeScript + Vite 演播室前端（支持中英双语、浅暗主题、一键交接 Agent 与 Skill 下载）

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。Copyright (c) 2026 Loglop.
