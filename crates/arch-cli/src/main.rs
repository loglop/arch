mod http_server;
mod query;

use anyhow::Result;
use arch_app::{dsl_help, AppDispatcher};
use arch_assets::{arch_skill_markdown, arch_skill_zip_bytes, scaffold_starter_workspace};
use arch_compiler::compile_workspace_dir;
use arch_ir::RefTarget;
use arch_runtime::{
    add_issue, build_export_bundle_with_issues, default_data_dir, delete_issue,
    export_markdown_with_issues, export_zip_bytes, load_workspace_bundle, update_comment,
    update_issue, CreateIssueInput, ExportOptions, UpdateIssuePatch, write_export_dir,
};
use query::comments::{filter_comments, CommentFilter};
use query::issues::{
    compute_issue_stats, filter_issues, find_issue_by_id, CompactIssue, IssueListFilter,
};
use query::tables::{
    compute_table_group_stats, list_tables, query_table_rows, TableQueryFilter, WhereClause,
};
use query::{format_ref_target, split_csv};
use clap::{Parser, Subcommand};
use std::fs;
use std::net::SocketAddr;
use std::path::PathBuf;

const ROOT_AFTER_HELP: &str = "\
ARCHDSL QUICK HELP (FOR AGENTS WITHOUT SOURCE CONTEXT):
  arch dsl --list              List all built-in ArchDSL reference topics
  arch dsl <topic>             Inspect one topic (e.g. code, choice, graph, layout, er, timeline, ui, workflow)
  arch dsl                     Print the complete ArchDSL syntax & best-practice manual
  arch dsl --json [topic]      Output structured JSON reference for programmatic consumption
  arch skill install           Install the built-in Agent SKILL.md into .agents/skills/arch/

HUMAN-AGENT COLLABORATION LOOP:
  1. arch dsl <topic>                          # Check exact DSL syntax before authoring
  2. arch check <dir> --json                   # Static syntax + cross-ref + choice coverage gate
  3. arch comments <dir> --open --json         # Fetch open review comments (supports --diagram/-q/--limit)
  4. arch resolve <dir> <id> --note \"...\"      # Mark addressed comments resolved (or `arch reopen`)
  5. arch issues list <dir> --open --compact --json  # Filtered/paged kanban query (--column/--priority/--tag/-q/--sort/--limit)
  6. arch issues get <dir> <id> --json         # Fetch full details for a single card
  7. arch issues update <dir> <id> --column done --resolution \"...\"  # Advance item state after fixing
  8. arch query <dir> --table <id> --status 新开发,微调 --limit 20 --json  # Query .arch table rows with --where/--stats/--select
  9. arch export <dir> --format zip -o ./out.zip # Export offline Markdown tree + SVG + HTML shell ZIP

KEY MODELING RULE (BRANCH-AS-NODE):
  Model mutually exclusive branches as explicit nodes inside `choice <decision> { option <val> { ... } }`.
  Inline `when { ... }` overrides inside a node are disallowed so every branch remains visible on canvas.";

#[derive(Parser)]
#[command(
    name = "arch",
    version,
    about = "Stateful Architecture & Human-Agent Collaboration Studio — ArchDSL compiler, live decision sandbox, and Agent workflow CLI",
    long_about = "Stateful Architecture & Human-Agent Collaboration Studio — Single-binary ArchDSL compiler, zero-port native WebView desktop app, HTTP/SSE server, and self-documented Agent CLI.\n\nInstall the built-in Agent Skill with `arch skill install`, or run `arch dsl --list` / `arch dsl <topic>` to query full ArchDSL syntax, validation rules, and workflow conventions without source access.",
    after_long_help = ROOT_AFTER_HELP
)]
struct Cli {
    /// Override persistent data directory (workspace registry, default: ~/.arch)
    #[arg(long, global = true)]
    data_dir: Option<PathBuf>,

    #[command(subcommand)]
    command: Option<Commands>,
}

#[derive(Subcommand)]
enum Commands {
    /// Launch zero-port native WebView desktop app (default when no subcommand is given)
    #[command(
        alias = "open",
        after_long_help = "EXAMPLES:\n  arch gui ./my-arch\n  arch open ./examples/order-platform-showcase"
    )]
    Gui {
        /// Optional path to an ArchDSL workspace directory to open immediately
        workspace: Option<PathBuf>,
        /// Optional Vite dev server URL (development only)
        #[arg(long)]
        dev_url: Option<String>,
        /// Auto-close the desktop window after N milliseconds (smoke test helper)
        #[arg(long)]
        auto_close_ms: Option<u64>,
    },
    /// Start self-contained HTTP/SSE + MCP server for reverse-proxy, MCP gateways, or browser access
    #[command(
        after_long_help = "ENDPOINTS:\n  POST /mcp         Stateless JSON-RPC 2.0 MCP endpoint (arch_dsl, arch_check, arch_preview -> ui://arch/preview.html, arch_inline -> ui://arch/inline.html)\n  /api/*            Studio REST & SSE API\n  /*                Embedded Arch Studio Web UI\n\nEXAMPLES:\n  arch serve --host 127.0.0.1 --port 4180 --workspace ./my-arch\n  arch serve --unix-socket /tmp/arch.sock"
    )]
    Serve {
        /// Bind host address
        #[arg(long, default_value = "127.0.0.1")]
        host: String,
        /// Bind TCP port
        #[arg(long, default_value_t = 4180)]
        port: u16,
        /// Bind Unix domain socket path (overrides TCP; also reads ARCH_UNIX_SOCKET)
        #[arg(long)]
        unix_socket: Option<PathBuf>,
        /// Optional default ArchDSL workspace directory
        #[arg(long)]
        workspace: Option<PathBuf>,
    },
    /// Run stateless/stateful JSON-RPC 2.0 MCP server over stdio (exposes arch_dsl, arch_check, arch_preview, arch_inline & ui://arch/{preview,inline}.html)
    #[command(
        after_long_help = "EXAMPLES:\n  arch mcp\n  arch mcp --workspace ./my-arch"
    )]
    Mcp {
        /// Optional default ArchDSL workspace directory when arch_preview omits workspace
        #[arg(long)]
        workspace: Option<PathBuf>,
    },
    /// Query built-in ArchDSL syntax manual, modeling rules, and Agent workflow (no source context required)
    #[command(
        aliases = ["syntax", "guide"],
        after_long_help = "EXAMPLES:\n  arch dsl --list\n  arch dsl code\n  arch dsl choice\n  arch dsl graph\n  arch dsl ui\n  arch dsl workflow\n  arch dsl --json layout"
    )]
    Dsl {
        /// Topic id, alias, or keyword (omit to print full reference; use --list to browse topics)
        topic: Option<String>,
        /// List all available ArchDSL help topics with one-line summaries
        #[arg(short, long)]
        list: bool,
        /// Output help topics as structured JSON
        #[arg(long)]
        json: bool,
    },
    /// Compile and statically validate all .arch files in a workspace across all 8 view types (exits non-zero on errors)
    #[command(
        after_long_help = "CHECKS PERFORMED:\n  - Lexing & recursive-descent parsing across all .arch files (workspace.arch loaded first)\n  - All 8 view types: graph, sequence, er, timeline, table, doc, board, ui\n  - Decision / preset / option symbol validation\n  - Branch-as-Node enforcement (disallows inline node `when` overrides; warns on missing `choice` options or merged `in`/`||` nodes)\n  - Edge endpoint, UI `go` / `device` / embedded table, and cross-diagram `@diagram#element` reference checks\n\nEXAMPLES:\n  arch check ./my-arch --json"
    )]
    Check {
        /// Path to the ArchDSL workspace directory
        dir: PathBuf,
        /// Emit machine-readable JSON summary including all diagnostics
        #[arg(long)]
        json: bool,
    },
    /// List review comments (enriched with exact .arch file:line spans) for Agent-driven editing
    #[command(
        after_long_help = "EXAMPLES:\n  arch comments ./my-arch --open --json\n  arch comments ./my-arch --open --diagram overview -q 缓存 --limit 20"
    )]
    Comments {
        /// Path to the ArchDSL workspace directory
        dir: PathBuf,
        /// Only include unresolved (open) comments
        #[arg(long)]
        open: bool,
        /// Only include resolved comments
        #[arg(long)]
        resolved: bool,
        /// Filter by comma-separated diagram / table / doc / ui / decision IDs
        #[arg(long)]
        diagram: Option<String>,
        /// Filter by target element / row / block ID substring
        #[arg(long)]
        target: Option<String>,
        /// Full-text substring filter on id, body, author, or resolution note
        #[arg(short = 'q', long)]
        query: Option<String>,
        /// Skip first N matched comments
        #[arg(long, default_value_t = 0)]
        offset: usize,
        /// Maximum number of comments to return
        #[arg(long)]
        limit: Option<usize>,
        /// Print only the matched count
        #[arg(long)]
        count: bool,
        /// Emit machine-readable JSON output
        #[arg(long)]
        json: bool,
    },
    /// Mark a review comment as resolved (or pass --reopen to re-open it)
    #[command(
        after_long_help = "EXAMPLES:\n  arch resolve ./my-arch cmt_01 --note \"Split into choice options\"\n  arch resolve ./my-arch cmt_01 --reopen"
    )]
    Resolve {
        /// Path to the ArchDSL workspace directory
        dir: PathBuf,
        /// Comment ID returned by `arch comments`
        comment_id: String,
        /// Optional human-readable resolution note recorded in .arch/comments.json
        #[arg(long)]
        note: Option<String>,
        /// Re-open a previously resolved comment instead of resolving it
        #[arg(long)]
        reopen: bool,
    },
    /// Re-open a previously resolved review comment (shorthand for `arch resolve --reopen`)
    #[command(
        after_long_help = "EXAMPLES:\n  arch reopen ./my-arch cmt_01"
    )]
    Reopen {
        /// Path to the ArchDSL workspace directory
        dir: PathBuf,
        /// Comment ID returned by `arch comments`
        comment_id: String,
    },
    /// List, inspect, summarize, create, update, move, or delete interactive board items in .arch/issues.json
    #[command(
        after_long_help = "EXAMPLES:\n  arch issues list ./my-arch --open --priority P0,P1 --sort priority --compact --json\n  arch issues list ./my-arch --column open,in_progress --tag 清算 -q 分账 --limit 20\n  arch issues get ./my-arch ISS-001 --json\n  arch issues stats ./my-arch --json\n  arch issues add ./my-arch --board delivery_board --title \"Idempotency key missing\" --priority P1 --tags 清算\n  arch issues update ./my-arch ISS-001 --column verify --add-tag 对账 --resolution \"Added composite unique key\"\n  arch issues move ./my-arch done ISS-001 ISS-002 --resolution \"Verified in Studio\"\n  arch issues delete ./my-arch ISS-001"
    )]
    Issues {
        #[command(subcommand)]
        action: IssuesAction,
    },
    /// Query and aggregate rows across .arch tables with --where, --status, --select, --stats, and pagination
    #[command(
        after_long_help = "EXAMPLES:\n  arch query ./my-arch --list-tables\n  arch query ./my-arch --table task_catalog --status 新开发,微调 --limit 20\n  arch query ./my-arch --table task_catalog --where 负责团队=交易组 --select \"任务项,状态,工作量\"\n  arch query ./my-arch --table task_catalog --where 任务项~支付 --stats 状态 --json\n  arch query ./my-arch -q 清算 --count"
    )]
    Query {
        /// Path to the ArchDSL workspace directory
        dir: PathBuf,
        /// List all tables in the workspace with column headers and row counts
        #[arg(long)]
        list_tables: bool,
        /// Filter by comma-separated table IDs (omit to query across all tables)
        #[arg(short = 't', long)]
        table: Option<String>,
        /// Filter by comma-separated row #IDs
        #[arg(long)]
        id: Option<String>,
        /// Repeatable column predicate: <col>=<val>, <col>!=<val>, or <col>~<substr> (col can be header name or 0-based index)
        #[arg(short = 'w', long = "where")]
        wheres: Vec<String>,
        /// Filter rows containing any of the comma-separated status badges (e.g. 缺失,部分)
        #[arg(long)]
        status: Option<String>,
        /// Full-row case-insensitive substring search across row ID and all cells
        #[arg(short = 'q', long)]
        query: Option<String>,
        /// Project only comma-separated columns (by header name or 0-based index)
        #[arg(long)]
        select: Option<String>,
        /// Sort rows by column header name, 0-based index, or `id`
        #[arg(long)]
        sort: Option<String>,
        /// Reverse sort order
        #[arg(long)]
        desc: bool,
        /// Skip first N matched rows
        #[arg(long, default_value_t = 0)]
        offset: usize,
        /// Maximum number of rows to return
        #[arg(long)]
        limit: Option<usize>,
        /// Print only the matched row count
        #[arg(long)]
        count: bool,
        /// Group matched rows and count by column header, 0-based index, or `table`
        #[arg(long)]
        stats: Option<String>,
        /// Include rows whose `when` branch condition currently evaluates to false
        #[arg(long)]
        all_branches: bool,
        /// Emit machine-readable JSON output
        #[arg(long)]
        json: bool,
    },
    /// Export decided architecture state as offline ZIP bundle, Markdown directory, single Markdown, or JSON IR
    #[command(
        after_long_help = "FORMATS:\n  zip     Offline ZIP package containing standard GFM Markdown tree (aligned with Studio outline), static SVGs (auto-fallback to pure GFM), and zero-dependency index.html shell\n  bundle  Write the same Markdown tree + SVG + index.html shell directly into an output directory\n  md      Single combined standard Markdown document\n  json    Full IR + state + comments JSON bundle\n\nEXAMPLES:\n  arch export ./my-arch --format zip -o ./arch-export.zip\n  arch export ./my-arch --format zip --no-svg -o ./arch-text-only.zip\n  arch export ./my-arch --format bundle -o ./arch-docs\n  arch export ./my-arch --preset \"推荐演进方案\" --format md -o ./architecture.md\n  arch export ./my-arch --format json"
    )]
    Export {
        /// Path to the ArchDSL workspace directory
        dir: PathBuf,
        /// Optional preset name defined in workspace.arch to apply before exporting
        #[arg(long)]
        preset: Option<String>,
        /// Output format: zip | bundle | md | json
        #[arg(long, default_value = "md")]
        format: String,
        /// Disable static SVG diagram generation and fall back to pure standard Markdown (Plan A)
        #[arg(long)]
        no_svg: bool,
        /// Optional destination file or directory path (writes to stdout for md/json when omitted; defaults to ./<slug>-export.zip for zip)
        #[arg(short, long)]
        out: Option<PathBuf>,
    },
    /// Scaffold a minimal starter ArchDSL workspace (with choice branches, table, and split view)
    #[command(
        after_long_help = "EXAMPLES:\n  arch init ./new-arch --title \"支付系统演进\""
    )]
    Init {
        /// Target directory to initialize (created automatically if missing)
        dir: PathBuf,
        /// Workspace display title written into workspace.arch
        #[arg(long, default_value = "Architecture Spec")]
        title: String,
    },
    /// Print, install, or export the built-in cross-agent SKILL.md (for AGY, Claude Code, Codex, Cursor)
    #[command(
        after_long_help = "EXAMPLES:\n  arch skill print\n  arch skill install                           # Install to ./.agents/skills/arch/SKILL.md\n  arch skill install --target claude --force   # Install to ./.claude/skills/arch/SKILL.md\n  arch skill install --global                  # Install to ~/.agents/skills/arch/SKILL.md\n  arch skill export --format zip -o ./arch-skill.zip"
    )]
    Skill {
        #[command(subcommand)]
        action: SkillAction,
    },
}

#[derive(Subcommand)]
enum SkillAction {
    /// Print the built-in Agent SKILL.md to stdout
    Print,
    /// Install the built-in SKILL.md into a project or user-global agent skills directory
    Install {
        /// Target agent layout: agents (default) | claude | cursor | codex
        #[arg(long, default_value = "agents")]
        target: String,
        /// Explicit destination directory or file path (overrides --target and --global)
        #[arg(long)]
        dir: Option<PathBuf>,
        /// Install under the user's home directory (~/.agents/skills/arch, ~/.claude/skills/arch, etc.)
        #[arg(long)]
        global: bool,
        /// Overwrite an existing SKILL.md file
        #[arg(short, long)]
        force: bool,
    },
    /// Export the built-in Agent Skill as SKILL.md or a ready-to-share arch-skill.zip archive
    Export {
        /// Output format: md | zip
        #[arg(long, default_value = "md")]
        format: String,
        /// Output file path (defaults to ./SKILL.md or ./arch-skill.zip)
        #[arg(short, long)]
        out: Option<PathBuf>,
    },
}

#[derive(Subcommand)]
enum IssuesAction {
    /// List board items with multi-condition filtering, sorting, pagination, and compact summary mode
    List {
        /// Path to the ArchDSL workspace directory
        dir: PathBuf,
        /// Filter by comma-separated board IDs
        #[arg(long)]
        board: Option<String>,
        /// Filter by comma-separated column IDs (e.g. todo,in_progress)
        #[arg(long)]
        column: Option<String>,
        /// Exclude comma-separated column IDs (e.g. done,verify)
        #[arg(long)]
        exclude_column: Option<String>,
        /// Filter by comma-separated priorities (e.g. P0,P1)
        #[arg(long)]
        priority: Option<String>,
        /// Filter by comma-separated tags (matches any tag unless --tag-all is set)
        #[arg(long, alias = "tags")]
        tag: Option<String>,
        /// Require all specified tags to match instead of any
        #[arg(long)]
        tag_all: bool,
        /// Case-insensitive full-text search across id, title, desc, steps, resolution, and tags
        #[arg(short = 'q', long)]
        query: Option<String>,
        /// Filter by cross-diagram target reference (e.g. @parity_maps or parity_maps#MAP_01)
        #[arg(long = "ref")]
        target_ref: Option<String>,
        /// Filter by author substring
        #[arg(long)]
        author: Option<String>,
        /// Filter items updated on or after ISO-8601 date/timestamp (e.g. 2026-12-01)
        #[arg(long)]
        since: Option<String>,
        /// Exclude items in terminal columns (e.g. done/closed)
        #[arg(long)]
        open: bool,
        /// Only include items in terminal columns (e.g. done/closed)
        #[arg(long)]
        closed: bool,
        /// Sort by field: priority | updated | created | column | id
        #[arg(long)]
        sort: Option<String>,
        /// Reverse sort order
        #[arg(long)]
        desc: bool,
        /// Skip first N matched items
        #[arg(long, default_value_t = 0)]
        offset: usize,
        /// Maximum number of items to return
        #[arg(long)]
        limit: Option<usize>,
        /// Emit compact summary fields (omits long description/reproSteps in JSON to save tokens)
        #[arg(long)]
        compact: bool,
        /// Print only the matched item count
        #[arg(long)]
        count: bool,
        /// Emit machine-readable JSON output
        #[arg(long)]
        json: bool,
    },
    /// Inspect full details of a single board item by ID (case-insensitive)
    #[command(alias = "show")]
    Get {
        /// Path to the ArchDSL workspace directory
        dir: PathBuf,
        /// Item ID (e.g. MMT-008 or BUG-001)
        issue_id: String,
        /// Emit machine-readable JSON object
        #[arg(long)]
        json: bool,
    },
    /// Summarize card counts grouped by board, column, and priority
    Stats {
        /// Path to the ArchDSL workspace directory
        dir: PathBuf,
        /// Optional comma-separated board IDs to summarize
        #[arg(long)]
        board: Option<String>,
        /// Emit machine-readable JSON summary
        #[arg(long)]
        json: bool,
    },
    /// Create a new interactive board item persisted in .arch/issues.json
    Add {
        /// Path to the ArchDSL workspace directory
        dir: PathBuf,
        /// Target board ID declared in .arch
        #[arg(long)]
        board: String,
        /// Concise item/bug title
        #[arg(long)]
        title: String,
        /// Initial column ID (defaults to board's first column)
        #[arg(long)]
        column: Option<String>,
        /// Priority label (e.g. P0, P1, P2, P3)
        #[arg(long, default_value = "P2")]
        priority: String,
        /// Comma-separated tags (e.g. map,ui)
        #[arg(long)]
        tags: Option<String>,
        /// Detailed description or context
        #[arg(long, default_value = "")]
        desc: String,
        /// Reproduction or acceptance steps
        #[arg(long)]
        steps: Option<String>,
        /// Optional cross-diagram link such as @overview#N1
        #[arg(long = "ref")]
        target_ref: Option<String>,
        /// Emit created item as JSON
        #[arg(long)]
        json: bool,
    },
    /// Update one or more existing board items (supports comma-separated or multiple IDs, validated columns, incremental tags)
    Update {
        /// Path to the ArchDSL workspace directory
        dir: PathBuf,
        /// One or more item IDs (case-insensitive, supports comma-separated like MMT-007,MMT-008)
        #[arg(required = true)]
        issue_ids: Vec<String>,
        /// Move item(s) to another declared board ID
        #[arg(long)]
        board: Option<String>,
        /// Move item(s) to target column ID (validated against board columns)
        #[arg(long)]
        column: Option<String>,
        /// Update priority label (e.g. P0, P1, P2)
        #[arg(long)]
        priority: Option<String>,
        /// Update title
        #[arg(long)]
        title: Option<String>,
        /// Update description
        #[arg(long)]
        desc: Option<String>,
        /// Update reproduction or acceptance steps
        #[arg(long)]
        steps: Option<String>,
        /// Replace all tags with comma-separated list
        #[arg(long)]
        tags: Option<String>,
        /// Incrementally add comma-separated tags (deduplicated)
        #[arg(long)]
        add_tag: Option<String>,
        /// Incrementally remove comma-separated tags
        #[arg(long)]
        remove_tag: Option<String>,
        /// Set cross-diagram link such as @overview#N1
        #[arg(long = "ref")]
        target_ref: Option<String>,
        /// Clear cross-diagram target link
        #[arg(long)]
        clear_ref: bool,
        /// Record fix/verification resolution note
        #[arg(long)]
        resolution: Option<String>,
        /// Clear existing resolution note (e.g. when reopening)
        #[arg(long)]
        clear_resolution: bool,
        /// Emit updated item(s) as JSON
        #[arg(long)]
        json: bool,
    },
    /// Shorthand to move one or more board items to a validated target column
    Move {
        /// Path to the ArchDSL workspace directory
        dir: PathBuf,
        /// Target column ID (validated against the item's board)
        column: String,
        /// One or more item IDs (case-insensitive, supports comma-separated)
        #[arg(required = true)]
        issue_ids: Vec<String>,
        /// Optional resolution note recorded alongside the move
        #[arg(long)]
        resolution: Option<String>,
        /// Clear existing resolution note
        #[arg(long)]
        clear_resolution: bool,
        /// Emit updated item(s) as JSON
        #[arg(long)]
        json: bool,
    },
    /// Delete a live sidecar board item from .arch/issues.json
    Delete {
        /// Path to the ArchDSL workspace directory
        dir: PathBuf,
        /// Item ID (e.g. BUG-001)
        issue_id: String,
    },
}

fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "arch=info".into()),
        )
        .init();

    let cli = Cli::parse();
    let data_dir = cli.data_dir.unwrap_or_else(default_data_dir);
    let command = cli.command.unwrap_or(Commands::Gui {
        workspace: None,
        dev_url: None,
        auto_close_ms: None,
    });

    if let Commands::Dsl { topic, list, json } = command {
        return run_dsl_help(topic, list, json);
    }

    if let Commands::Skill { action } = command {
        return run_skill_command(action);
    }

    if let Commands::Gui {
        workspace,
        dev_url,
        auto_close_ms,
    } = command
    {
        return run_gui_mode(data_dir, workspace, dev_url, auto_close_ms);
    }

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?;
    rt.block_on(run_async_command(data_dir, command))
}

fn run_dsl_help(topic: Option<String>, list: bool, json: bool) -> Result<()> {
    if list {
        if json {
            let summaries: Vec<_> = dsl_help::DSL_TOPICS
                .iter()
                .map(|t| {
                    serde_json::json!({
                        "id": t.id,
                        "aliases": t.aliases,
                        "title": t.title,
                        "summary": t.summary,
                    })
                })
                .collect();
            println!("{}", serde_json::to_string_pretty(&summaries)?);
        } else {
            print!("{}", dsl_help::render_topic_list());
        }
        return Ok(());
    }

    if let Some(q) = topic {
        let Some(found) = dsl_help::find_topic(&q) else {
            eprintln!("Unknown ArchDSL topic '{}'.\n", q);
            eprint!("{}", dsl_help::render_topic_list());
            std::process::exit(1);
        };
        if json {
            println!("{}", serde_json::to_string_pretty(&found.to_json_value())?);
        } else {
            println!("{}", found.body);
        }
        return Ok(());
    }

    if json {
        let all: Vec<_> = dsl_help::DSL_TOPICS
            .iter()
            .map(dsl_help::DslTopic::to_json_value)
            .collect();
        println!("{}", serde_json::to_string_pretty(&all)?);
    } else {
        print!("{}", dsl_help::render_full_reference());
    }
    Ok(())
}

fn run_gui_mode(
    data_dir: PathBuf,
    workspace: Option<PathBuf>,
    dev_url: Option<String>,
    auto_close_ms: Option<u64>,
) -> Result<()> {
    #[cfg(feature = "gui")]
    {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()?;
        let resolved_ws = workspace.and_then(|p| fs::canonicalize(p).ok());
        let dispatcher = AppDispatcher::new(data_dir, resolved_ws);
        let opts = arch_desktop::DesktopOptions {
            title: "arch — Stateful Architecture Studio".to_string(),
            dev_url,
            auto_close_ms,
        };
        arch_desktop::run_desktop(dispatcher, rt.handle().clone(), opts)
            .map_err(|e| anyhow::anyhow!(e))
    }
    #[cfg(not(feature = "gui"))]
    {
        let _ = (data_dir, workspace, dev_url, auto_close_ms);
        anyhow::bail!(
            "This binary was built without 'gui' feature (headless build). Use `arch serve` or CLI subcommands."
        )
    }
}

async fn run_async_command(data_dir: PathBuf, cmd: Commands) -> Result<()> {
    match cmd {
        Commands::Serve {
            host,
            port,
            unix_socket,
            workspace,
        } => {
            let resolved_ws = workspace.and_then(|p| fs::canonicalize(p).ok());
            let dispatcher = AppDispatcher::new(data_dir, resolved_ws);
            let router = http_server::build_router(dispatcher);
            let resolved_sock = unix_socket.or_else(|| {
                std::env::var_os("ARCH_UNIX_SOCKET")
                    .filter(|v| !v.is_empty())
                    .map(PathBuf::from)
            });
            if let Some(sock) = resolved_sock {
                serve_unix_socket(router, &sock).await?;
            } else {
                let addr: SocketAddr = format!("{}:{}", host, port).parse()?;
                let listener = tokio::net::TcpListener::bind(addr).await?;
                tracing::info!("arch server listening on http://{}", addr);
                axum::serve(listener, router)
                    .with_graceful_shutdown(shutdown_signal())
                    .await?;
            }
            Ok(())
        }
        Commands::Mcp { workspace } => {
            let resolved_ws = workspace.and_then(|p| fs::canonicalize(p).ok());
            let dispatcher = AppDispatcher::new(data_dir, resolved_ws.clone());
            let mut session = arch_app::mcp::McpServerSession::new(dispatcher, resolved_ws);
            session.run_stdio().await
        }
        Commands::Check { dir, json } => {
            let ir = compile_workspace_dir(&dir)?;
            if json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&serde_json::json!({
                        "ok": !ir.has_errors(),
                        "hash": ir.hash,
                        "files": ir.files.len(),
                        "decisions": ir.decisions.len(),
                        "graphs": ir.graphs.len(),
                        "sequences": ir.sequences.len(),
                        "ers": ir.ers.len(),
                        "timelines": ir.timelines.len(),
                        "tables": ir.tables.len(),
                        "docs": ir.docs.len(),
                        "boards": ir.boards.len(),
                        "uis": ir.uis.len(),
                        "views": ir.views.len(),
                        "diagnostics": ir.diagnostics,
                    }))?
                );
            } else {
                println!(
                    "[arch check] {} — {} files, {} decisions, {} graphs, {} tables, {} uis, {} diagnostics",
                    ir.meta.title,
                    ir.files.len(),
                    ir.decisions.len(),
                    ir.graphs.len(),
                    ir.tables.len(),
                    ir.uis.len(),
                    ir.diagnostics.len()
                );
                for d in &ir.diagnostics {
                    println!("  [{}] {}:{}:{} {}", d.severity, d.file, d.line, d.col, d.message);
                }
            }
            if ir.has_errors() {
                std::process::exit(1);
            }
            Ok(())
        }
        Commands::Comments {
            dir,
            open,
            resolved,
            diagram,
            target,
            query,
            offset,
            limit,
            count,
            json,
        } => {
            let bundle = load_workspace_bundle(&dir)?;
            let filter = CommentFilter {
                open,
                resolved,
                diagrams: split_csv(diagram.as_deref()),
                target,
                query,
                offset,
                limit,
            };
            let (list, total) = filter_comments(&bundle, &filter);
            if count {
                if json {
                    println!("{}", serde_json::json!({ "count": total }));
                } else {
                    println!("{total}");
                }
            } else if json {
                println!("{}", serde_json::to_string_pretty(&list)?);
            } else if list.is_empty() {
                println!("No comments found.");
            } else {
                for c in &list {
                    let loc = c
                        .source_span
                        .as_ref()
                        .map(|s| format!("{}:{}", s.file, s.line))
                        .unwrap_or_else(|| "-".into());
                    println!(
                        "[{}] ({}) {} | {}",
                        c.entry.id, c.entry.status, loc, c.entry.body
                    );
                }
                if list.len() < total {
                    println!("-- showing {} of {} matched comments --", list.len(), total);
                }
            }
            Ok(())
        }
        Commands::Resolve {
            dir,
            comment_id,
            note,
            reopen,
        } => {
            let target_status = if reopen { "open" } else { "resolved" };
            match update_comment(&dir, &comment_id, Some(target_status.into()), None, note)? {
                Some(c) => {
                    if reopen {
                        println!("Reopened comment {}", c.id);
                    } else {
                        println!("Resolved comment {}", c.id);
                    }
                }
                None => anyhow::bail!("Comment '{}' not found", comment_id),
            }
            Ok(())
        }
        Commands::Reopen { dir, comment_id } => {
            match update_comment(&dir, &comment_id, Some("open".into()), None, None)? {
                Some(c) => println!("Reopened comment {}", c.id),
                None => anyhow::bail!("Comment '{}' not found", comment_id),
            }
            Ok(())
        }
        Commands::Issues { action } => match action {
            IssuesAction::List {
                dir,
                board,
                column,
                exclude_column,
                priority,
                tag,
                tag_all,
                query,
                target_ref,
                author,
                since,
                open,
                closed,
                sort,
                desc,
                offset,
                limit,
                compact,
                count,
                json,
            } => {
                let bundle = load_workspace_bundle(&dir)?;
                let filter = IssueListFilter {
                    boards: split_csv(board.as_deref()),
                    columns: split_csv(column.as_deref()),
                    exclude_columns: split_csv(exclude_column.as_deref()),
                    priorities: split_csv(priority.as_deref()),
                    tags: split_csv(tag.as_deref()),
                    tag_all,
                    query,
                    target_ref,
                    author,
                    since,
                    open,
                    closed,
                    sort,
                    desc,
                    offset,
                    limit,
                };
                let (list, total) = filter_issues(&bundle, &filter);
                if count {
                    if json {
                        println!("{}", serde_json::json!({ "count": total }));
                    } else {
                        println!("{total}");
                    }
                } else if json {
                    if compact {
                        let slim: Vec<CompactIssue> = list.iter().map(CompactIssue::from).collect();
                        println!("{}", serde_json::to_string_pretty(&slim)?);
                    } else {
                        println!("{}", serde_json::to_string_pretty(&list)?);
                    }
                } else if list.is_empty() {
                    println!("No issues found.");
                } else {
                    for it in &list {
                        let tags = if it.tags.is_empty() {
                            String::new()
                        } else {
                            format!(" [{}]", it.tags.join(","))
                        };
                        let tgt = it
                            .target
                            .as_ref()
                            .map(|t| format!(" {}", format_ref_target(t)))
                            .unwrap_or_default();
                        println!(
                            "[{}] ({} | {} | {}) {}{}{}",
                            it.id, it.board_id, it.column, it.priority, it.title, tags, tgt
                        );
                    }
                    if list.len() < total {
                        println!("-- showing {} of {} matched issues --", list.len(), total);
                    }
                }
                Ok(())
            }
            IssuesAction::Get {
                dir,
                issue_id,
                json,
            } => {
                let bundle = load_workspace_bundle(&dir)?;
                let Some(it) = find_issue_by_id(&bundle, &issue_id) else {
                    anyhow::bail!("Issue '{}' not found", issue_id);
                };
                if json {
                    println!("{}", serde_json::to_string_pretty(&it)?);
                } else {
                    println!("[{}] {}", it.id, it.title);
                    println!(
                        "  board: {} | column: {} | priority: {}",
                        it.board_id, it.column, it.priority
                    );
                    if !it.tags.is_empty() {
                        println!("  tags: {}", it.tags.join(", "));
                    }
                    if let Some(ref tgt) = it.target {
                        println!("  ref: {}", format_ref_target(tgt));
                    }
                    if let Some(ref author) = it.author {
                        println!("  author: {author}");
                    }
                    println!("  created: {} | updated: {}", it.created_at, it.updated_at);
                    if !it.description.trim().is_empty() {
                        println!("  desc: {}", it.description);
                    }
                    if let Some(ref steps) = it.repro_steps
                        && !steps.trim().is_empty()
                    {
                        println!("  steps: {steps}");
                    }
                    if let Some(ref res) = it.resolution
                        && !res.trim().is_empty()
                    {
                        println!("  resolution: {res}");
                    }
                }
                Ok(())
            }
            IssuesAction::Stats { dir, board, json } => {
                let bundle = load_workspace_bundle(&dir)?;
                let boards_filter = split_csv(board.as_deref());
                let summary = compute_issue_stats(&bundle, &boards_filter);
                if json {
                    println!("{}", serde_json::to_string_pretty(&summary)?);
                } else {
                    println!(
                        "Total: {} issues (open: {}, closed: {})",
                        summary.total, summary.open, summary.closed
                    );
                    for bd in &summary.boards {
                        let cols: Vec<String> = bd
                            .by_column
                            .iter()
                            .map(|(k, v)| format!("{k}={v}"))
                            .collect();
                        let prios: Vec<String> = bd
                            .by_priority
                            .iter()
                            .map(|(k, v)| format!("{k}={v}"))
                            .collect();
                        println!(
                            "  {} ({}) — total={} open={} closed={} | cols: [{}] | prio: [{}]",
                            bd.board_id,
                            bd.title,
                            bd.total,
                            bd.open,
                            bd.closed,
                            cols.join(", "),
                            prios.join(", ")
                        );
                    }
                }
                Ok(())
            }
            IssuesAction::Add {
                dir,
                board,
                title,
                column,
                priority,
                tags,
                desc,
                steps,
                target_ref,
                json,
            } => {
                let bundle = load_workspace_bundle(&dir)?;
                let tag_list: Vec<String> = tags
                    .unwrap_or_default()
                    .split(',')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
                let target = target_ref.as_deref().and_then(parse_cli_ref_target);
                let created = add_issue(
                    &dir,
                    &bundle.ir,
                    CreateIssueInput {
                        board_id: board,
                        title,
                        column,
                        priority: Some(priority),
                        tags: tag_list,
                        description: desc,
                        repro_steps: steps,
                        target,
                        author: None,
                    },
                )?;
                if json {
                    println!("{}", serde_json::to_string_pretty(&created)?);
                } else {
                    println!(
                        "Created {} [{}] ({}) {}",
                        created.id, created.board_id, created.column, created.title
                    );
                }
                Ok(())
            }
            IssuesAction::Update {
                dir,
                issue_ids,
                board,
                column,
                priority,
                title,
                desc,
                steps,
                tags,
                add_tag,
                remove_tag,
                target_ref,
                clear_ref,
                resolution,
                clear_resolution,
                json,
            } => {
                let bundle = load_workspace_bundle(&dir)?;
                let ids: Vec<String> = issue_ids
                    .iter()
                    .flat_map(|raw| split_csv(Some(raw.as_str())))
                    .collect();
                if ids.is_empty() {
                    anyhow::bail!("At least one issue ID is required");
                }
                let target_patch = if clear_ref {
                    Some(None)
                } else if let Some(ref raw_ref) = target_ref {
                    if raw_ref.trim().is_empty() {
                        Some(None)
                    } else {
                        match parse_cli_ref_target(raw_ref) {
                            Some(t) => Some(Some(t)),
                            None => anyhow::bail!(
                                "Invalid --ref '{}'. Expected @diagram or @diagram#element",
                                raw_ref
                            ),
                        }
                    }
                } else {
                    None
                };
                let res_patch = if clear_resolution {
                    Some(None)
                } else {
                    resolution.map(Some)
                };
                let base_patch = UpdateIssuePatch {
                    title,
                    board_id: board,
                    column,
                    priority,
                    tags: tags.map(|raw| split_csv(Some(&raw))),
                    add_tags: split_csv(add_tag.as_deref()),
                    remove_tags: split_csv(remove_tag.as_deref()),
                    description: desc,
                    repro_steps: steps.map(Some),
                    target: target_patch,
                    resolution: res_patch,
                };
                let mut updated_items = Vec::with_capacity(ids.len());
                for id in &ids {
                    match update_issue(&dir, &bundle.ir, id, base_patch.clone())? {
                        Some(updated) => updated_items.push(updated),
                        None => anyhow::bail!("Issue '{}' not found", id),
                    }
                }
                if json {
                    if updated_items.len() == 1 {
                        println!("{}", serde_json::to_string_pretty(&updated_items[0])?);
                    } else {
                        println!("{}", serde_json::to_string_pretty(&updated_items)?);
                    }
                } else {
                    for u in &updated_items {
                        println!(
                            "Updated {} [{} | {} | {}] {}",
                            u.id, u.board_id, u.column, u.priority, u.title
                        );
                    }
                }
                Ok(())
            }
            IssuesAction::Move {
                dir,
                column,
                issue_ids,
                resolution,
                clear_resolution,
                json,
            } => {
                let bundle = load_workspace_bundle(&dir)?;
                let ids: Vec<String> = issue_ids
                    .iter()
                    .flat_map(|raw| split_csv(Some(raw.as_str())))
                    .collect();
                if ids.is_empty() {
                    anyhow::bail!("At least one issue ID is required");
                }
                let res_patch = if clear_resolution {
                    Some(None)
                } else {
                    resolution.map(Some)
                };
                let base_patch = UpdateIssuePatch {
                    column: Some(column),
                    resolution: res_patch,
                    ..Default::default()
                };
                let mut updated_items = Vec::with_capacity(ids.len());
                for id in &ids {
                    match update_issue(&dir, &bundle.ir, id, base_patch.clone())? {
                        Some(updated) => updated_items.push(updated),
                        None => anyhow::bail!("Issue '{}' not found", id),
                    }
                }
                if json {
                    if updated_items.len() == 1 {
                        println!("{}", serde_json::to_string_pretty(&updated_items[0])?);
                    } else {
                        println!("{}", serde_json::to_string_pretty(&updated_items)?);
                    }
                } else {
                    for u in &updated_items {
                        println!(
                            "Moved {} -> {} [{} | {}] {}",
                            u.id, u.column, u.board_id, u.priority, u.title
                        );
                    }
                }
                Ok(())
            }
            IssuesAction::Delete { dir, issue_id } => {
                if delete_issue(&dir, &issue_id)? {
                    println!("Deleted issue {}", issue_id);
                    Ok(())
                } else {
                    anyhow::bail!("Issue '{}' not found in .arch/issues.json", issue_id)
                }
            }
        },
        Commands::Query {
            dir,
            list_tables: show_tables,
            table,
            id,
            wheres,
            status,
            query,
            select,
            sort,
            desc,
            offset,
            limit,
            count,
            stats,
            all_branches,
            json,
        } => {
            let bundle = load_workspace_bundle(&dir)?;
            if show_tables {
                let summaries = list_tables(&bundle);
                if json {
                    println!("{}", serde_json::to_string_pretty(&summaries)?);
                } else if summaries.is_empty() {
                    println!("No tables found.");
                } else {
                    for t in summaries {
                        println!(
                            "[{}] {} ({}/{} rows) | cols: {}",
                            t.id,
                            t.title,
                            t.active_rows,
                            t.total_rows,
                            t.columns.join(" | ")
                        );
                    }
                }
                return Ok(());
            }

            let parsed_wheres: Vec<WhereClause> = wheres
                .iter()
                .map(|w| WhereClause::parse(w))
                .collect::<Result<_>>()?;
            let filter = TableQueryFilter {
                tables: split_csv(table.as_deref()),
                row_ids: split_csv(id.as_deref()),
                wheres: parsed_wheres,
                statuses: split_csv(status.as_deref()),
                query,
                select: split_csv(select.as_deref()),
                sort,
                desc,
                include_inactive: all_branches,
                offset,
                limit,
            };

            if let Some(ref group_col) = stats {
                let st = compute_table_group_stats(&bundle, &filter, group_col);
                if json {
                    println!("{}", serde_json::to_string_pretty(&st)?);
                } else {
                    println!("Group by '{}' (total {} rows):", st.column, st.total_rows);
                    for (k, v) in st.groups {
                        println!("  {k}: {v}");
                    }
                }
                return Ok(());
            }

            let (rows, total) = query_table_rows(&bundle, &filter);
            if count {
                if json {
                    println!("{}", serde_json::json!({ "count": total }));
                } else {
                    println!("{total}");
                }
            } else if json {
                println!("{}", serde_json::to_string_pretty(&rows)?);
            } else if rows.is_empty() {
                println!("No matching rows found.");
            } else {
                for r in &rows {
                    println!("[{}#{}] {}", r.table_id, r.row_id, r.cells.join(" | "));
                }
                if rows.len() < total {
                    println!("-- showing {} of {} matched rows --", rows.len(), total);
                }
            }
            Ok(())
        }
        Commands::Export {
            dir,
            preset,
            format,
            no_svg,
            out,
        } => {
            let bundle = load_workspace_bundle(&dir)?;
            let mut decisions = bundle.state.decisions.clone();
            let mut active_preset = bundle.state.active_preset.clone();
            if let Some(pname) = preset {
                if let Some(p) = bundle.ir.presets.iter().find(|p| p.name == pname) {
                    for (k, v) in &p.values {
                        decisions.insert(k.clone(), v.clone());
                    }
                    active_preset = Some(p.name.clone());
                } else {
                    anyhow::bail!("Preset '{}' not found", pname);
                }
            }
            match format.as_str() {
                "zip" => {
                    let opts = ExportOptions {
                        include_svg: !no_svg,
                        include_html_shell: true,
                        include_comments: true,
                        preset_name: active_preset,
                    };
                    let export_bundle = build_export_bundle_with_issues(
                        &bundle.ir,
                        &decisions,
                        &bundle.comments,
                        &bundle.issues,
                        &opts,
                    );
                    let bytes = export_zip_bytes(&export_bundle)?;
                    let dest = out.unwrap_or_else(|| PathBuf::from(&export_bundle.zip_filename));
                    if let Some(parent) = dest.parent()
                        && !parent.as_os_str().is_empty()
                    {
                        fs::create_dir_all(parent)?;
                    }
                    fs::write(&dest, bytes)?;
                    println!(
                        "Exported {} ({} docs, {} svgs) to {}",
                        export_bundle.root_dir_name,
                        export_bundle.stats.doc_count,
                        export_bundle.stats.svg_count,
                        dest.display()
                    );
                }
                "bundle" => {
                    let opts = ExportOptions {
                        include_svg: !no_svg,
                        include_html_shell: true,
                        include_comments: true,
                        preset_name: active_preset,
                    };
                    let export_bundle = build_export_bundle_with_issues(
                        &bundle.ir,
                        &decisions,
                        &bundle.comments,
                        &bundle.issues,
                        &opts,
                    );
                    let dest = out.unwrap_or_else(|| PathBuf::from(&export_bundle.root_dir_name));
                    write_export_dir(&export_bundle, &dest)?;
                    println!(
                        "Exported {} ({} docs, {} svgs) to {}",
                        export_bundle.root_dir_name,
                        export_bundle.stats.doc_count,
                        export_bundle.stats.svg_count,
                        dest.display()
                    );
                }
                "json" => {
                    let content = serde_json::to_string_pretty(&bundle)?;
                    if let Some(path) = out {
                        fs::write(&path, content)?;
                        println!("Exported to {}", path.display());
                    } else {
                        print!("{}", content);
                    }
                }
                "md" => {
                    let content = export_markdown_with_issues(
                        &bundle.ir,
                        &decisions,
                        &bundle.comments,
                        &bundle.issues,
                    );
                    if let Some(path) = out {
                        fs::write(&path, content)?;
                        println!("Exported to {}", path.display());
                    } else {
                        print!("{}", content);
                    }
                }
                other => {
                    anyhow::bail!(
                        "Unsupported export format '{}'. Expected one of: zip, bundle, md, json",
                        other
                    );
                }
            }
            Ok(())
        }
        Commands::Init { dir, title } => {
            scaffold_starter_workspace(&dir, &title)?;
            println!("Initialized ArchDSL workspace at {}", dir.display());
            Ok(())
        }
        Commands::Gui { .. } | Commands::Dsl { .. } | Commands::Skill { .. } => unreachable!(),
    }
}

fn parse_cli_ref_target(raw: &str) -> Option<RefTarget> {
    let trimmed = raw.trim().trim_start_matches('@');
    if trimmed.is_empty() {
        return None;
    }
    if let Some((diagram, elem)) = trimmed.split_once('#') {
        Some(RefTarget {
            diagram: diagram.trim().to_string(),
            element: Some(elem.trim().to_string()).filter(|s| !s.is_empty()),
        })
    } else {
        Some(RefTarget {
            diagram: trimmed.to_string(),
            element: None,
        })
    }
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}

#[cfg(unix)]
async fn serve_unix_socket(router: axum::Router, sock_path: &std::path::Path) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;

    if let Some(parent) = sock_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    if std::fs::symlink_metadata(sock_path).is_ok() {
        let _ = std::fs::remove_file(sock_path);
    }
    let listener = tokio::net::UnixListener::bind(sock_path)?;
    let _ = std::fs::set_permissions(sock_path, std::fs::Permissions::from_mode(0o600));
    tracing::info!("arch server listening on unix://{}", sock_path.display());
    let res = axum::serve(listener, router)
        .with_graceful_shutdown(shutdown_signal())
        .await;
    let _ = std::fs::remove_file(sock_path);
    res?;
    Ok(())
}

#[cfg(not(unix))]
async fn serve_unix_socket(_router: axum::Router, _sock_path: &std::path::Path) -> Result<()> {
    anyhow::bail!("Unix domain sockets are only supported on Unix platforms")
}

fn resolve_skill_install_path(
    target: &str,
    dir: Option<PathBuf>,
    global: bool,
) -> Result<PathBuf> {
    if let Some(custom) = dir {
        if custom.file_name().is_some_and(|n| n == "SKILL.md") {
            return Ok(custom);
        }
        return Ok(custom.join("SKILL.md"));
    }

    let rel = match target.trim().to_ascii_lowercase().as_str() {
        "agents" | "codex" | "agy" => PathBuf::from(".agents/skills/arch/SKILL.md"),
        "claude" | "claude-code" => PathBuf::from(".claude/skills/arch/SKILL.md"),
        "cursor" => PathBuf::from(".cursor/skills/arch/SKILL.md"),
        other => {
            anyhow::bail!(
                "Unsupported skill target '{}'. Expected one of: agents, claude, cursor, codex (or pass --dir <path>)",
                other
            );
        }
    };

    if global {
        let home = std::env::var_os("HOME")
            .or_else(|| std::env::var_os("USERPROFILE"))
            .map(PathBuf::from)
            .ok_or_else(|| anyhow::anyhow!("Cannot resolve home directory for --global install"))?;
        Ok(home.join(rel))
    } else {
        Ok(rel)
    }
}

fn run_skill_command(action: SkillAction) -> Result<()> {
    match action {
        SkillAction::Print => {
            print!("{}", arch_skill_markdown());
            Ok(())
        }
        SkillAction::Install {
            target,
            dir,
            global,
            force,
        } => {
            let dest = resolve_skill_install_path(&target, dir, global)?;
            if dest.exists() && !force {
                anyhow::bail!(
                    "Skill file already exists at {} (pass --force to overwrite)",
                    dest.display()
                );
            }
            if let Some(parent) = dest.parent()
                && !parent.as_os_str().is_empty()
            {
                fs::create_dir_all(parent)?;
            }
            fs::write(&dest, arch_skill_markdown())?;
            println!("Installed Arch Agent Skill to {}", dest.display());
            Ok(())
        }
        SkillAction::Export { format, out } => match format.trim().to_ascii_lowercase().as_str() {
            "md" | "markdown" => {
                let dest = out.unwrap_or_else(|| PathBuf::from("SKILL.md"));
                if let Some(parent) = dest.parent()
                    && !parent.as_os_str().is_empty()
                {
                    fs::create_dir_all(parent)?;
                }
                fs::write(&dest, arch_skill_markdown())?;
                println!("Exported Arch Agent Skill to {}", dest.display());
                Ok(())
            }
            "zip" => {
                let dest = out.unwrap_or_else(|| PathBuf::from("arch-skill.zip"));
                if let Some(parent) = dest.parent()
                    && !parent.as_os_str().is_empty()
                {
                    fs::create_dir_all(parent)?;
                }
                let bytes = arch_skill_zip_bytes()?;
                fs::write(&dest, bytes)?;
                println!("Exported Arch Agent Skill bundle to {}", dest.display());
                Ok(())
            }
            other => {
                anyhow::bail!(
                    "Unsupported skill export format '{}'. Expected one of: md, zip",
                    other
                );
            }
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::CommandFactory;

    #[test]
    fn cli_definition_and_help_are_valid() {
        Cli::command().debug_assert();
        let help = Cli::command().render_long_help().to_string();
        assert!(help.contains("arch dsl"));
        assert!(help.contains("arch skill install"));
        assert!(help.contains("choice <decision>"));
    }

    #[test]
    fn skill_install_target_resolution_covers_standard_layouts() {
        assert_eq!(
            resolve_skill_install_path("agents", None, false).unwrap(),
            PathBuf::from(".agents/skills/arch/SKILL.md")
        );
        assert_eq!(
            resolve_skill_install_path("claude", None, false).unwrap(),
            PathBuf::from(".claude/skills/arch/SKILL.md")
        );
        assert_eq!(
            resolve_skill_install_path("cursor", None, false).unwrap(),
            PathBuf::from(".cursor/skills/arch/SKILL.md")
        );
        assert_eq!(
            resolve_skill_install_path("agents", Some(PathBuf::from("/tmp/custom-skill")), false)
                .unwrap(),
            PathBuf::from("/tmp/custom-skill/SKILL.md")
        );
        assert!(resolve_skill_install_path("unknown-agent", None, false).is_err());
    }
}
