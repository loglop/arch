use serde::{Deserialize, Serialize};

/// 静态媒体引用（图片整图/裁切/瓦片切片，或内联音频），统一通过工作区声明的受控 `asset <mount>` 挂载解析。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaRefIr {
    /// "image" | "audio"
    pub kind: String,
    pub mount: String,
    pub path: String,
    /// 像素级矩形裁切 `[x, y, w, h]`
    #[serde(default)]
    pub crop: Option<[u32; 4]>,
    /// 等距瓦片图集索引 `[index, cols, size]`
    #[serde(default)]
    pub tile: Option<[u32; 3]>,
    /// 网格切片 `[col, row, cell_w, cell_h]`
    #[serde(default)]
    pub grid: Option<[u32; 4]>,
    /// 可选缩放倍率（默认 1.0）
    #[serde(default)]
    pub scale: Option<f32>,
    /// 像素图最近邻渲染开关
    #[serde(default)]
    pub pixelated: bool,
    /// 可选说明文字或音频显示名称
    #[serde(default)]
    pub label: Option<String>,
}

/// 静态媒体扩展名白名单与对应 MIME 类型；禁止通过资产接口读取源码、配置或密钥文件。
pub fn media_mime_for_path(path: &str) -> Option<&'static str> {
    let ext = path.rsplit('.').next()?.to_ascii_lowercase();
    match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "svg" => Some("image/svg+xml"),
        "wav" => Some("audio/wav"),
        "mp3" => Some("audio/mpeg"),
        "ogg" => Some("audio/ogg"),
        "m4a" => Some("audio/mp4"),
        _ => None,
    }
}

/// 校验媒体类型与文件扩展名大类是否一致（图片只能引用 image/*，音频只能引用 audio/*）。
pub fn media_kind_matches_mime(kind: &str, mime: &str) -> bool {
    match kind {
        "image" => mime.starts_with("image/"),
        "audio" => mime.starts_with("audio/"),
        _ => false,
    }
}

/// 从任意单元格或文档文本中提取全部内联 `@img(...)` 与 `@audio(...)` 引用。
pub fn parse_inline_media_refs(text: &str) -> Vec<MediaRefIr> {
    let mut out = Vec::new();
    let bytes = text.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        let rest = &text[i..];
        let (kind, prefix_len) = if rest.starts_with("@img(") {
            ("image", 5)
        } else if rest.starts_with("@audio(") {
            ("audio", 7)
        } else {
            // Advance by one UTF-8 char
            if let Some(ch) = rest.chars().next() {
                i += ch.len_utf8();
            } else {
                break;
            }
            continue;
        };

        let start_inner = i + prefix_len;
        if let Some(end_paren) = find_matching_paren(text, start_inner) {
            let inner = &text[start_inner..end_paren];
            if let Some(m) = parse_media_args(kind, inner) {
                out.push(m);
            }
            i = end_paren + 1;
        } else {
            i = start_inner;
        }
    }
    out
}

/// 解析单个独立 `@img(...)` 或 `@audio(...)` 表达式。
pub fn parse_single_media_ref(text: &str) -> Option<MediaRefIr> {
    let trimmed = text.trim();
    let refs = parse_inline_media_refs(trimmed);
    refs.into_iter().next()
}

fn find_matching_paren(s: &str, start: usize) -> Option<usize> {
    let mut depth = 1usize;
    let mut in_quote: Option<char> = None;
    let mut escaped = false;
    for (rel, ch) in s[start..].char_indices() {
        if let Some(q) = in_quote {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == q {
                in_quote = None;
            }
            continue;
        }
        match ch {
            '"' | '\'' => in_quote = Some(ch),
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth == 0 {
                    return Some(start + rel);
                }
            }
            _ => {}
        }
    }
    None
}

fn split_top_level_commas(s: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut start = 0usize;
    let mut bracket_depth = 0usize;
    let mut in_quote: Option<char> = None;
    let mut escaped = false;
    for (idx, ch) in s.char_indices() {
        if let Some(q) = in_quote {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == q {
                in_quote = None;
            }
            continue;
        }
        match ch {
            '"' | '\'' => in_quote = Some(ch),
            '[' | '(' => bracket_depth += 1,
            ']' | ')' => bracket_depth = bracket_depth.saturating_sub(1),
            ',' if bracket_depth == 0 => {
                let seg = s[start..idx].trim();
                if !seg.is_empty() {
                    parts.push(seg);
                }
                start = idx + 1;
            }
            _ => {}
        }
    }
    let tail = s[start..].trim();
    if !tail.is_empty() {
        parts.push(tail);
    }
    parts
}

fn unquote(s: &str) -> String {
    let t = s.trim();
    if t.len() >= 2
        && ((t.starts_with('"') && t.ends_with('"')) || (t.starts_with('\'') && t.ends_with('\'')))
    {
        t[1..t.len() - 1]
            .replace("\\\"", "\"")
            .replace("\\'", "'")
            .replace("\\\\", "\\")
    } else {
        t.to_string()
    }
}

fn parse_u32_vec(s: &str) -> Option<Vec<u32>> {
    let inner = s.trim().strip_prefix('[')?.strip_suffix(']')?;
    let mut nums = Vec::new();
    for part in inner.split(',') {
        let p = part.trim();
        if p.is_empty() {
            continue;
        }
        nums.push(p.parse::<u32>().ok()?);
    }
    Some(nums)
}

fn parse_media_args(kind: &str, inner: &str) -> Option<MediaRefIr> {
    let parts = split_top_level_commas(inner);
    if parts.len() < 2 {
        return None;
    }
    let mount = unquote(parts[0]);
    let path = unquote(parts[1]);
    if mount.is_empty() || path.is_empty() {
        return None;
    }

    let mut media = MediaRefIr {
        kind: kind.to_string(),
        mount,
        path,
        crop: None,
        tile: None,
        grid: None,
        scale: None,
        pixelated: false,
        label: None,
    };

    for seg in &parts[2..] {
        let Some((raw_k, raw_v)) = seg.split_once(':') else {
            continue;
        };
        let key = raw_k.trim();
        let val = raw_v.trim();
        match key {
            "crop" => {
                if let Some(v) = parse_u32_vec(val)
                    && v.len() == 4
                {
                    media.crop = Some([v[0], v[1], v[2], v[3]]);
                }
            }
            "tile" => {
                if let Some(v) = parse_u32_vec(val)
                    && v.len() == 3
                {
                    media.tile = Some([v[0], v[1], v[2]]);
                }
            }
            "grid" => {
                if let Some(v) = parse_u32_vec(val)
                    && v.len() == 4
                {
                    media.grid = Some([v[0], v[1], v[2], v[3]]);
                }
            }
            "scale" => {
                if let Ok(s) = val.parse::<f32>()
                    && s.is_finite()
                    && s > 0.0
                {
                    media.scale = Some(s);
                }
            }
            "pixelated" => {
                media.pixelated = matches!(val, "true" | "1");
            }
            "label" | "alt" => {
                media.label = Some(unquote(val));
            }
            _ => {}
        }
    }

    Some(media)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_inline_img_and_audio_refs() {
        let s = r#"图标 @img(assets, "sheets/icons.png", crop: [16, 32, 24, 24], scale: 2, pixelated: true) 音效 @audio(assets, "sfx/beep.wav", label: "提示音")"#;
        let refs = parse_inline_media_refs(s);
        assert_eq!(refs.len(), 2);
        assert_eq!(refs[0].kind, "image");
        assert_eq!(refs[0].mount, "assets");
        assert_eq!(refs[0].path, "sheets/icons.png");
        assert_eq!(refs[0].crop, Some([16, 32, 24, 24]));
        assert_eq!(refs[0].scale, Some(2.0));
        assert!(refs[0].pixelated);

        assert_eq!(refs[1].kind, "audio");
        assert_eq!(refs[1].mount, "assets");
        assert_eq!(refs[1].path, "sfx/beep.wav");
        assert_eq!(refs[1].label.as_deref(), Some("提示音"));
    }
}
