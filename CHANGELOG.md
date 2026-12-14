# Changelog

All notable changes to **Arch** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.0] - 2026-12-14

### Added
- **Interactive `ui` Wireframe & Prototype View (8th Linked View)**: Added full `ui` view support across `arch-ir`, `arch-compiler`, `arch-runtime`, Studio (`UiCanvas`), MCP Apps, and CLI. Author single-screen or multi-screen interactive prototypes (`screen <id> "<title>" { device: desktop|tablet|mobile|modal|drawer ... }`) with 34 built-in primitives, embedded pipe tables, `choice`/`when` UX variant comparison, clickable `go: #screen_id` navigation (opening `modal`/`drawer` overlays or switching screens), static cross-diagram validation, Markdown/ZIP export, `arch dsl ui`, updated `skills/arch/SKILL.md`, and `examples/order-platform-showcase/05-ui-prototypes.arch` (included in the Browser WASM built-in showcase).
- **MCP Server & MCP Apps Integration (`arch mcp` & `POST /mcp`)**: Added JSON-RPC 2.0 MCP server support over both stdio (`arch mcp`) and stateless HTTP (`arch serve` `POST /mcp`), exposing four tools:
  - `arch_preview`: Compiles and opens an interactive Studio pane (`ui://arch/preview.html`) backed by `AppDispatcher`.
  - `arch_inline`: Compiles a single inline ArchDSL snippet or local `.arch` file in memory and renders a single-file interactive card (`ui://arch/inline.html`) directly in chat, failing closed on compilation errors by default (`allowErrors: true` opt-in).
  - `arch_dsl` & `arch_check`: On-demand built-in ArchDSL manual lookup and static validation over MCP without workspace setup.
  - Supports generic `X-MCP-Client-UI` (overridable via `ARCH_MCP_UI_HEADER`) and standard `io.modelcontextprotocol/ui` capability detection.
- **Unified Keyboard Shortcuts & `Cmd/Ctrl+K` Command Palette**: Added self-contained keyboard shortcut orchestration (`ShortcutProvider`), a searchable `Cmd/Ctrl+K` Command Palette for views/decisions/actions, a `?` `ShortcutsModal`, single-source shortcut hints across Studio controls, and unit test coverage (`ui/tests/shortcuts.test.ts`).

### Changed
- **Inline Diagram Rendering & Semantic Dark Mode Polish**: Refined all 8 diagram views for compact inline MCP App rendering, semantic dark-surface contrast, and automatic system theme detection across Web and Browser WASM modes.
- **CI & Release MCP Bundle Integration**: Updated CI and Release workflows to run `npm --prefix ui run test` and `npm --prefix ui run build:mcp`, embedding `dist/mcp-ui/{preview,inline}.html` into all prebuilt platform binaries while keeping bare-clone `cargo test --workspace` passing when frontend assets have not been prebuilt.

## [0.2.2] - 2026-12-11

### Security
- **Upgrade `zip` crate (`2.6.1` → `9.9.0`)**: Upgraded the Rust `zip` dependency (using pure-Rust `deflate-flate2-zlib-rs` with `default-features = false`) to remediate Dependabot advisories `CVE-2026-115905` (`GHSA-m665-v7pm-7grj`), `CVE-2026-115909` (`GHSA-q7v9-x93c-xqv3`), and `CVE-2026-115906` (`GHSA-8hxf-qr8p-62x4`).

## [0.2.1] - 2026-12-08

### Added
- **Precision Code Anchors & GitHub / Enterprise GHE Mapping across All Views**: Added workspace-level `git_host` (defaults to `https://github.com`) and `repo <alias>` declarations (supporting shorthand `owner/repo`, explicit `{ url, ref, root }` blocks, and default single-repo mapping). Added structured `code: [...]` support across `graph` nodes, `sequence` participants & messages, `er` entities, `timeline` bars, `board` items, and `table` row tails (`@code(...)`), plus inline `@code(...)` chips anywhere in `doc` blocks, table cells, and element notes. Supports single lines and line ranges (`:10-42`, `#L10-L42`), per-anchor `@ref` overrides, static `arch check` validation, clickable Markdown/HTML export links, and controlled `open_external` IPC in native Desktop WebView.
- **Native Node Subgraph Drill-down & Diagnostics Viewer**: Added `drilldown` / `subgraph` declarations on graph nodes with stacked-card visual cues, in-tab breadcrumb drill-down navigation, collapsible sidebar hierarchy, cycle/missing-target validation, and an interactive diagnostics panel.
- **Decoupled Review Drawers, Context Menus & Unified Copy IDs**: Split Comments and Element Inspector into independent drawers, added right-click context menus across canvases/tables/docs with unified `arch:<kind>:<id>` copyable locators, inline code/ID hover preview & jump, a consolidated node links popover, and a canvas toggle for resolved comments with open/resolved dual badges.
- **Adaptive Studio Favicon**: Added a light/dark adaptive SVG brand favicon (`ui/public/favicon.svg`) wired into `ui/index.html` for Browser WASM (`arch.loglop.app`), HTTP Server, and self-hosted static bundles.

### Changed
- **Graph Grid & `?` Corner Badge Polish**: Stretched grid rows to uniform heights (and single-column widths) for straight snake edges, enabled measured graph height reflow, and rendered `["?"]` as a filled circular corner icon on nodes.
- **Self-Contained CLI Help & Showcase**: Added `arch dsl code`, updated `arch dsl workspace`/`graph`/`table` and `skills/arch/SKILL.md`, and expanded `examples/order-platform-showcase/` with GitHub/GHE code anchor examples across all views.

## [0.2.0] - 2026-12-07

### Added
- **Built-in Cross-Agent Skill (`skills/arch/SKILL.md`) & `arch skill` CLI**: Shipped a single-source, thin-router `SKILL.md` compatible with AGY, Claude Code, Codex, and Cursor. Added `arch skill print`, `arch skill install [--target agents|claude|cursor|codex] [--dir <path>] [--global] [--force]`, and `arch skill export --format md|zip` with embedded binary & ZIP packaging in `arch-assets`.
- **Studio Agent Collaboration Menu (Desktop, Server & Browser WASM)**: Added a top-bar **Agent** menu in Studio providing one-click **Copy Agent Handoff Prompt** (summarizing open review comments, top-priority open board items, decision counts, and ready-to-run CLI commands), direct **Download `SKILL.md`**, zero-dependency **Download `arch-skill.zip`**, and one-click `arch skill install` copy across all delivery modes.
- **Release Skill Bundle Asset**: GitHub Releases now include `arch-v0.2.0-skill.zip` alongside platform binaries and `SHA256SUMS.txt`.

### Changed
- **Dual-Pillar Positioning & Documentation**: Upgraded bilingual `README.md` / `README.zh-CN.md` and built-in CLI help (`arch --help`, `arch dsl workflow`) to reflect Arch's dual core: live Branch-as-Node architecture simulation across 7 linked views + bidirectional Human–Agent review/kanban/query/verification loop.
- **Generic Showcase Alignment in CLI Examples**: Sanitized `arch issues` / `arch query` / `arch dsl workflow` help examples to align consistently with the generic `examples/order-platform-showcase/` domain.

## [0.1.2] - 2026-12-06

### Added
- **Interactive `board` view & issue tracking (`.arch/issues.json`)**: Added the `board` diagram type with custom columns, priorities, tags, seed items, drag-and-drop column transitions, inline issue creation/editing, multiline resolution editor, and live `.arch/issues.json` persistence across Desktop, Server, CLI, and Browser WASM (File System Access API).
- **Stage-based timelines & summary/parity charts**: Added `axis: stages([...])` support for milestone/phase roadmaps in `timeline` views, plus `status_summary` (for tables and boards) and cross-source `parity_overview` charts in `doc` views with static SVG and Markdown export support.
- **Controlled media mounts & inline `@img` / `@audio` previews**: Added `asset <mount>: "./path"` workspace declarations with path-traversal validation, `@img(mount, path, crop/tile/grid/scale)` sprite/image slicing with lightbox preview, `@audio(mount, path)` inline player, offline ZIP media packaging, and zero-backend Data/Blob URL resolution in Browser WASM mode.
- **Dark theme & table workflow upgrades**: Added light/dark theme toggle with full dark-surface styling across canvases, diagrams, and drawers, plus table badge filtering and one-click issue creation from table rows.
- **Expanded Agent CLI query, stats & batch loop**: Added `arch issues` (`list` / `get` / `add` / `update` / `delete` with multi-condition filters, sorting, paging, `--stats`, and validated batch updates), `arch query` for `.arch` table row filtering/aggregation (`--where`, `--status`, `--stats`, `--select`), multi-condition `arch comments` filtering, and comment reopening via `arch reopen` / `arch resolve --reopen`.

### Changed
- **Updated showcase & dependencies**: Expanded `examples/order-platform-showcase/` (and the Browser WASM built-in showcase) with `04-roadmap-board.arch` and `assets/service-icons.svg` demonstrating stage roadmaps, interactive boards, parity charts, and inline media crops; updated compatible Rust dependencies in `Cargo.lock`.

### Fixed
- **WASM parity & clean `wasm32` build**: Wired `IssuesStore` into `arch-wasm` Markdown/ZIP exports and gated `parse_inline_media_refs` under `#[cfg(feature = "fs")]` to eliminate `wasm32` unused-import warnings.

## [0.1.1] - 2026-12-04

### Added
- **Full-element commenting across all views**: Added interactive comment badges and inspect/comment triggers on graph nodes, groups, and edges, ER relationship edges, timeline milestones, sequence `note` steps, and canvas decision controls.
- **Standalone browser `comments.json` workflow**: In read-only browser sessions (Safari / Firefox), reviewers can now load `.arch/comments.json` via file picker or by dragging a `.json` file directly onto the window in-place (preserving canvas layout and drawer state), and export updated comments back to disk.
- **Window-level folder drag-and-drop in Browser WASM**: Dragging a local `.arch` folder anywhere onto the window opens it directly; on Chromium browsers, dropped folders automatically upgrade to a live read/write `FileSystemDirectoryHandle`.
- **Unsaved comment protection**: Added a `beforeunload` warning when closing or refreshing a read-only browser session that has unexported comment edits.

### Changed
- **Zero-trace in-memory Browser WASM**: Removed IndexedDB and `localStorage` workspace/layout caches and hid the "Recent Workspaces" list in standalone WASM mode so page reloads never display stale or invalidated handles, while silently purging legacy browser storage on startup.
- **Clearer local-only folder picker UX**: Removed the redundant `<input webkitdirectory>` menu entry on Chromium when `showDirectoryPicker` is available (avoiding misleading browser "Upload" button labels), replaced upload icons/wording with local-open wording, and documented Safari/Firefox hidden-directory (`.arch/`) boundaries inline.

### Fixed
- **Browser folder picker & drag-drop reliability**: Fixed `<input webkitdirectory>` missing its directory attribute after an initial loading-skeleton render by switching to a callback ref, captured `DataTransfer.items` synchronously before `await` during drops, and removed restrictive `accept` attributes on dynamically created JSON file inputs that caused macOS/Safari UTI grey-out.
- **Comment target serialization & sidecar safety**: Fixed `CommentTarget` Serde serialization with `rename_all_fields = "camelCase"` (retaining backward-compatible `snake_case` field aliases), completed `find_target_span` source mapping for ER, Timeline, and Sequence elements, and hardened `comments.json` writes to refuse silently overwriting corrupted files.

## [0.1.0] - 2026-12-04

### Added
- **ArchDSL compiler & IR (`arch-ir`, `arch-compiler`)**: Multi-file workspace compiler with `choice`/`option` mutually exclusive decision branches, `when` guards, static `@diagram#element` cross-reference validation, and 6 linked view types (`graph`, `sequence`, `er`, `timeline`, `table`, `doc` with reactive `chart`).
- **Four delivery modes from one Rust workspace**:
  - **Serverless Browser WASM (`arch-wasm`)**: Zero-backend in-browser compiler and exporter with built-in showcase and local folder opening via File System Access API.
  - **Native Desktop Studio (`arch-desktop`)**: Single-binary zero-port native WebView app (macOS & Windows) with live filesystem watching.
  - **HTTP / SSE Server (`arch serve`)**: Headless single-binary server with embedded web assets, SSE hot reload, folder browser, and `--unix-socket` support.
  - **Agent & CI CLI (`arch`)**: `dsl`, `check --json`, `comments`, `resolve`, `export` (Markdown / SVG / offline HTML / ZIP), and `init`.
- **Bilingual Studio UI**: React + TypeScript + Vite workbench with English / Simplified Chinese localization, ghost vs. clean decision comparison, and source-anchored review comments.
- **Automated multi-platform releases**: Prebuilt binaries for macOS (Apple Silicon & Intel), Windows (x64), Linux (x64 static musl), and a self-hosted WASM static web bundle with `SHA256SUMS.txt`.
