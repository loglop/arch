use anyhow::Result;
use rust_embed::Embed;
use std::fs;
use std::io::{Cursor, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

/// 单一真相源：编译期嵌入的通用 Agent Skill 文档（`skills/arch/SKILL.md`）。
pub const ARCH_SKILL_MD: &str = include_str!("../../../skills/arch/SKILL.md");

#[derive(Embed)]
#[folder = "../../dist/web/"]
#[allow_missing = true]
pub struct EmbeddedWebUi;

#[derive(Embed)]
#[folder = "../../dist/mcp-ui/"]
#[allow_missing = true]
pub struct EmbeddedMcpUi;

const FALLBACK_MCP_HTML: &str = r#"<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Arch Preview</title></head>
<body style="font-family:system-ui,-apple-system,sans-serif;padding:16px;color:#1f2937;">
  <h3>Arch Preview MCP App bundle missing</h3>
  <p>Run <code>npm --prefix ui run build:mcp</code> and rebuild <code>arch</code>.</p>
</body>
</html>"#;

/// Load an embedded single-file MCP App HTML bundle, allowing an env-var file path override
/// (e.g. `ARCH_MCP_APP_HTML`) for fast local UI iteration.
pub fn get_mcp_html(file_name: &str, env_override: &str) -> String {
    if let Ok(path) = std::env::var(env_override) {
        let trimmed = path.trim();
        if !trimmed.is_empty()
            && let Ok(content) = fs::read_to_string(trimmed)
            && !content.trim().is_empty()
        {
            return content;
        }
    }
    if let Some(file) = EmbeddedMcpUi::get(file_name)
        && let Ok(text) = std::str::from_utf8(&file.data)
        && !text.trim().is_empty()
    {
        return text.to_string();
    }
    FALLBACK_MCP_HTML.to_string()
}

pub fn get_web_asset(path: &str) -> Option<(Vec<u8>, String)> {
    let trimmed = path.trim_start_matches('/');
    let rel = if trimmed.is_empty() {
        "index.html"
    } else {
        trimmed
    };

    if let Some(file) = EmbeddedWebUi::get(rel) {
        let mime = mime_guess::from_path(rel)
            .first_or_octet_stream()
            .essence_str()
            .to_string();
        return Some((file.data.into_owned(), mime));
    }

    if !rel.starts_with("assets/")
        && !rel.starts_with("api/")
        && let Some(index) = EmbeddedWebUi::get("index.html")
    {
        return Some((
            index.data.into_owned(),
            "text/html; charset=utf-8".to_string(),
        ));
    }
    None
}

pub fn scaffold_starter_workspace(dir: &Path, title: &str) -> Result<()> {
    fs::create_dir_all(dir)?;
    for (rel_path, content) in arch_ir::starter_workspace_files(title) {
        let dest = dir.join(rel_path);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(dest, content)?;
    }
    Ok(())
}

/// 返回内置的通用 Agent Skill Markdown 全文。
pub fn arch_skill_markdown() -> &'static str {
    ARCH_SKILL_MD
}

/// 将内置 Agent Skill 打包为包含 `arch/SKILL.md` 的确定性 ZIP 字节流。
pub fn arch_skill_zip_bytes() -> Result<Vec<u8>> {
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut writer = ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Deflated)
            .unix_permissions(0o644);
        writer.start_file("arch/SKILL.md", opts)?;
        writer.write_all(ARCH_SKILL_MD.as_bytes())?;
        writer.finish()?;
    }
    Ok(cursor.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_skill_has_frontmatter_and_core_commands() {
        let md = arch_skill_markdown();
        assert!(md.starts_with("---\n"));
        assert!(md.contains("name: arch"));
        assert!(md.contains("arch dsl"));
        assert!(md.contains("arch check"));
        assert!(md.contains("arch comments"));
        assert!(md.contains("arch issues"));
        assert!(md.contains("arch query"));
    }

    #[test]
    fn embedded_skill_zip_is_valid() {
        let bytes = arch_skill_zip_bytes().expect("skill zip should build");
        assert!(bytes.starts_with(b"PK\x03\x04"));
        assert!(bytes.len() > 100);
    }

    #[test]
    fn embedded_mcp_preview_html_is_bundled_or_falls_back_cleanly() {
        let html = get_mcp_html("preview.html", "ARCH_MCP_APP_HTML_UNUSED");
        assert!(html.contains("<!doctype html") || html.contains("<!DOCTYPE html"));
        if EmbeddedMcpUi::get("preview.html").is_some() {
            assert!(!html.contains("Arch Preview MCP App bundle missing"));
        } else {
            assert!(html.contains("Arch Preview MCP App bundle missing"));
        }
    }
}
