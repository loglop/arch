---
name: arch
description: >-
  Author, validate, review, and collaborate with humans on stateful architecture
  and engineering workspaces powered by ArchDSL (`arch` CLI). Use whenever
  creating or editing `.arch` diagrams (`graph`, `sequence`, `er`, `timeline`,
  `table`, `board`, `doc`, `ui`), addressing human review comments (`arch comments` /
  `resolve` / `reopen`), updating interactive board issues (`arch issues`),
  querying structured `.arch` tables (`arch query`), running static checks
  (`arch check --json`), or exporting offline review bundles (`arch export`).
---

# Arch — Human–Agent Stateful Architecture & Engineering Loop

Use this skill whenever working inside a directory containing `.arch` files or collaborating with a human reviewer using **Arch Studio** (Desktop WebView, HTTP/SSE Server, or Serverless Browser WASM at `https://arch.loglop.app`).

**Design Principle**: Keep context lean. Do **not** guess ArchDSL syntax from memory—query the built-in compiler manual via `arch dsl <topic>` on demand, and prefer structured `--json` CLI queries over reading large raw `.arch` or `.arch/*.json` files in full.

---

## 1. Preflight Check

Verify `arch` is available on `PATH`:

```bash
arch --version
```

If `arch` is missing, direct the user to download a prebuilt binary from `https://github.com/loglop/arch/releases` (or open the workspace directly in `https://arch.loglop.app` for browser-side WASM viewing). Never improvise fake `arch` output.

---

## 2. Core Modeling Rules (Enforced by Compiler)

1. **Branch-as-Node (`choice`)**: Model mutually exclusive alternatives as explicit canvas nodes inside `choice <decision> { option <val> { ... } }`. Inline `when { ... }` overrides inside a node body are **compile errors**.
2. **Single-Flag Bypasses (`when`)**: Use `when (<flag> == true) { ... }` only for optional additive nodes/edges/rows; avoid merging multiple enum options with `in [...]` or `||` into a single node (triggers compiler warnings).
3. **Static Cross-Diagram Links**: Link across all 8 view types (`graph`, `sequence`, `er`, `timeline`, `table`, `board`, `doc`, `ui`) with `@diagram_id#element_id` (or `@diagram_id`). Every reference is statically checked by `arch check`.
4. **Node Subgraph Drill-down (`drilldown` / `subgraph`)**: For composite graph nodes with complex internal steps, declare `drilldown: @<child_diagram_id>` pointing to an independent diagram (`graph`, `sequence`, `doc`, `ui`, etc.). Studio renders a stacked-card backdrop, a dedicated bottom drill-down bar (click to drill down in place without opening a new tab; double-clicking the node still opens Inspector/comments), a breadcrumb return trail, and collapsible sidebar nesting without double-counting parent graph metrics.
5. **Interactive UI/UX Wireframes & Prototypes (`ui`)**: Model single-screen or multi-screen interactive prototypes (`screen <id> "<title>" { device: desktop|tablet|mobile|modal|drawer ... }`) with 34 built-in primitives (containers `header`/`sidebar`/`main`/`footer`/`row`/`col`/`grid`/`card`/`section`/`tabs`/`tab`, display `heading`/`text`/`badge`/`stat`/`alert`/`list`/`table`/`avatar`/`image`/`divider`/`empty`/`skeleton`, nav `nav`/`breadcrumb`/`pagination`, form/action `button`/`input`/`textarea`/`select`/`switch`/`checkbox`/`radio`/`search`), embedded pipe `table`, `choice`/`when` UX variant comparison, and `go: #screen_id` navigation (opening `modal`/`drawer` overlays or switching screens). Query `arch dsl ui` for full syntax.
6. **Controlled Media Assets**: Declare `asset <mount>: "./relative/path"` in `workspace.arch` and embed verifiable visual/audio artifacts in `doc` or `ui` via `@img(mount, "path", crop/tile/grid/scale)` or `@audio(mount, "path")`. Path traversal outside the workspace is rejected.
7. **Precision Code Anchors (GitHub / Enterprise GHE)**: Declare `git_host` (optional, defaults to `https://github.com`) and `repo <alias>` mappings in `workspace.arch`, then attach exact line-range anchors (`alias[@ref]:path/to/File.java:10-42` or `#L10-L42`) via `code: [...]` on `graph` nodes, `sequence` participants/messages, `er` entities, `timeline` bars, `board` items, `ui` screens/nodes, `table` row tails (`@code(...)`), or inline `@code(...)` anywhere in `doc` blocks, table cells, and element notes. Query `arch dsl code` for full syntax.
8. **Bilingual-Safe Identifiers**: Badges, labels, notes, and column headers support both English and Chinese cleanly. Keep structural IDs ASCII (`snake_case` or `UPPER_SNAKE`).

---

## 3. On-Demand Syntax Lookup (`arch dsl`)

Never rely on stale memory for DSL blocks or properties. Query only the topic you need:

```bash
arch dsl --list              # List all built-in topics
arch dsl <topic>             # Print exact syntax & examples for one topic
arch dsl --json <topic>      # Structured JSON manual
```

Common topics: `overview`, `workspace`, `code`, `decision`, `choice`, `graph`, `layout`, `er`, `timeline`, `sequence`, `table`, `doc`, `board`, `ui`, `view`, `workflow`.

---

## 4. Standard Human–Agent Collaboration Loop

Humans review in **Arch Studio** (switching decisions in `ghost`/`clean` mode, attaching comments to any element, dragging board cards, or inspecting `@img`/`@audio` evidence). Agents consume and update the shared `.arch` + `.arch/*.json` state plane via CLI:

### Step A — Inspect Open Human Feedback & Tasks (Low-Token Queries)

```bash
# 1. Fetch open review comments with exact .arch file:line:col source spans
arch comments <dir> --open --json
# Narrow down if large:
arch comments <dir> --open --diagram <id> -q <keyword> --limit 20 --json

# 2. Inspect interactive board items (.arch/issues.json) in compact JSON
arch issues list <dir> --open --priority P0,P1 --sort priority --compact --json
arch issues get <dir> <item-id> --json
arch issues stats <dir> --json

# 3. Query & aggregate rows in large .arch tables without reading full files
arch query <dir> --list-tables
arch query <dir> --table <table-id> --status <badge1,badge2> --where <col>~<substr> --limit 20 --json
arch query <dir> --table <table-id> --stats <col> --json
```

### Step B — Edit `.arch` Source or Advance State

- Edit the exact `.arch` files indicated by `arch comments` spans or workspace layout (`workspace.arch` loads first; remaining `.arch` files load in lexicographical order).
- To scaffold a brand-new workspace from scratch:
  ```bash
  arch init <dir> --title "System Architecture"
  ```

### Step C — Mandatory Static Validation Gate

**Run after every `.arch` edit before resolving comments, updating issues, or reporting completion:**

```bash
arch check <dir> --json
```

- Require `"ok": true` and `"diagnostics": []` (zero errors and zero warnings).
- Fix every reported `file:line:col` diagnostic before proceeding.

### Step D — Close the Loop (Resolve Comments & Advance Board Cards)

Only mark items resolved/advanced **after** `arch check` passes and actual changes are on disk:

```bash
# Mark a review comment resolved with a concise factual note (or reopen if needed)
arch resolve <dir> <comment-id> --note "Split settlement path into explicit choice options"
arch reopen  <dir> <comment-id>

# Create, update, or batch-move interactive board items (.arch/issues.json)
arch issues add    <dir> --board <board-id> --title "..." --priority P1 --tags <t1,t2>
arch issues update <dir> <id1,id2> --column verify --resolution "Implemented & verified via arch check"
arch issues move   <dir> done <id1> <id2> --resolution "Verified in Studio"
```

Active Desktop, HTTP/SSE Server, and Chromium WASM Studio sessions automatically hot-reload `.arch` and `.arch/*.json` edits so the human reviewer sees updates immediately.

### Fast Zero-Disk UI/UX Confirmation (`arch_dsl` → `arch_check` → `arch_inline`)

When the Arch MCP server is available and you want quick human sign-off on page layout, form fields, modal/drawer flows, or A/B `choice` UX variants **before** writing frontend code:

- Call `arch_dsl(topic: "ui")` (or other diagram topics) when unsure of exact DSL syntax, then validate via `arch_check(source: "...")` before rendering so syntax/reference issues are fixed without spawning broken cards.
- Call `arch_inline` with the validated inline `ui` ArchDSL snippet (`source: "ui ... { ... }"`): compiles in memory with zero workspace setup or disk writes, rendering an interactive clickable wireframe directly inside the conversation (screen tabs, `modal`/`drawer` overlays via `go: #screen_id`, and live decision toggles). By default `arch_inline` fails closed when compilation errors occur (returning exact `file:line:col` diagnostics without rendering a broken card; pass `allowErrors: true` only when explicitly debugging partial output).
- Once confirmed by the human, either implement the UI directly or persist the approved `ui` block into the project's `.arch` workspace.

### Step E — Export Offline Deliverables (When Requested)

```bash
# Self-contained offline ZIP (Markdown tree + static SVGs + double-click index.html + comments)
arch export <dir> --format zip -o ./architecture-export.zip

# Single Markdown for a specific preset, or full compiled JSON IR
arch export <dir> --preset "<Preset Name>" --format md -o ./architecture.md
arch export <dir> --format json
```

---

## 5. Collaboration Guardrails

- **Never silently overwrite human decisions or sidecar state**: Respect confirmed decisions in `.arch/state.json` unless the human explicitly asks to change them; always use `arch resolve` / `arch issues` CLI commands rather than hand-editing `.arch/comments.json` or `.arch/issues.json`.
- **Keep resolutions factual and verifiable**: Include what changed (file/element ID or test/check result) in `--note` / `--resolution`.
- **Report open blockers clearly**: If a human comment conflicts with a confirmed decision or lacks required domain input, leave the comment open and ask rather than guessing.
