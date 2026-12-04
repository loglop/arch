# Changelog

All notable changes to **Arch** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
