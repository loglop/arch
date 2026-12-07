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
}
