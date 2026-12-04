use anyhow::Result;
use rust_embed::Embed;
use std::fs;
use std::path::Path;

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
