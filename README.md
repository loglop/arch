# Arch — Stateful Architecture & Human–Agent Collaboration Studio

**English** | [简体中文](./README.zh-CN.md)

[![CI](https://github.com/loglop/arch/actions/workflows/ci.yml/badge.svg)](https://github.com/loglop/arch/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/loglop/arch)](https://github.com/loglop/arch/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

**Arch** is a stateful architecture and human–agent collaboration studio powered by **ArchDSL** — a plain-text modeling language compiled in Rust. Compare mutually exclusive architecture branches live across 8 linked views (including interactive `ui` wireframes), run a bidirectional human–agent review/kanban/verification loop over plain-text files + structured JSON sidecars or MCP Apps, install the built-in cross-agent `SKILL.md` in one command, and export zero-dependency offline Markdown + SVG + HTML bundles.

- **Live Browser Studio (Zero Backend / WASM)**: [https://arch.loglop.app](https://arch.loglop.app)
- **Product Homepage & Skill Download**: [https://arch.loglop.org](https://arch.loglop.org)
- **Agent Skill (Single Source of Truth)**: [`skills/arch/SKILL.md`](./skills/arch/SKILL.md)
- **Releases**: [GitHub Releases (`v0.3.0`)](https://github.com/loglop/arch/releases) · [Changelog](./CHANGELOG.md)

---

## Why Arch?

Traditional diagram tools freeze one static snapshot per drawing—and leave AI coding agents blind to review feedback, open issues, and evolving decisions. Arch unifies **two complementary workflows** on one plain-text single source of truth:

### 1. Live Stateful Branch Sandbox
- **Branch-as-Node (`choice`)**: Mutually exclusive alternatives are declared as explicit canvas nodes inside `choice <decision> { option <val> { ... } }`. Compare every candidate branch side-by-side in `ghost` mode or collapse to the decided path in `clean` mode.
- **8 Linked View Types**: Author `graph`, `sequence`, `er`, `timeline` (time & `stages` axes), `table`, `board` (interactive issue tracking), `doc` (with reactive `chart` / `status_summary` / `parity_overview` and controlled inline `@img` / `@audio` previews), and `ui` (interactive multi-screen wireframes & `modal`/`drawer` prototypes with 34 primitives and `choice`/`when` UX variants) in modular `.arch` files, cross-referenced via `@diagram#element` with static compiler checks.
- **Keyboard-First Studio Workbench**: Navigate views, decisions, and actions instantly with the `Cmd/Ctrl+K` Command Palette and unified keyboard shortcuts (`?` to open the shortcuts reference).
- **Zero-Dependency Offline Exports**: Export the decided state as a structured GitHub Flavored Markdown tree, static SVGs (with automatic pure-GFM fallback), and a double-click offline `index.html` reader inside a single ZIP.

### 2. Bidirectional Human–Agent Collaboration Plane
- **Visual Human Decisions ↔ Low-Token Agent CLI**: Humans switch decisions (`.arch/state.json`), anchor review comments to any node/edge/row/block (`.arch/comments.json`), drag or create board cards (`.arch/issues.json`), and inspect `@img`/`@audio` evidence in Studio. Agents consume only what they need via `arch comments --open --json` (exact `file:line:col` spans), `arch issues list --open --compact --json`, and `arch query --where ... --stats --json`, then validate edits with `arch check --json` while Studio hot-reloads live.
- **Built-in Agent Skill & One-Click Studio Handoff**: Ship [`skills/arch/SKILL.md`](./skills/arch/SKILL.md) across AGY, Claude Code, Codex, and Cursor via `arch skill install` (or download `SKILL.md` / `arch-skill.zip` directly from Studio or [arch.loglop.org](https://arch.loglop.org)). Click **Agent → Copy Agent Handoff Prompt** in Studio to copy a concise snapshot of open comments, top-priority board items, and exact CLI commands ready to paste into any coding agent.

---

## Four Ways to Run Arch

| Mode | Command / Entry | Highlights |
| --- | --- | --- |
| **1. Serverless Browser Studio (WASM)** | [https://arch.loglop.app](https://arch.loglop.app) | Runs `arch-wasm` entirely in browser memory (zero uploads, zero browser storage cache). Explore the built-in showcase, drag-and-drop or open local `.arch` folders directly (full read/write on Chromium; read-only with `comments.json` load/drop/export on Safari & Firefox). |
| **2. Native Desktop WebView GUI** | `arch` or `arch gui ./my-arch` | Zero-port native desktop window (macOS & Windows) backed by Rust + WebView with live filesystem watching. |
| **3. Self-Contained HTTP / SSE + MCP Server** | `arch serve --host 127.0.0.1 --port 4180 --workspace ./my-arch` | Single binary with embedded Studio & MCP App assets, SSE hot reload, built-in folder browser, `POST /mcp` JSON-RPC endpoint, and `--unix-socket` (or `ARCH_UNIX_SOCKET`) support for reverse proxies. |
| **4. Agent CLI & Stdio MCP Server** | `arch mcp`, `arch skill`, `arch dsl`, `arch check`, `arch comments`, `arch resolve`, `arch reopen`, `arch issues`, `arch query`, `arch export`, `arch init` | Self-documented CLI + native MCP Apps server (`arch_preview`, `arch_inline`, `arch_dsl`, `arch_check`), built-in Skill installer, JSON output, multi-condition filters/stats, and validated batch updates for CI gates and AI agent loops. |

---

## ArchDSL at a Glance

Explore the full multi-file reference project in [`examples/order-platform-showcase/`](./examples/order-platform-showcase/).

```arch
workspace "Order & Fulfillment Platform" {
  theme: light
  badge Reuse   { color: green, weight: 0 }
  badge Tweak   { color: amber, weight: 1 }
  badge NewWork { color: red,   weight: 3 }
}

decision payment_mode "Payment Settlement" {
  status: pending
  default: unified
  options {
    unified "Unified Acquiring Gateway"
    split   "Multi-Party Split Settlement"
  }
}

graph checkout_flow "Core Checkout Path" {
  group P1 "Settlement" {
    N_ORD "Order Service" [Tweak]
    choice payment_mode {
      option unified {
        N_PAY_UNI "Unified Gateway" [Reuse]
        N_ORD ==> N_PAY_UNI
      }
      option split {
        N_PAY_SPLIT "Split Ledger Service" [NewWork]
        N_ORD ==> N_PAY_SPLIT
      }
    }
  }
}
```

Run `arch dsl --list` or `arch dsl <topic>` (e.g. `arch dsl choice`, `arch dsl layout`, `arch dsl workflow`) to read the complete built-in syntax manual from any terminal.

---

## Install

### Download Prebuilt Releases (`v0.3.0`)

Download the archive for your platform from [GitHub Releases](https://github.com/loglop/arch/releases/tag/v0.3.0) and verify with `SHA256SUMS.txt`:

- **macOS (Apple Silicon)**: `arch-v0.3.0-aarch64-apple-darwin.tar.gz` (Desktop GUI + Server + MCP + CLI)
- **macOS (Intel)**: `arch-v0.3.0-x86_64-apple-darwin.tar.gz` (Desktop GUI + Server + MCP + CLI)
- **Windows (x64)**: `arch-v0.3.0-x86_64-pc-windows-msvc.zip` (WebView2 GUI + Server + MCP + CLI)
- **Linux (x64 static musl)**: `arch-v0.3.0-x86_64-unknown-linux-musl.tar.gz` (Headless Server + MCP + CLI)
- **Self-Hosted Static Web Bundle**: `arch-v0.3.0-web-standalone.tar.gz` (Serverless WASM Studio)
- **Cross-Agent Skill Bundle**: `arch-v0.3.0-skill.zip` (`arch/SKILL.md` for AGY, Claude Code, Codex, Cursor)

### Build from Source

Prerequisites: Rust (edition 2024 / 1.89+), Node.js 20+, and `wasm-pack` (only needed for the standalone WASM bundle).

```bash
# 1. Build embedded Studio & MCP App web UI assets
npm --prefix ui ci
npm --prefix ui run build
npm --prefix ui run build:mcp

# 2. Build the single binary (GUI + Server + MCP + CLI)
cargo build --release --bin arch

# Optional: headless Linux server + CLI only (no WebView system libraries)
cargo build --release --bin arch --no-default-features --features server

# Optional: build standalone browser WASM studio into dist/web-standalone/
rustup target add wasm32-unknown-unknown
wasm-pack build crates/arch-wasm --target web --out-dir ../../ui/src/wasm-pkg
npm --prefix ui run build:standalone
```

---

## Human–Agent Collaboration Loop & Skill Install

AI coding agents without access to Arch's source code can onboard and collaborate end-to-end using the built-in Skill and CLI:

```bash
# 0. Install the cross-agent Skill (supports --target agents|claude|cursor|codex, --global)
arch skill install
# Or export SKILL.md / arch-skill.zip for sharing
arch skill export --format zip -o ./arch-skill.zip

# 1. Query ArchDSL syntax on demand (zero memorized syntax drift)
arch dsl --list
arch dsl choice

# 2. Initialize or statically validate a workspace (exits non-zero on errors)
arch init ./my-spec --title "Order Architecture"
arch check ./examples/order-platform-showcase --json

# 3. Inspect open review comments (exact file:line:col spans), board items, or table rows
arch comments ./my-spec --open --json
arch issues list ./my-spec --open --priority P0,P1 --compact --json
arch query ./my-spec --table task_catalog --status 新开发,微调 --stats 状态 --json

# 4. After editing .arch and passing `arch check`, resolve/reopen comments & advance board cards
arch resolve ./my-spec <comment-id> --note "Split settlement branches into choice options"
arch reopen  ./my-spec <comment-id>
arch issues update ./my-spec ISS-001 --column verify --resolution "Added idempotency key"

# 5. Export offline ZIP bundle (Markdown tree + static SVGs + offline index.html)
arch export ./my-spec --format zip -o ./architecture-export.zip
```

---

## Workspace Architecture

- `crates/arch-ir` — Core IR structs, conditional expression evaluator, and starter workspace templates
- `crates/arch-compiler` — Lexer, recursive-descent parser, and static validator (`fs` feature-gated for WASM)
- `crates/arch-runtime` — Sidecar state/comments store, metric engine, and Markdown / SVG / HTML / ZIP exporter
- `crates/arch-wasm` — `wasm-bindgen` compiler and exporter compiled to `wasm32-unknown-unknown`
- `crates/arch-assets` — `rust-embed` static web asset loader
- `crates/arch-app` — Transport-agnostic API dispatcher, MCP Server & MCP Apps handlers (`arch_preview`, `arch_inline`, `arch_dsl`, `arch_check`), filesystem watcher, and read-only folder browser
- `crates/arch-desktop` — Zero-port native WebView desktop shell (`tao` + `wry`)
- `crates/arch-cli` — Unified `arch` binary (`gui`, `serve`, `mcp`, `dsl`, `skill`, `check`, `comments`, `resolve`, `reopen`, `issues`, `query`, `export`, `init`)
- `skills/arch/SKILL.md` — Single-source cross-agent Skill embedded into CLI, Studio UI, and web distribution
- `ui/` — React + TypeScript + Vite Studio frontend with bilingual EN/ZH auto-detection, light/dark themes, Agent handoff, and Skill download

---

## License

Released under the [MIT License](./LICENSE). Copyright (c) 2026 Loglop.
