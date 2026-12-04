use super::ExportBundle;
use anyhow::{Context, Result};
#[cfg(feature = "fs")]
use std::fs;
use std::io::{Cursor, Write};
#[cfg(feature = "fs")]
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

/// Package the complete `ExportBundle` into an in-memory UTF-8 PKZIP archive.
/// All entries are nested under `<root_dir_name>/` to avoid tar-bomb / zip-bomb extraction.
pub fn export_zip_bytes(bundle: &ExportBundle) -> Result<Vec<u8>> {
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut writer = ZipWriter::new(&mut cursor);
        let options = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Deflated)
            .unix_permissions(0o644);

        for file in &bundle.files {
            let entry_path = format!("{}/{}", bundle.root_dir_name, file.rel_path);
            writer
                .start_file(&entry_path, options)
                .with_context(|| format!("Failed adding zip entry {entry_path}"))?;
            writer
                .write_all(&file.content)
                .with_context(|| format!("Failed writing zip entry {entry_path}"))?;
        }
        writer.finish().context("Failed finalizing zip archive")?;
    }
    Ok(cursor.into_inner())
}

/// Write the `ExportBundle` directly into a target directory on disk.
#[cfg(feature = "fs")]
pub fn write_export_dir(bundle: &ExportBundle, out_dir: &Path) -> Result<()> {
    fs::create_dir_all(out_dir)
        .with_context(|| format!("Failed creating export dir {}", out_dir.display()))?;
    for file in &bundle.files {
        let dest = out_dir.join(&file.rel_path);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)
                .with_context(|| format!("Failed creating parent dir {}", parent.display()))?;
        }
        fs::write(&dest, &file.content)
            .with_context(|| format!("Failed writing {}", dest.display()))?;
    }
    Ok(())
}
