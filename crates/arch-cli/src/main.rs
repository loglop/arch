mod dsl_help;
mod http_server;

use anyhow::Result;
use arch_app::AppDispatcher;
use arch_assets::scaffold_starter_workspace;
use arch_compiler::compile_workspace_dir;
use arch_runtime::{
    build_export_bundle, default_data_dir, enrich_comments, export_markdown, export_zip_bytes,
    load_workspace_bundle, update_comment, write_export_dir, ExportOptions,
};
use clap::{Parser, Subcommand};
use std::fs;
use std::net::SocketAddr;
use std::path::PathBuf;

const ROOT_AFTER_HELP: &str = "\
ARCHDSL QUICK HELP (FOR AGENTS WITHOUT SOURCE CONTEXT):
  arch dsl --list              List all built-in ArchDSL reference topics
  arch dsl <topic>             Inspect one topic (e.g. choice, graph, layout, er, timeline, workflow)
  arch dsl                     Print the complete ArchDSL syntax & best-practice manual
  arch dsl --json [topic]      Output structured JSON reference for programmatic consumption

AGENT EDITING LOOP:
  1. arch dsl <topic>                          # Check exact DSL syntax before authoring
  2. arch check <dir> --json                   # Static syntax + cross-ref + choice coverage gate
  3. arch comments <dir> --open --json         # Fetch open review comments with exact file:line spans
  4. arch resolve <dir> <id> --note \"...\"      # Mark addressed comments resolved
  5. arch export <dir> --format zip -o ./out.zip # Export offline Markdown tree + SVG + HTML shell ZIP

KEY MODELING RULE (BRANCH-AS-NODE):
  Model mutually exclusive branches as explicit nodes inside `choice <decision> { option <val> { ... } }`.
  Inline `when { ... }` overrides inside a node are disallowed so every branch remains visible on canvas.";

#[derive(Parser)]
#[command(
    name = "arch",
    version,
    about = "Stateful Architecture Studio — Custom ArchDSL compiler, interactive decision sandbox, and Agent comment loop",
    long_about = "Stateful Architecture Studio — Single-binary ArchDSL compiler, zero-port native WebView desktop app, HTTP/SSE server, and self-documented Agent CLI.\n\nAgents without access to arch source code can run `arch dsl --list` or `arch dsl <topic>` to query full ArchDSL syntax, validation rules, and workflow conventions.",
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
    /// Start self-contained HTTP/SSE server for reverse-proxy or browser access
    #[command(
        after_long_help = "EXAMPLES:\n  arch serve --host 127.0.0.1 --port 4180 --workspace ./my-arch"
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
    /// Query built-in ArchDSL syntax manual, modeling rules, and Agent workflow (no source context required)
    #[command(
        aliases = ["syntax", "guide"],
        after_long_help = "EXAMPLES:\n  arch dsl --list\n  arch dsl choice\n  arch dsl graph\n  arch dsl workflow\n  arch dsl --json layout"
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
    /// Compile and statically validate all .arch files in a workspace (exits non-zero on errors)
    #[command(
        after_long_help = "CHECKS PERFORMED:\n  - Lexing & recursive-descent parsing across all .arch files (workspace.arch loaded first)\n  - Decision / preset / option symbol validation\n  - Branch-as-Node enforcement (disallows inline node `when` overrides; warns on missing `choice` options or merged `in`/`||` nodes)\n  - Edge endpoint and cross-diagram `@diagram#element` reference checks\n\nEXAMPLES:\n  arch check ./my-arch --json"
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
        after_long_help = "EXAMPLES:\n  arch comments ./my-arch --open --json"
    )]
    Comments {
        /// Path to the ArchDSL workspace directory
        dir: PathBuf,
        /// Only include unresolved (open) comments
        #[arg(long)]
        open: bool,
        /// Emit machine-readable JSON array
        #[arg(long)]
        json: bool,
    },
    /// Mark a review comment as resolved (with optional resolution note)
    #[command(
        after_long_help = "EXAMPLES:\n  arch resolve ./my-arch cmt_01 --note \"Split into choice options\""
    )]
    Resolve {
        /// Path to the ArchDSL workspace directory
        dir: PathBuf,
        /// Comment ID returned by `arch comments`
        comment_id: String,
        /// Optional human-readable resolution note recorded in .arch/comments.json
        #[arg(long)]
        note: Option<String>,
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
}

fn main() -> Result<()> {
    tracing_subscriber::fmt()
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
                        "views": ir.views.len(),
                        "diagnostics": ir.diagnostics,
                    }))?
                );
            } else {
                println!(
                    "[arch check] {} — {} files, {} decisions, {} graphs, {} tables, {} diagnostics",
                    ir.meta.title,
                    ir.files.len(),
                    ir.decisions.len(),
                    ir.graphs.len(),
                    ir.tables.len(),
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
        Commands::Comments { dir, open, json } => {
            let bundle = load_workspace_bundle(&dir)?;
            let list = enrich_comments(&bundle.ir, &bundle.comments, open);
            if json {
                println!("{}", serde_json::to_string_pretty(&list)?);
            } else if list.is_empty() {
                println!("No comments found.");
            } else {
                for c in list {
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
            }
            Ok(())
        }
        Commands::Resolve {
            dir,
            comment_id,
            note,
        } => {
            match update_comment(&dir, &comment_id, Some("resolved".into()), None, note)? {
                Some(c) => println!("Resolved comment {}", c.id),
                None => anyhow::bail!("Comment '{}' not found", comment_id),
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
                    let export_bundle =
                        build_export_bundle(&bundle.ir, &decisions, &bundle.comments, &opts);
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
                    let export_bundle =
                        build_export_bundle(&bundle.ir, &decisions, &bundle.comments, &opts);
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
                    let content = export_markdown(&bundle.ir, &decisions, &bundle.comments);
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
        Commands::Gui { .. } | Commands::Dsl { .. } => unreachable!(),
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

#[cfg(test)]
mod tests {
    use super::*;
    use clap::CommandFactory;

    #[test]
    fn cli_definition_and_help_are_valid() {
        Cli::command().debug_assert();
        let help = Cli::command().render_long_help().to_string();
        assert!(help.contains("arch dsl"));
        assert!(help.contains("choice <decision>"));
    }
}
