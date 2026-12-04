use arch_ir::SourceSpan;

#[derive(Debug, Clone, PartialEq)]
pub enum TokenKind {
    Ident(String),
    String(String),
    Number(f64),
    // Punctuation
    LBrace,
    RBrace,
    LBracket,
    RBracket,
    LParen,
    RParen,
    Colon,
    Comma,
    Dot,
    DotDot,
    Eq,
    At,
    Hash,
    Pipe,
    // Logical & comparison
    EqEq,
    BangEq,
    AndAnd,
    OrOr,
    Bang,
    // Diagram arrows & connectors
    ArrowSolid,   // ->
    ArrowStrong,  // ==>
    ArrowDashed,  // -.->
    ArrowBoth,    // <->
    ArrowHidden,  // ~~~
    SeqSync,      // ->>
    SeqAsync,     // -->>
    ErCard(String), // 1--1, 1--N, N--1, N--M
    // Raw pipe table line (`| cell | ... | #R1 @when(...)`)
    TableRow(String),
    Newline,
    Eof,
}

#[derive(Debug, Clone)]
pub struct Token {
    pub kind: TokenKind,
    pub line: usize,
    pub col: usize,
    pub offset: usize,
}

impl Token {
    pub fn span(&self, file: &str) -> SourceSpan {
        SourceSpan {
            file: file.to_string(),
            line: self.line,
            col: self.col,
        }
    }
}

pub fn tokenize(src: &str) -> Result<Vec<Token>, (usize, usize, String)> {
    let chars: Vec<(usize, char)> = src.char_indices().collect();
    let mut i = 0;
    let mut line = 1usize;
    let mut col = 1usize;
    let mut tokens = Vec::new();

    let peek = |idx: usize| -> Option<char> { chars.get(idx).map(|(_, c)| *c) };
    let starts_with = |idx: usize, pat: &str| -> bool {
        if let Some((byte_off, _)) = chars.get(idx) {
            src[*byte_off..].starts_with(pat)
        } else {
            false
        }
    };

    while i < chars.len() {
        let (byte_off, ch) = chars[i];

        // Whitespace (preserve newlines for table / statement boundaries)
        if ch == ' ' || ch == '\t' || ch == '\r' {
            i += 1;
            col += 1;
            continue;
        }
        if ch == '\n' {
            tokens.push(Token {
                kind: TokenKind::Newline,
                line,
                col,
                offset: byte_off,
            });
            i += 1;
            line += 1;
            col = 1;
            continue;
        }

        // Line comment
        if starts_with(i, "//") {
            while i < chars.len() && chars[i].1 != '\n' {
                i += 1;
                col += 1;
            }
            continue;
        }

        // Block comment
        if starts_with(i, "/*") {
            let start_line = line;
            let start_col = col;
            i += 2;
            col += 2;
            let mut closed = false;
            while i < chars.len() {
                if starts_with(i, "*/") {
                    i += 2;
                    col += 2;
                    closed = true;
                    break;
                }
                if chars[i].1 == '\n' {
                    line += 1;
                    col = 1;
                } else {
                    col += 1;
                }
                i += 1;
            }
            if !closed {
                return Err((start_line, start_col, "Unterminated block comment".into()));
            }
            continue;
        }

        // Triple-quoted multiline string """..."""
        if starts_with(i, "\"\"\"") {
            let start_line = line;
            let start_col = col;
            i += 3;
            col += 3;
            let mut buf = String::new();
            let mut closed = false;
            while i < chars.len() {
                if starts_with(i, "\"\"\"") {
                    i += 3;
                    col += 3;
                    closed = true;
                    break;
                }
                let c = chars[i].1;
                buf.push(c);
                if c == '\n' {
                    line += 1;
                    col = 1;
                } else {
                    col += 1;
                }
                i += 1;
            }
            if !closed {
                return Err((
                    start_line,
                    start_col,
                    "Unterminated triple-quoted string".into(),
                ));
            }
            tokens.push(Token {
                kind: TokenKind::String(dedent_block(&buf)),
                line: start_line,
                col: start_col,
                offset: byte_off,
            });
            continue;
        }

        // Quoted string "..." or '...'
        if ch == '"' || ch == '\'' {
            let quote = ch;
            let start_line = line;
            let start_col = col;
            i += 1;
            col += 1;
            let mut buf = String::new();
            let mut closed = false;
            while i < chars.len() {
                let c = chars[i].1;
                if c == '\\' && i + 1 < chars.len() {
                    let next = chars[i + 1].1;
                    match next {
                        'n' => buf.push('\n'),
                        't' => buf.push('\t'),
                        'r' => buf.push('\r'),
                        '"' => buf.push('"'),
                        '\'' => buf.push('\''),
                        '\\' => buf.push('\\'),
                        other => {
                            buf.push('\\');
                            buf.push(other);
                        }
                    }
                    i += 2;
                    col += 2;
                    continue;
                }
                if c == quote {
                    i += 1;
                    col += 1;
                    closed = true;
                    break;
                }
                if c == '\n' {
                    return Err((start_line, start_col, "Unterminated string literal".into()));
                }
                buf.push(c);
                i += 1;
                col += 1;
            }
            if !closed {
                return Err((start_line, start_col, "Unterminated string literal".into()));
            }
            tokens.push(Token {
                kind: TokenKind::String(buf),
                line: start_line,
                col: start_col,
                offset: byte_off,
            });
            continue;
        }

        // Pipe table row at start of line (`| ... | ...`)
        if ch == '|' && (tokens.is_empty() || matches!(tokens.last().map(|t| &t.kind), Some(TokenKind::Newline))) {
            let start_col = col;
            let rest = &src[byte_off..];
            let line_len = rest.find('\n').unwrap_or(rest.len());
            let raw = rest[..line_len].trim_end().to_string();
            let char_count = raw.chars().count();
            tokens.push(Token {
                kind: TokenKind::TableRow(raw),
                line,
                col: start_col,
                offset: byte_off,
            });
            i += char_count;
            col += char_count;
            continue;
        }

        // Multi-char operators & arrows (longest match first)
        let multi: &[(&str, TokenKind)] = &[
            ("-.->", TokenKind::ArrowDashed),
            ("-->>", TokenKind::SeqAsync),
            ("==>", TokenKind::ArrowStrong),
            ("<->", TokenKind::ArrowBoth),
            ("~~~", TokenKind::ArrowHidden),
            ("->>", TokenKind::SeqSync),
            ("1--1", TokenKind::ErCard("1--1".into())),
            ("1--N", TokenKind::ErCard("1--N".into())),
            ("N--1", TokenKind::ErCard("N--1".into())),
            ("N--M", TokenKind::ErCard("N--M".into())),
            ("1--n", TokenKind::ErCard("1--N".into())),
            ("n--1", TokenKind::ErCard("N--1".into())),
            ("n--m", TokenKind::ErCard("N--M".into())),
            ("->", TokenKind::ArrowSolid),
            ("==", TokenKind::EqEq),
            ("!=", TokenKind::BangEq),
            ("&&", TokenKind::AndAnd),
            ("||", TokenKind::OrOr),
            ("..", TokenKind::DotDot),
        ];

        let mut matched_multi = false;
        for (pat, kind) in multi {
            if starts_with(i, pat) {
                // Ensure ER cardinality isn't prefix of an identifier
                if matches!(kind, TokenKind::ErCard(_)) {
                    let after = i + pat.chars().count();
                    if peek(after).is_some_and(is_ident_continue) {
                        continue;
                    }
                }
                let len = pat.chars().count();
                tokens.push(Token {
                    kind: kind.clone(),
                    line,
                    col,
                    offset: byte_off,
                });
                i += len;
                col += len;
                matched_multi = true;
                break;
            }
        }
        if matched_multi {
            continue;
        }

        // Single-char punctuation
        let single = match ch {
            '{' => Some(TokenKind::LBrace),
            '}' => Some(TokenKind::RBrace),
            '[' => Some(TokenKind::LBracket),
            ']' => Some(TokenKind::RBracket),
            '(' => Some(TokenKind::LParen),
            ')' => Some(TokenKind::RParen),
            ':' => Some(TokenKind::Colon),
            ',' => Some(TokenKind::Comma),
            '.' => Some(TokenKind::Dot),
            '=' => Some(TokenKind::Eq),
            '@' => Some(TokenKind::At),
            '#' => Some(TokenKind::Hash),
            '|' => Some(TokenKind::Pipe),
            '!' => Some(TokenKind::Bang),
            _ => None,
        };
        if let Some(kind) = single {
            tokens.push(Token {
                kind,
                line,
                col,
                offset: byte_off,
            });
            i += 1;
            col += 1;
            continue;
        }

        // Numbers (including negative numbers only if digit follows '-')
        if ch.is_ascii_digit()
            || (ch == '-' && peek(i + 1).is_some_and(|c| c.is_ascii_digit()))
        {
            let start_col = col;
            let mut s = String::new();
            s.push(ch);
            i += 1;
            col += 1;
            while i < chars.len() {
                let c = chars[i].1;
                if c.is_ascii_digit() || (c == '.' && peek(i + 1) != Some('.')) {
                    s.push(c);
                    i += 1;
                    col += 1;
                } else {
                    break;
                }
            }
            // If immediately followed by identifier unit like `2h` or `30m`, treat as ident
            if peek(i).is_some_and(is_ident_start) {
                while i < chars.len() && is_ident_continue(chars[i].1) {
                    s.push(chars[i].1);
                    i += 1;
                    col += 1;
                }
                tokens.push(Token {
                    kind: TokenKind::Ident(s),
                    line,
                    col: start_col,
                    offset: byte_off,
                });
            } else {
                let n: f64 = s
                    .parse()
                    .map_err(|_| (line, start_col, format!("Invalid number '{}'", s)))?;
                tokens.push(Token {
                    kind: TokenKind::Number(n),
                    line,
                    col: start_col,
                    offset: byte_off,
                });
            }
            continue;
        }

        // Identifiers (ASCII + Unicode CJK for Chinese badges/labels, allowing `-` inside ident when not arrow)
        if is_ident_start(ch) {
            let start_col = col;
            let mut s = String::new();
            while i < chars.len() {
                let c = chars[i].1;
                if c == '-' {
                    // Stop before arrows: ->, ->>, -.->, -->>
                    if starts_with(i, "->") || starts_with(i, "-.") || starts_with(i, "--") {
                        break;
                    }
                    if peek(i + 1).is_some_and(is_ident_continue) {
                        s.push(c);
                        i += 1;
                        col += 1;
                        continue;
                    }
                    break;
                }
                if is_ident_continue(c) {
                    s.push(c);
                    i += 1;
                    col += 1;
                } else {
                    break;
                }
            }
            tokens.push(Token {
                kind: TokenKind::Ident(s),
                line,
                col: start_col,
                offset: byte_off,
            });
            continue;
        }

        return Err((line, col, format!("Unexpected character '{}'", ch)));
    }

    tokens.push(Token {
        kind: TokenKind::Eof,
        line,
        col,
        offset: src.len(),
    });
    Ok(tokens)
}

fn is_ident_start(c: char) -> bool {
    c.is_alphabetic() || c == '_'
}

fn is_ident_continue(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

fn dedent_block(s: &str) -> String {
    let trimmed = s.strip_prefix('\n').unwrap_or(s);
    let lines: Vec<&str> = trimmed.lines().collect();
    let min_indent = lines
        .iter()
        .filter(|l| !l.trim().is_empty())
        .map(|l| l.chars().take_while(|c| *c == ' ' || *c == '\t').count())
        .min()
        .unwrap_or(0);
    lines
        .into_iter()
        .map(|l| {
            if l.len() >= min_indent {
                &l[min_indent..]
            } else {
                l.trim_start()
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
        .trim_end()
        .to_string()
}
