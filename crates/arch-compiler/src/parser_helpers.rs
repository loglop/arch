use crate::lexer::{Token, TokenKind};
use arch_ir::{
    AlignRule, ConditionExpr, ContainerLayout, DecisionValue, Diagnostic, EdgeLayoutRule,
    LayoutSpec, OrderRule, PlaceRule, RankRule, RefTarget,
};

pub struct Parser<'a> {
    pub file: String,
    pub src: &'a str,
    pub tokens: Vec<Token>,
    pub pos: usize,
    pub diagnostics: Vec<Diagnostic>,
}

impl<'a> Parser<'a> {
    pub fn new(file: String, src: &'a str, tokens: Vec<Token>) -> Self {
        Self {
            file,
            src,
            tokens,
            pos: 0,
            diagnostics: Vec::new(),
        }
    }

    pub fn peek(&self) -> &Token {
        self.tokens
            .get(self.pos)
            .unwrap_or_else(|| self.tokens.last().expect("tokens must end with Eof"))
    }

    pub fn peek_n(&self, offset: usize) -> &Token {
        self.tokens
            .get(self.pos + offset)
            .unwrap_or_else(|| self.tokens.last().expect("tokens must end with Eof"))
    }

    pub fn skip_newlines(&mut self) {
        while matches!(self.peek().kind, TokenKind::Newline) {
            self.pos += 1;
        }
    }

    pub fn advance(&mut self) -> Token {
        let tok = self.peek().clone();
        if !matches!(tok.kind, TokenKind::Eof) {
            self.pos += 1;
        }
        tok
    }

    pub fn error_here(&mut self, msg: impl Into<String>) {
        let tok = self.peek().clone();
        self.diagnostics.push(Diagnostic {
            severity: "error".into(),
            file: self.file.clone(),
            line: tok.line,
            col: tok.col,
            message: msg.into(),
        });
    }

    pub fn eat(&mut self, kind: &TokenKind) -> bool {
        if &self.peek().kind == kind {
            self.pos += 1;
            true
        } else {
            false
        }
    }

    pub fn expect(&mut self, kind: &TokenKind, desc: &str) -> bool {
        self.skip_newlines();
        if &self.peek().kind == kind {
            self.pos += 1;
            true
        } else {
            self.error_here(format!("Expected {}, found {:?}", desc, self.peek().kind));
            false
        }
    }

    pub fn expect_ident(&mut self) -> Option<String> {
        self.skip_newlines();
        match &self.peek().kind {
            TokenKind::Ident(s) => {
                let v = s.clone();
                self.pos += 1;
                Some(v)
            }
            _ => {
                self.error_here(format!("Expected identifier, found {:?}", self.peek().kind));
                None
            }
        }
    }

    pub fn expect_string(&mut self) -> Option<String> {
        self.skip_newlines();
        match &self.peek().kind {
            TokenKind::String(s) => {
                let v = s.clone();
                self.pos += 1;
                Some(v)
            }
            _ => {
                self.error_here(format!("Expected string literal, found {:?}", self.peek().kind));
                None
            }
        }
    }

    pub fn expect_ident_or_string(&mut self) -> Option<String> {
        self.skip_newlines();
        match &self.peek().kind {
            TokenKind::Ident(s) | TokenKind::String(s) => {
                let v = s.clone();
                self.pos += 1;
                Some(v)
            }
            _ => {
                self.error_here(format!(
                    "Expected identifier or string, found {:?}",
                    self.peek().kind
                ));
                None
            }
        }
    }

    pub fn expect_number(&mut self) -> Option<f64> {
        self.skip_newlines();
        match self.peek().kind {
            TokenKind::Number(n) => {
                self.pos += 1;
                Some(n)
            }
            _ => {
                self.error_here(format!("Expected number, found {:?}", self.peek().kind));
                None
            }
        }
    }

    pub fn is_ident(&self, kw: &str) -> bool {
        matches!(&self.peek().kind, TokenKind::Ident(s) if s == kw)
    }

    pub fn eat_ident(&mut self, kw: &str) -> bool {
        if self.is_ident(kw) {
            self.pos += 1;
            true
        } else {
            false
        }
    }

    pub fn parse_string_or_ident_list(&mut self) -> Vec<String> {
        let mut out = Vec::new();
        self.skip_newlines();
        if !self.eat(&TokenKind::LBracket) {
            if let Some(v) = self.expect_ident_or_string() {
                out.push(v);
            }
            return out;
        }
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBracket) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            if let Some(v) = self.expect_ident_or_string() {
                out.push(v);
            } else {
                self.advance();
            }
            self.skip_newlines();
            self.eat(&TokenKind::Comma);
        }
        out
    }

    pub fn parse_ref_target(&mut self) -> Option<RefTarget> {
        self.skip_newlines();
        self.eat(&TokenKind::At);
        let first = self.expect_ident()?;
        if self.eat(&TokenKind::Hash) {
            let elem = self.expect_ident()?;
            Some(RefTarget {
                diagram: first,
                element: Some(elem),
            })
        } else {
            Some(RefTarget {
                diagram: first,
                element: None,
            })
        }
    }

    pub fn parse_ref_list(&mut self) -> Vec<RefTarget> {
        let mut out = Vec::new();
        self.skip_newlines();
        if self.eat(&TokenKind::LBracket) {
            loop {
                self.skip_newlines();
                if self.eat(&TokenKind::RBracket) || matches!(self.peek().kind, TokenKind::Eof) {
                    break;
                }
                if let Some(r) = self.parse_ref_target() {
                    out.push(r);
                } else {
                    self.advance();
                }
                self.skip_newlines();
                self.eat(&TokenKind::Comma);
            }
        } else if let Some(r) = self.parse_ref_target() {
            out.push(r);
        }
        out
    }

    pub fn parse_decision_value(&mut self) -> Option<DecisionValue> {
        self.skip_newlines();
        match &self.peek().kind {
            TokenKind::Ident(s) if s == "true" => {
                self.pos += 1;
                Some(DecisionValue::Bool(true))
            }
            TokenKind::Ident(s) if s == "false" => {
                self.pos += 1;
                Some(DecisionValue::Bool(false))
            }
            TokenKind::Ident(s) | TokenKind::String(s) => {
                let v = s.clone();
                self.pos += 1;
                Some(DecisionValue::String(v))
            }
            TokenKind::LBracket => Some(DecisionValue::List(self.parse_string_or_ident_list())),
            _ => {
                self.error_here(format!("Expected decision value, found {:?}", self.peek().kind));
                None
            }
        }
    }

    // ------------------------------------------------------------------------
    // Condition Expression Parser: OR -> AND -> UNARY -> ATOM
    // ------------------------------------------------------------------------
    pub fn parse_when_header(&mut self) -> Option<ConditionExpr> {
        self.skip_newlines();
        let has_paren = self.eat(&TokenKind::LParen);
        let expr = self.parse_or_expr()?;
        if has_paren {
            self.expect(&TokenKind::RParen, "')'");
        }
        Some(expr)
    }

    fn parse_or_expr(&mut self) -> Option<ConditionExpr> {
        let mut left = self.parse_and_expr()?;
        while self.eat(&TokenKind::OrOr) {
            let right = self.parse_and_expr()?;
            left = ConditionExpr::Or {
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Some(left)
    }

    fn parse_and_expr(&mut self) -> Option<ConditionExpr> {
        let mut left = self.parse_unary_expr()?;
        while self.eat(&TokenKind::AndAnd) {
            let right = self.parse_unary_expr()?;
            left = ConditionExpr::And {
                left: Box::new(left),
                right: Box::new(right),
            };
        }
        Some(left)
    }

    fn parse_unary_expr(&mut self) -> Option<ConditionExpr> {
        if self.eat(&TokenKind::Bang) {
            let inner = self.parse_unary_expr()?;
            return Some(ConditionExpr::Not {
                expr: Box::new(inner),
            });
        }
        if self.eat(&TokenKind::LParen) {
            let inner = self.parse_or_expr()?;
            self.expect(&TokenKind::RParen, "')'");
            return Some(inner);
        }
        let name = self.expect_ident()?;
        if self.eat(&TokenKind::EqEq) {
            let val = self.parse_decision_value()?;
            return Some(ConditionExpr::Eq { name, value: val });
        }
        if self.eat(&TokenKind::BangEq) {
            let val = self.parse_decision_value()?;
            return Some(ConditionExpr::Neq { name, value: val });
        }
        if self.eat_ident("in") {
            let values = self.parse_string_or_ident_list();
            return Some(ConditionExpr::In { name, values });
        }
        if self.eat_ident("not") && self.eat_ident("in") {
            let values = self.parse_string_or_ident_list();
            return Some(ConditionExpr::NotIn { name, values });
        }
        if self.eat_ident("contains") {
            let val = self.expect_ident_or_string()?;
            return Some(ConditionExpr::Contains { name, value: val });
        }
        Some(ConditionExpr::Var { name })
    }

    // ------------------------------------------------------------------------
    // Layout Block Parser: `layout { ... }`
    // ------------------------------------------------------------------------
    pub fn parse_layout_block(&mut self, spec: &mut LayoutSpec) {
        if !self.expect(&TokenKind::LBrace, "'{' after layout") {
            return;
        }
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            if self.eat_ident("order") {
                let scope = if self.eat(&TokenKind::LParen) {
                    let s = self.expect_ident();
                    self.expect(&TokenKind::RParen, "')'");
                    s
                } else {
                    None
                };
                self.eat(&TokenKind::Colon);
                let items = self.parse_string_or_ident_list();
                spec.orders.push(OrderRule { scope, items });
                continue;
            }
            if self.eat_ident("rank") {
                self.eat(&TokenKind::Dot);
                let kind = self.expect_ident().unwrap_or_else(|| "same".into());
                let items = self.parse_paren_ident_list();
                spec.ranks.push(RankRule { kind, items });
                continue;
            }
            if self.eat_ident("align") {
                self.eat(&TokenKind::Dot);
                let axis = self.expect_ident().unwrap_or_else(|| "top".into());
                let items = self.parse_paren_ident_list();
                spec.aligns.push(AlignRule { axis, items });
                continue;
            }
            if self.eat_ident("place") {
                if let (Some(node), Some(relation), Some(anchor)) = (
                    self.expect_ident(),
                    self.expect_ident(),
                    self.expect_ident(),
                ) {
                    let mut gap = None;
                    if self.eat(&TokenKind::LParen) {
                        while !self.eat(&TokenKind::RParen)
                            && !matches!(self.peek().kind, TokenKind::Eof)
                        {
                            if self.eat_ident("gap") {
                                self.eat(&TokenKind::Colon);
                                gap = self.expect_number();
                            } else {
                                self.advance();
                            }
                            self.eat(&TokenKind::Comma);
                        }
                    }
                    spec.placements.push(PlaceRule {
                        node,
                        relation,
                        anchor,
                        gap,
                    });
                }
                continue;
            }
            if self.eat_ident("edge") {
                self.parse_edge_layout_rule(spec);
                continue;
            }
            if self.eat_ident("canvas") {
                let mut cl = spec.canvas.clone().unwrap_or_default();
                self.parse_container_layout_props(&mut cl);
                spec.canvas = Some(cl);
                continue;
            }
            // Key: value scalar layout option or target block `P0 { ... }` / `S0_INIT { ... }`
            let Some(key) = self.expect_ident() else {
                self.advance();
                continue;
            };
            self.skip_newlines();
            if self.eat(&TokenKind::Colon) {
                if key == "mode" {
                    let mut cl = spec.canvas.clone().unwrap_or_default();
                    self.parse_mode_expr(&mut cl);
                    spec.canvas = Some(cl);
                } else {
                    let val = self.parse_loose_json_value();
                    spec.options.insert(key, val);
                }
                self.eat(&TokenKind::Comma);
            } else if matches!(self.peek().kind, TokenKind::LBrace) {
                self.parse_target_layout_block(key, spec);
            } else {
                self.error_here(format!("Unexpected layout rule '{}'", key));
                self.advance();
            }
        }
    }

    fn parse_paren_ident_list(&mut self) -> Vec<String> {
        let mut items = Vec::new();
        if self.eat(&TokenKind::LParen) {
            loop {
                self.skip_newlines();
                if self.eat(&TokenKind::RParen) || matches!(self.peek().kind, TokenKind::Eof) {
                    break;
                }
                if let Some(id) = self.expect_ident() {
                    items.push(id);
                } else {
                    self.advance();
                }
                self.eat(&TokenKind::Comma);
            }
        }
        items
    }

    fn parse_target_layout_block(&mut self, target: String, spec: &mut LayoutSpec) {
        if !self.expect(&TokenKind::LBrace, "'{'") {
            return;
        }
        let mut is_container = false;
        let mut cl = spec.containers.get(&target).cloned().unwrap_or_default();
        let mut nl = spec.nodes.get(&target).cloned().unwrap_or_default();
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            let Some(k) = self.expect_ident() else {
                self.advance();
                continue;
            };
            self.eat(&TokenKind::Colon);
            match k.as_str() {
                "mode" => {
                    is_container = true;
                    self.parse_mode_expr(&mut cl);
                }
                "dir" | "direction" => {
                    is_container = true;
                    cl.dir = self.expect_ident_or_string();
                }
                "cols" => {
                    is_container = true;
                    cl.cols = self.expect_number().map(|n| n as u32);
                }
                "rows" => {
                    is_container = true;
                    cl.rows = self.expect_number().map(|n| n as u32);
                }
                "gap" => {
                    is_container = true;
                    cl.gap = self.parse_pair_or_single_f64();
                }
                "align" => {
                    is_container = true;
                    cl.align = self.expect_ident_or_string();
                }
                "max_width" => {
                    is_container = true;
                    cl.max_width = self.expect_number();
                }
                "width" => {
                    self.skip_newlines();
                    match self.peek().kind {
                        TokenKind::Number(n) => {
                            self.pos += 1;
                            nl.width = Some(n);
                            cl.width = Some(format!("{}px", n));
                        }
                        _ => {
                            is_container = true;
                            cl.width = self.expect_ident_or_string();
                        }
                    }
                }
                "min_height" => nl.min_height = self.expect_number(),
                "at" => nl.at = self.parse_pair_or_single_f64(),
                "span" => {
                    if let Some([a, b]) = self.parse_pair_or_single_f64() {
                        nl.span = Some([a as u32, b as u32]);
                    }
                }
                "z_index" => nl.z_index = self.expect_number().map(|n| n as i32),
                _ => {
                    let _ = self.parse_loose_json_value();
                }
            }
            self.eat(&TokenKind::Comma);
        }
        if is_container {
            spec.containers.insert(target, cl);
        } else {
            spec.nodes.insert(target, nl);
        }
    }

    pub fn parse_container_layout_props(&mut self, cl: &mut ContainerLayout) {
        if !self.expect(&TokenKind::LBrace, "'{'") {
            return;
        }
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            let Some(k) = self.expect_ident() else {
                self.advance();
                continue;
            };
            self.eat(&TokenKind::Colon);
            match k.as_str() {
                "mode" => self.parse_mode_expr(cl),
                "dir" | "direction" => cl.dir = self.expect_ident_or_string(),
                "cols" => cl.cols = self.expect_number().map(|n| n as u32),
                "rows" => cl.rows = self.expect_number().map(|n| n as u32),
                "gap" => cl.gap = self.parse_pair_or_single_f64(),
                "align" => cl.align = self.expect_ident_or_string(),
                "width" => cl.width = self.expect_ident_or_string(),
                "max_width" => cl.max_width = self.expect_number(),
                "unit" => cl.unit = self.expect_number(),
                _ => {
                    let _ = self.parse_loose_json_value();
                }
            }
            self.eat(&TokenKind::Comma);
        }
    }

    pub fn parse_mode_expr(&mut self, cl: &mut ContainerLayout) {
        let Some(mode) = self.expect_ident() else {
            return;
        };
        cl.mode = Some(mode);
        if self.eat(&TokenKind::LParen) {
            loop {
                self.skip_newlines();
                if self.eat(&TokenKind::RParen) || matches!(self.peek().kind, TokenKind::Eof) {
                    break;
                }
                if let TokenKind::Number(n) = self.peek().kind {
                    self.pos += 1;
                    cl.cols = Some(n as u32);
                } else if let Some(arg_k) = self.expect_ident() {
                    self.eat(&TokenKind::Colon);
                    match arg_k.as_str() {
                        "dir" | "direction" | "axis" => cl.dir = self.expect_ident_or_string(),
                        "cols" => cl.cols = self.expect_number().map(|n| n as u32),
                        "rows" => cl.rows = self.expect_number().map(|n| n as u32),
                        "gap" => cl.gap = self.parse_pair_or_single_f64(),
                        "align" => cl.align = self.expect_ident_or_string(),
                        "unit" => cl.unit = self.expect_number(),
                        _ => {
                            let _ = self.parse_loose_json_value();
                        }
                    }
                } else {
                    self.advance();
                }
                self.eat(&TokenKind::Comma);
            }
        }
    }

    fn parse_edge_layout_rule(&mut self, spec: &mut LayoutSpec) {
        if !self.expect(&TokenKind::LParen, "'(' after edge") {
            return;
        }
        let Some(from_node) = self.expect_ident() else {
            return;
        };
        // Consume any arrow operator
        if matches!(
            self.peek().kind,
            TokenKind::ArrowSolid
                | TokenKind::ArrowStrong
                | TokenKind::ArrowDashed
                | TokenKind::ArrowBoth
                | TokenKind::ArrowHidden
        ) {
            self.advance();
        }
        let Some(to_node) = self.expect_ident() else {
            return;
        };
        self.expect(&TokenKind::RParen, "')'");
        let mut rule = EdgeLayoutRule {
            from_node,
            to_node,
            ..Default::default()
        };
        if self.expect(&TokenKind::LBrace, "'{'") {
            loop {
                self.skip_newlines();
                if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                    break;
                }
                let Some(k) = self.expect_ident() else {
                    self.advance();
                    continue;
                };
                self.eat(&TokenKind::Colon);
                match k.as_str() {
                    "from" => rule.from_port = self.expect_ident_or_string(),
                    "to" => rule.to_port = self.expect_ident_or_string(),
                    "route" => rule.route = self.expect_ident_or_string(),
                    "label_pos" => rule.label_pos = self.expect_number(),
                    "detour" => {
                        rule.detour_dir = self.expect_ident();
                        if self.eat(&TokenKind::LParen) {
                            rule.detour_px = self.expect_number();
                            self.expect(&TokenKind::RParen, "')'");
                        }
                    }
                    "via" => {
                        if self.eat(&TokenKind::LBracket) {
                            loop {
                                self.skip_newlines();
                                if self.eat(&TokenKind::RBracket)
                                    || matches!(self.peek().kind, TokenKind::Eof)
                                {
                                    break;
                                }
                                if let Some(pt) = self.parse_pair_or_single_f64() {
                                    rule.via.push(pt);
                                } else {
                                    self.advance();
                                }
                                self.eat(&TokenKind::Comma);
                            }
                        }
                    }
                    _ => {
                        let _ = self.parse_loose_json_value();
                    }
                }
                self.eat(&TokenKind::Comma);
            }
        }
        spec.edges.push(rule);
    }

    pub fn parse_pair_or_single_f64(&mut self) -> Option<[f64; 2]> {
        self.skip_newlines();
        if self.eat(&TokenKind::LBracket) {
            let a = self.expect_number()?;
            self.eat(&TokenKind::Comma);
            let b = self.expect_number().unwrap_or(a);
            self.expect(&TokenKind::RBracket, "']'");
            Some([a, b])
        } else {
            let a = self.expect_number()?;
            Some([a, a])
        }
    }

    pub fn parse_loose_json_value(&mut self) -> serde_json::Value {
        self.skip_newlines();
        match &self.peek().kind {
            TokenKind::String(s) => {
                let v = s.clone();
                self.pos += 1;
                serde_json::Value::String(v)
            }
            TokenKind::Number(n) => {
                let v = *n;
                self.pos += 1;
                serde_json::json!(v)
            }
            TokenKind::Ident(s) if s == "true" => {
                self.pos += 1;
                serde_json::Value::Bool(true)
            }
            TokenKind::Ident(s) if s == "false" => {
                self.pos += 1;
                serde_json::Value::Bool(false)
            }
            TokenKind::Ident(s) => {
                let v = s.clone();
                self.pos += 1;
                serde_json::Value::String(v)
            }
            TokenKind::LBracket => {
                self.pos += 1;
                let mut arr = Vec::new();
                loop {
                    self.skip_newlines();
                    if self.eat(&TokenKind::RBracket)
                        || matches!(self.peek().kind, TokenKind::Eof)
                    {
                        break;
                    }
                    arr.push(self.parse_loose_json_value());
                    self.eat(&TokenKind::Comma);
                }
                serde_json::Value::Array(arr)
            }
            _ => {
                self.advance();
                serde_json::Value::Null
            }
        }
    }
}
