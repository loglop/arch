# Arch — 有状态架构演播室

[English](./README.md) | **简体中文**

[![CI](https://github.com/loglop/arch/actions/workflows/ci.yml/badge.svg)](https://github.com/loglop/arch/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/loglop/arch)](https://github.com/loglop/arch/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

**Arch** 是一套以 **ArchDSL** 为核心、基于 Rust 编译的**有状态架构演播室**。你可以用纯文本描述包含互斥技术分支的架构方案，在评审会上实时切换决策项与预设组合，沉淀带源码行号锚点的评审评论供 AI Agent 闭环改图，并一键导出零依赖离线 Markdown + SVG + HTML 项目包。

- **在线无服务演播室（纯前端 WASM）**：[https://arch.loglop.app](https://arch.loglop.app)
- **产品官网**：[https://arch.loglop.org](https://arch.loglop.org)
- **预编译发布包**：[GitHub Releases (`v0.1.2`)](https://github.com/loglop/arch/releases) · [更新日志 (CHANGELOG)](./CHANGELOG.md)

---

## 核心特性

传统画图工具每次只能冻结一种静态画法。在真实架构评审中，团队往往要并行权衡多个互斥方案（统一收单 vs 多主体分账、数据库查询 vs Elasticsearch 检索、审计事件流开关等），并让架构图、ER 模型、跑批时间轴、工量对比图与清册表始终保持单一真相源一致。

- **Branch-as-Node 显式分支建模（`choice`）**：互斥分支通过 `choice <decision> { option <val> { ... } }` 声明为画布上的独立节点。评审时可在对比态（`ghost`）同屏比较所有候选方案，或在终态（`clean`）一键收敛到最终选型。
- **7 类互链视图**：支持 `graph`（架构/拓扑图）、`sequence`（时序图）、`er`（实体关系图）、`timeline`（跑批与 `stages` 阶段路线图）、`table`（联动对照表）、`board`（交互式任务/缺陷看板）与 `doc`（说明文档、动态 `chart` / `status_summary` / `parity_overview` 图表与受控 `@img` / `@audio` 内联预览），跨图统一使用 `@diagram#element` 引用并由编译器静态校验。
- **零依赖离线打包导出**：一键导出与侧栏大纲一致的标准 GFM Markdown 文件树、静态矢量 SVG（自动降级纯 GFM）以及双击即开的零依赖离线 `index.html` 浏览壳。
- **Agent 原生改图闭环**：评审评论记录在 `.arch/comments.json` 中，CLI 自动回填精确的 `file:line:col` 源码定位，方便 AI 编程 Agent 读取意见、修改 `.arch`、执行 `arch check --json` 静态门禁并标记已解决。

---

## 四种运行模式

| 运行模式 | 启动方式 / 入口 | 适用场景 |
| --- | --- | --- |
| **1. 无服务纯前端演播室（WASM）** | [https://arch.loglop.app](https://arch.loglop.app) | 在浏览器纯内存中运行 `arch-wasm`（绝不上传、不写本地缓存）。支持内置电商架构示例与拖拽/选择本机 `.arch` 目录（Chromium 支持完整读写；Safari / Firefox 支持只读浏览及 `comments.json` 载入/拖放/导出）。 |
| **2. 原生桌面 WebView 客户端** | `arch` 或 `arch gui ./my-arch` | 零端口原生桌面应用（macOS / Windows），Rust 进程内嵌 WebView 并实时监听本地文件变更。 |
| **3. 单二进制 HTTP / SSE 服务端** | `arch serve --host 127.0.0.1 --port 4180 --workspace ./my-arch` | 单文件内嵌前端静态资源，支持 SSE 热更新、应用内目录浏览器，以及 `--unix-socket` / `ARCH_UNIX_SOCKET` 反向代理接入。 |
| **4. Agent 与 CI 命令行工具** | `arch dsl` / `check` / `comments` / `resolve` / `reopen` / `issues` / `query` / `export` / `init` | 内置完整语法文档、`--json` 结构化输出、多条件筛选统计与批量校验更新，开箱接入 CI 门禁与 AI Agent 工作流。 |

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

### 下载预编译发布包（`v0.1.2`）

前往 [GitHub Releases](https://github.com/loglop/arch/releases/tag/v0.1.2) 下载对应平台产物，并可用 `SHA256SUMS.txt` 校验完整性：

- **macOS (Apple Silicon)**：`arch-v0.1.2-aarch64-apple-darwin.tar.gz`（桌面 GUI + Web 服务端 + CLI）
- **macOS (Intel)**：`arch-v0.1.2-x86_64-apple-darwin.tar.gz`（桌面 GUI + Web 服务端 + CLI）
- **Windows (x64)**：`arch-v0.1.2-x86_64-pc-windows-msvc.zip`（WebView2 GUI + Web 服务端 + CLI）
- **Linux (x64 静态 musl)**：`arch-v0.1.2-x86_64-unknown-linux-musl.tar.gz`（无头 Web 服务端 + CLI）
- **纯前端自托管静态包**：`arch-v0.1.2-web-standalone.tar.gz`（无服务 WASM 演播室）

### 从源码构建

环境要求：Rust（edition 2024 / 1.85+）、Node.js 20+；如需构建纯前端 WASM 包，额外需要 `wasm-pack`。

```bash
# 1. 构建内嵌前端静态资源
npm --prefix ui ci
npm --prefix ui run build

# 2. 构建完整单二进制（桌面 GUI + HTTP/SSE 服务端 + CLI）
cargo build --release --bin arch

# 可选：构建无头 Linux 服务端 + CLI（不依赖桌面 WebView 系统库）
cargo build --release --bin arch --no-default-features --features server

# 可选：构建纯前端无服务 WASM 产物至 dist/web-standalone/
rustup target add wasm32-unknown-unknown
wasm-pack build crates/arch-wasm --target web --out-dir ../../ui/src/wasm-pkg
npm --prefix ui run build:standalone
```

---

## AI Agent 改图闭环

```bash
# 1. 按需查阅内置 ArchDSL 语法
arch dsl --list
arch dsl choice

# 2. 初始化或校验工作区（存在语法/跨图引用错误时返回非零退出码）
arch init ./my-spec --title "订单系统演进"
arch check ./examples/order-platform-showcase --json

# 3. 拉取待处理评审评论（附带精确 file:line:col 源码定位）
arch comments ./my-spec --open --json

# 4. 改完 .arch 并通过 check 后标记评论已解决
arch resolve ./my-spec <comment-id> --note "已拆分为独立 choice 分支节点"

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
- `crates/arch-app` — 传输无关的 API 分发器、文件系统监听器与只读目录浏览器
- `crates/arch-desktop` — 零端口原生 WebView 桌面外壳（`tao` + `wry`）
- `crates/arch-cli` — 统一 `arch` 可执行入口（`gui` / `serve` / `dsl` / `check` / `comments` / `resolve` / `reopen` / `issues` / `query` / `export` / `init`）
- `ui/` — React + TypeScript + Vite 演播室前端（支持中英双语自动检测与浅色/暗色主题切换）

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。Copyright (c) 2026 Loglop.
