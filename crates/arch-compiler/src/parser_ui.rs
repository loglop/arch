use crate::lexer::TokenKind;
use crate::parser::combine_when;
use crate::parser_helpers::Parser;
use arch_ir::{
    ConditionExpr, NodeChoiceMeta, RefTarget, UiChoiceGroupIr, UiIr, UiNodeIr, UiScreenIr,
    UiTableDataIr,
};

const UI_NODE_KINDS: &[&str] = &[
    // Containers
    "header",
    "sidebar",
    "main",
    "footer",
    "row",
    "col",
    "grid",
    "card",
    "section",
    "tabs",
    "tab",
    // Display
    "heading",
    "text",
    "badge",
    "stat",
    "alert",
    "list",
    "table",
    "avatar",
    "image",
    "divider",
    "empty",
    "skeleton",
    // Navigation
    "nav",
    "breadcrumb",
    "pagination",
    // Form / Action
    "button",
    "input",
    "textarea",
    "select",
    "switch",
    "checkbox",
    "radio",
    "search",
];

pub fn is_ui_node_kind(name: &str) -> bool {
    UI_NODE_KINDS.contains(&name)
}

fn is_inline_items_kind(kind: &str) -> bool {
    matches!(kind, "nav" | "breadcrumb" | "list")
}

fn is_string_items_kind(kind: &str) -> bool {
    matches!(
        kind,
        "nav" | "breadcrumb" | "list" | "select" | "radio" | "tabs"
    )
}

impl<'a> Parser<'a> {
    // ========================================================================
    // Interactive UI Wireframe / Prototype (`ui`)
    // ========================================================================
    pub fn parse_ui_block(&mut self) -> Option<UiIr> {
        let span = self.peek().span(&self.file);
        let id = self.expect_ident()?;
        let title = if matches!(self.peek().kind, TokenKind::String(_)) {
            self.expect_string().unwrap_or_else(|| id.clone())
        } else {
            id.clone()
        };
        let mut ui = UiIr {
            id,
            title: title.clone(),
            screens: Vec::new(),
            choices: Vec::new(),
            span: Some(span.clone()),
        };
        if !self.expect(&TokenKind::LBrace, "'{'") {
            return Some(ui);
        }

        let mut default_screen = UiScreenIr {
            id: "default".to_string(),
            title,
            device: "desktop".to_string(),
            badges: Vec::new(),
            note: None,
            links: Vec::new(),
            code: Vec::new(),
            code_refs: Vec::new(),
            when: None,
            choice: None,
            children: Vec::new(),
            span: Some(span),
        };
        let mut default_screen_touched = false;
        let mut node_counter = 0usize;

        self.parse_ui_top_body(
            &mut ui,
            &mut default_screen,
            &mut default_screen_touched,
            &mut node_counter,
            None,
            None,
        );

        if !default_screen.children.is_empty() || (ui.screens.is_empty() && default_screen_touched) {
            ui.screens.insert(0, default_screen);
        }

        Some(ui)
    }

    fn parse_ui_top_body(
        &mut self,
        ui: &mut UiIr,
        default_screen: &mut UiScreenIr,
        default_screen_touched: &mut bool,
        node_counter: &mut usize,
        active_when: Option<&ConditionExpr>,
        active_choice: Option<&NodeChoiceMeta>,
    ) {
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            if self.eat_ident("screen") {
                if let Some(screen) = self.parse_ui_screen_block(
                    &ui.id.clone(),
                    &mut ui.choices,
                    node_counter,
                    active_when,
                    active_choice,
                ) {
                    ui.screens.push(screen);
                }
                continue;
            }
            if self.eat_ident("when") {
                if let Some(cond) = self.parse_when_header() {
                    let combined = combine_when(active_when, &cond);
                    if self.expect(&TokenKind::LBrace, "'{' after when") {
                        self.parse_ui_top_body(
                            ui,
                            default_screen,
                            default_screen_touched,
                            node_counter,
                            Some(&combined),
                            active_choice,
                        );
                    }
                    self.skip_newlines();
                    if self.eat_ident("else") {
                        let neg = ConditionExpr::Not {
                            expr: Box::new(cond),
                        };
                        let else_combined = combine_when(active_when, &neg);
                        if self.expect(&TokenKind::LBrace, "'{' after else") {
                            self.parse_ui_top_body(
                                ui,
                                default_screen,
                                default_screen_touched,
                                node_counter,
                                Some(&else_combined),
                                active_choice,
                            );
                        }
                    }
                }
                continue;
            }
            if self.eat_ident("choice") {
                self.parse_ui_top_choice(
                    ui,
                    default_screen,
                    default_screen_touched,
                    node_counter,
                    active_when,
                );
                continue;
            }

            // Screen-level metadata directly inside `ui { ... }` (single-screen shorthand)
            if matches!(self.peek_n(1).kind, TokenKind::Colon)
                && let TokenKind::Ident(k) = self.peek().kind.clone()
                && self.apply_screen_property(&k, default_screen)
            {
                *default_screen_touched = true;
                self.eat(&TokenKind::Comma);
                continue;
            }

            // Single-screen shorthand: UI component/container directly inside `ui { ... }`
            if let TokenKind::Ident(name) = &self.peek().kind
                && is_ui_node_kind(name)
            {
                let ui_id = ui.id.clone();
                if let Some(node) = self.parse_ui_node(
                    &ui_id,
                    Some("default"),
                    &mut ui.choices,
                    node_counter,
                    active_when,
                    active_choice,
                ) {
                    default_screen.children.push(node);
                    *default_screen_touched = true;
                }
                self.eat(&TokenKind::Comma);
                continue;
            }

            self.error_here(format!("Unexpected token inside ui: {:?}", self.peek().kind));
            self.advance();
        }
    }

    fn parse_ui_top_choice(
        &mut self,
        ui: &mut UiIr,
        default_screen: &mut UiScreenIr,
        default_screen_touched: &mut bool,
        node_counter: &mut usize,
        active_when: Option<&ConditionExpr>,
    ) {
        let span = self.peek().span(&self.file);
        let Some(decision_id) = self.expect_ident() else {
            return;
        };
        if !self.expect(&TokenKind::LBrace, "'{' after choice decision") {
            return;
        }
        let choice_idx = ui.choices.len();
        let choice_id = format!("choice_{}_{}", choice_idx, decision_id);
        ui.choices.push(UiChoiceGroupIr {
            id: choice_id.clone(),
            decision: decision_id.clone(),
            screen: None,
            options: Vec::new(),
            span: Some(span),
        });
        let prev_default_len = default_screen.children.len();
        let prev_screens_len = ui.screens.len();
        let mut options = Vec::new();
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            if self.eat_ident("option") {
                if let Some(opt_val) = self.parse_decision_value() {
                    let opt_str = opt_val.as_str().unwrap_or_default().to_string();
                    options.push(opt_str.clone());
                    let cond = ConditionExpr::Eq {
                        name: decision_id.clone(),
                        value: opt_val,
                    };
                    let combined = combine_when(active_when, &cond);
                    let meta = NodeChoiceMeta {
                        choice_id: choice_id.clone(),
                        decision: decision_id.clone(),
                        option: opt_str,
                    };
                    if self.expect(&TokenKind::LBrace, "'{' after choice option") {
                        self.parse_ui_top_body(
                            ui,
                            default_screen,
                            default_screen_touched,
                            node_counter,
                            Some(&combined),
                            Some(&meta),
                        );
                    }
                }
                continue;
            }
            self.error_here(format!(
                "Expected 'option <value> {{ ... }}' inside choice '{}', found {:?}",
                decision_id,
                self.peek().kind
            ));
            self.advance();
        }

        let screen = if default_screen.children.len() > prev_default_len
            && ui.screens.len() == prev_screens_len
        {
            Some("default".to_string())
        } else {
            None
        };

        ui.choices[choice_idx].screen = screen;
        ui.choices[choice_idx].options = options;
    }

    fn parse_ui_screen_block(
        &mut self,
        ui_id: &str,
        choices: &mut Vec<UiChoiceGroupIr>,
        node_counter: &mut usize,
        active_when: Option<&ConditionExpr>,
        active_choice: Option<&NodeChoiceMeta>,
    ) -> Option<UiScreenIr> {
        let span = self.peek().span(&self.file);
        let id = self.expect_ident()?;
        let title = if matches!(self.peek().kind, TokenKind::String(_)) {
            self.expect_string().unwrap_or_else(|| id.clone())
        } else {
            id.clone()
        };
        let badges = if matches!(self.peek().kind, TokenKind::LBracket) {
            self.parse_string_or_ident_list()
        } else {
            Vec::new()
        };

        let mut screen = UiScreenIr {
            id: id.clone(),
            title,
            device: "desktop".to_string(),
            badges,
            note: None,
            links: Vec::new(),
            code: Vec::new(),
            code_refs: Vec::new(),
            when: active_when.cloned(),
            choice: active_choice.cloned(),
            children: Vec::new(),
            span: Some(span),
        };

        if !self.expect(&TokenKind::LBrace, "'{' after screen") {
            return Some(screen);
        }

        self.parse_ui_screen_body(ui_id, &mut screen, choices, node_counter);
        Some(screen)
    }

    fn parse_ui_screen_body(
        &mut self,
        ui_id: &str,
        screen: &mut UiScreenIr,
        choices: &mut Vec<UiChoiceGroupIr>,
        node_counter: &mut usize,
    ) {
        let screen_id = screen.id.clone();
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            if self.eat_ident("when") {
                self.parse_ui_children_when(
                    ui_id,
                    Some(&screen_id),
                    &mut screen.children,
                    choices,
                    node_counter,
                    None,
                    None,
                );
                continue;
            }
            if self.eat_ident("choice") {
                self.parse_ui_children_choice(
                    ui_id,
                    Some(&screen_id),
                    &mut screen.children,
                    choices,
                    node_counter,
                    None,
                );
                continue;
            }
            if matches!(self.peek_n(1).kind, TokenKind::Colon)
                && let TokenKind::Ident(k) = self.peek().kind.clone()
                && self.apply_screen_property(&k, screen)
            {
                self.eat(&TokenKind::Comma);
                continue;
            }
            if let TokenKind::Ident(name) = &self.peek().kind
                && is_ui_node_kind(name)
            {
                if let Some(node) = self.parse_ui_node(
                    ui_id,
                    Some(&screen_id),
                    choices,
                    node_counter,
                    None,
                    None,
                ) {
                    screen.children.push(node);
                }
                self.eat(&TokenKind::Comma);
                continue;
            }

            self.error_here(format!(
                "Unexpected token inside screen '{}': {:?}",
                screen.id,
                self.peek().kind
            ));
            self.advance();
        }
    }

    fn apply_screen_property(&mut self, key: &str, screen: &mut UiScreenIr) -> bool {
        if !matches!(
            key,
            "device" | "title" | "note" | "badge" | "badges" | "link" | "links" | "code"
        ) {
            return false;
        }
        self.advance(); // key
        self.eat(&TokenKind::Colon);
        match key {
            "device" => {
                if let Some(d) = self.expect_ident_or_string() {
                    screen.device = d;
                }
            }
            "title" => {
                if let Some(t) = self.expect_string() {
                    screen.title = t;
                }
            }
            "note" => screen.note = self.expect_string(),
            "badge" | "badges" => {
                screen.badges.extend(self.parse_string_or_ident_list());
            }
            "link" | "links" => {
                screen.links.extend(self.parse_ref_list());
            }
            "code" => {
                screen.code.extend(self.parse_string_or_ident_list());
            }
            _ => {}
        }
        true
    }

    #[allow(clippy::too_many_arguments)]
    fn parse_ui_children_block(
        &mut self,
        ui_id: &str,
        screen_id: Option<&str>,
        children: &mut Vec<UiNodeIr>,
        choices: &mut Vec<UiChoiceGroupIr>,
        node_counter: &mut usize,
        active_when: Option<&ConditionExpr>,
        active_choice: Option<&NodeChoiceMeta>,
    ) {
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            if self.eat_ident("when") {
                self.parse_ui_children_when(
                    ui_id,
                    screen_id,
                    children,
                    choices,
                    node_counter,
                    active_when,
                    active_choice,
                );
                continue;
            }
            if self.eat_ident("choice") {
                self.parse_ui_children_choice(
                    ui_id,
                    screen_id,
                    children,
                    choices,
                    node_counter,
                    active_when,
                );
                continue;
            }
            if let TokenKind::Ident(name) = &self.peek().kind
                && is_ui_node_kind(name)
            {
                if let Some(node) = self.parse_ui_node(
                    ui_id,
                    screen_id,
                    choices,
                    node_counter,
                    active_when,
                    active_choice,
                ) {
                    children.push(node);
                }
                self.eat(&TokenKind::Comma);
                continue;
            }
            self.error_here(format!(
                "Unexpected token inside ui block: {:?}",
                self.peek().kind
            ));
            self.advance();
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn parse_ui_children_when(
        &mut self,
        ui_id: &str,
        screen_id: Option<&str>,
        children: &mut Vec<UiNodeIr>,
        choices: &mut Vec<UiChoiceGroupIr>,
        node_counter: &mut usize,
        active_when: Option<&ConditionExpr>,
        active_choice: Option<&NodeChoiceMeta>,
    ) {
        if let Some(cond) = self.parse_when_header() {
            let combined = combine_when(active_when, &cond);
            if self.expect(&TokenKind::LBrace, "'{' after when") {
                self.parse_ui_children_block(
                    ui_id,
                    screen_id,
                    children,
                    choices,
                    node_counter,
                    Some(&combined),
                    active_choice,
                );
            }
            self.skip_newlines();
            if self.eat_ident("else") {
                let neg = ConditionExpr::Not {
                    expr: Box::new(cond),
                };
                let else_combined = combine_when(active_when, &neg);
                if self.expect(&TokenKind::LBrace, "'{' after else") {
                    self.parse_ui_children_block(
                        ui_id,
                        screen_id,
                        children,
                        choices,
                        node_counter,
                        Some(&else_combined),
                        active_choice,
                    );
                }
            }
        }
    }

    fn parse_ui_children_choice(
        &mut self,
        ui_id: &str,
        screen_id: Option<&str>,
        children: &mut Vec<UiNodeIr>,
        choices: &mut Vec<UiChoiceGroupIr>,
        node_counter: &mut usize,
        active_when: Option<&ConditionExpr>,
    ) {
        let span = self.peek().span(&self.file);
        let Some(decision_id) = self.expect_ident() else {
            return;
        };
        if !self.expect(&TokenKind::LBrace, "'{' after choice decision") {
            return;
        }
        let choice_idx = choices.len();
        let choice_id = format!("choice_{}_{}", choice_idx, decision_id);
        choices.push(UiChoiceGroupIr {
            id: choice_id.clone(),
            decision: decision_id.clone(),
            screen: screen_id.map(str::to_string),
            options: Vec::new(),
            span: Some(span),
        });
        let mut options = Vec::new();
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            if self.eat_ident("option") {
                if let Some(opt_val) = self.parse_decision_value() {
                    let opt_str = opt_val.as_str().unwrap_or_default().to_string();
                    options.push(opt_str.clone());
                    let cond = ConditionExpr::Eq {
                        name: decision_id.clone(),
                        value: opt_val,
                    };
                    let combined = combine_when(active_when, &cond);
                    let meta = NodeChoiceMeta {
                        choice_id: choice_id.clone(),
                        decision: decision_id.clone(),
                        option: opt_str,
                    };
                    if self.expect(&TokenKind::LBrace, "'{' after choice option") {
                        self.parse_ui_children_block(
                            ui_id,
                            screen_id,
                            children,
                            choices,
                            node_counter,
                            Some(&combined),
                            Some(&meta),
                        );
                    }
                }
                continue;
            }
            self.error_here(format!(
                "Expected 'option <value> {{ ... }}' inside choice '{}', found {:?}",
                decision_id,
                self.peek().kind
            ));
            self.advance();
        }
        choices[choice_idx].options = options;
    }

    fn parse_ui_node(
        &mut self,
        ui_id: &str,
        screen_id: Option<&str>,
        choices: &mut Vec<UiChoiceGroupIr>,
        node_counter: &mut usize,
        active_when: Option<&ConditionExpr>,
        active_choice: Option<&NodeChoiceMeta>,
    ) -> Option<UiNodeIr> {
        let span = self.peek().span(&self.file);
        let kind = self.expect_ident()?;

        let mut node = UiNodeIr {
            id: String::new(),
            explicit_id: false,
            kind: kind.clone(),
            label: None,
            value: None,
            sub: None,
            variant: None,
            size: None,
            cols: None,
            gap: None,
            span_cols: None,
            align: None,
            placeholder: None,
            required: false,
            checked: false,
            disabled: false,
            active: None,
            icon: None,
            items: Vec::new(),
            table: None,
            media: None,
            go: None,
            badges: Vec::new(),
            note: None,
            links: Vec::new(),
            code: Vec::new(),
            code_refs: Vec::new(),
            when: active_when.cloned(),
            choice: active_choice.cloned(),
            children: Vec::new(),
            span: Some(span),
        };

        // 1. Optional parenthesized args right after kind: `row(cols: "2fr 1fr", gap: 12, align: center)`
        if self.eat(&TokenKind::LParen) {
            self.parse_ui_node_paren_args(ui_id, &mut node);
        }

        // 2. Optional explicit ID on the same line: `#id` or bare identifier before label/body
        if self.eat(&TokenKind::Hash) {
            if let Some(id) = self.expect_ident_same_line() {
                node.id = id;
                node.explicit_id = true;
            }
        } else if let TokenKind::Ident(ident) = self.peek().kind.clone() {
            self.advance();
            node.id = ident;
            node.explicit_id = true;
        }

        // 3. Optional quoted label string (and optional second quoted value string, e.g. `stat "Orders" "1,284"`)
        if matches!(self.peek().kind, TokenKind::String(_)) {
            node.label = self.expect_string();
            if matches!(self.peek().kind, TokenKind::String(_)) {
                node.value = self.expect_string();
            }
        }

        // 4. Optional inline `@img(...)` on same line (e.g. `image hero @img(assets, "hero.png")`)
        if matches!(self.peek().kind, TokenKind::At) {
            node.media = self.parse_media_ref_value();
        }

        // 5. Optional trailing `#id` after label if not yet explicitly named
        if !node.explicit_id
            && self.eat(&TokenKind::Hash)
            && let Some(id) = self.expect_ident_same_line()
        {
            node.id = id;
            node.explicit_id = true;
        }

        // 6. Optional inline `[...]` lists on same line (inline items and/or badges)
        if matches!(self.peek().kind, TokenKind::LBracket) {
            let first_elem_is_string = self.bracket_starts_with_string();
            let list1 = self.parse_string_or_ident_list();
            if matches!(self.peek().kind, TokenKind::LBracket) {
                // Two bracket lists on the header: first is items, second is badges
                node.items = list1;
                node.badges = self.parse_string_or_ident_list();
            } else if (is_inline_items_kind(&kind)
                && (node.label.is_none() || first_elem_is_string))
                || (is_string_items_kind(&kind) && first_elem_is_string)
            {
                node.items = list1;
            } else {
                node.badges = list1;
            }
        }

        // 7. Optional trailing `#id` after brackets if not yet explicitly named
        if !node.explicit_id
            && self.eat(&TokenKind::Hash)
            && let Some(id) = self.expect_ident_same_line()
        {
            node.id = id;
            node.explicit_id = true;
        }

        // Assign deterministic auto ID when no explicit ID was provided
        if !node.explicit_id {
            *node_counter += 1;
            node.id = format!("n_{}_{}", kind, *node_counter);
        }

        // 8. Optional `{ ... }` body (allow `{` on same line or next line)
        let has_body = if matches!(self.peek().kind, TokenKind::LBrace) {
            true
        } else {
            let mut look = 0usize;
            while matches!(self.peek_n(look).kind, TokenKind::Newline) {
                look += 1;
            }
            matches!(self.peek_n(look).kind, TokenKind::LBrace)
        };

        if has_body {
            self.skip_newlines();
            if self.eat(&TokenKind::LBrace) {
                self.parse_ui_node_body(ui_id, screen_id, &mut node, choices, node_counter);
            }
        }

        Some(node)
    }

    fn expect_ident_same_line(&mut self) -> Option<String> {
        match &self.peek().kind {
            TokenKind::Ident(s) => {
                let v = s.clone();
                self.pos += 1;
                Some(v)
            }
            _ => {
                self.error_here(format!(
                    "Expected identifier after '#', found {:?}",
                    self.peek().kind
                ));
                None
            }
        }
    }

    fn bracket_starts_with_string(&self) -> bool {
        let mut idx = 1usize;
        while matches!(self.peek_n(idx).kind, TokenKind::Newline) {
            idx += 1;
        }
        matches!(self.peek_n(idx).kind, TokenKind::String(_))
    }

    fn parse_ui_node_paren_args(&mut self, ui_id: &str, node: &mut UiNodeIr) {
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RParen) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            // Positional numeric shorthand, e.g. `grid(3, gap: 12)`
            if let TokenKind::Number(n) = self.peek().kind {
                self.pos += 1;
                node.cols = Some(format_number_str(n));
                self.eat(&TokenKind::Comma);
                continue;
            }
            let Some(k) = self.expect_ident() else {
                self.advance();
                continue;
            };
            let has_colon = self.eat(&TokenKind::Colon);
            match k.as_str() {
                "cols" => node.cols = self.parse_ui_scalar_string(),
                "gap" => node.gap = self.expect_number().map(|n| n.max(0.0).round() as u32),
                "span" | "span_cols" => {
                    node.span_cols = self.expect_number().map(|n| n.max(0.0).round() as u32);
                }
                "align" => node.align = self.expect_ident_or_string(),
                "size" => node.size = self.expect_ident_or_string(),
                "variant" => node.variant = self.expect_ident_or_string(),
                "active" => node.active = self.parse_ui_scalar_string(),
                "icon" => node.icon = self.expect_ident_or_string(),
                "placeholder" => node.placeholder = self.expect_string(),
                "required" => {
                    node.required = if has_colon {
                        self.parse_ui_bool().unwrap_or(true)
                    } else {
                        true
                    };
                }
                "checked" => {
                    node.checked = if has_colon {
                        self.parse_ui_bool().unwrap_or(true)
                    } else {
                        true
                    };
                }
                "disabled" => {
                    node.disabled = if has_colon {
                        self.parse_ui_bool().unwrap_or(true)
                    } else {
                        true
                    };
                }
                "go" => node.go = self.parse_ui_go_target(ui_id),
                _ => {
                    if has_colon {
                        let _ = self.parse_loose_json_value();
                    }
                }
            }
            self.eat(&TokenKind::Comma);
        }
    }

    fn parse_ui_node_body(
        &mut self,
        ui_id: &str,
        screen_id: Option<&str>,
        node: &mut UiNodeIr,
        choices: &mut Vec<UiChoiceGroupIr>,
        node_counter: &mut usize,
    ) {
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }

            // Pipe table rows (`| col1 | col2 |`)
            if let TokenKind::TableRow(raw) = self.peek().kind.clone() {
                self.advance();
                if let Some(cells) = parse_ui_table_row(&raw) {
                    node.table
                        .get_or_insert_with(UiTableDataIr::default)
                        .rows
                        .push(cells);
                }
                continue;
            }

            if self.eat_ident("when") {
                self.parse_ui_children_when(
                    ui_id,
                    screen_id,
                    &mut node.children,
                    choices,
                    node_counter,
                    None,
                    None,
                );
                continue;
            }
            if self.eat_ident("choice") {
                self.parse_ui_children_choice(
                    ui_id,
                    screen_id,
                    &mut node.children,
                    choices,
                    node_counter,
                    None,
                );
                continue;
            }

            // Property (`key: value`) vs bare boolean flag vs child UI node
            if let TokenKind::Ident(ident) = self.peek().kind.clone() {
                let next_is_colon = matches!(self.peek_n(1).kind, TokenKind::Colon);

                // Bare boolean flag shorthand: `required`, `checked`, `disabled`
                if !next_is_colon && matches!(ident.as_str(), "required" | "checked" | "disabled") {
                    self.advance();
                    match ident.as_str() {
                        "required" => node.required = true,
                        "checked" => node.checked = true,
                        "disabled" => node.disabled = true,
                        _ => {}
                    }
                    self.eat(&TokenKind::Comma);
                    continue;
                }

                // Explicit `key: value` property
                if next_is_colon {
                    self.advance(); // key
                    self.advance(); // ':'
                    self.apply_ui_node_property(ui_id, &ident, node);
                    self.eat(&TokenKind::Comma);
                    continue;
                }

                // Child UI component / container
                if is_ui_node_kind(&ident) {
                    if let Some(child) = self.parse_ui_node(
                        ui_id,
                        screen_id,
                        choices,
                        node_counter,
                        None,
                        None,
                    ) {
                        node.children.push(child);
                    }
                    self.eat(&TokenKind::Comma);
                    continue;
                }
            }

            self.error_here(format!(
                "Unexpected token inside ui node '{}': {:?}",
                node.id,
                self.peek().kind
            ));
            self.advance();
        }
    }

    fn apply_ui_node_property(&mut self, ui_id: &str, key: &str, node: &mut UiNodeIr) {
        match key {
            "label" | "title" => node.label = self.parse_ui_scalar_string(),
            "value" => node.value = self.parse_ui_scalar_string(),
            "sub" => node.sub = self.parse_ui_scalar_string(),
            "variant" => node.variant = self.expect_ident_or_string(),
            "size" => node.size = self.expect_ident_or_string(),
            "cols" => node.cols = self.parse_ui_scalar_string(),
            "gap" => node.gap = self.expect_number().map(|n| n.max(0.0).round() as u32),
            "span" | "span_cols" => {
                node.span_cols = self.expect_number().map(|n| n.max(0.0).round() as u32);
            }
            "align" => node.align = self.expect_ident_or_string(),
            "placeholder" => node.placeholder = self.expect_string(),
            "required" => {
                if let Some(b) = self.parse_ui_bool() {
                    node.required = b;
                }
            }
            "checked" => {
                if let Some(b) = self.parse_ui_bool() {
                    node.checked = b;
                }
            }
            "disabled" => {
                if let Some(b) = self.parse_ui_bool() {
                    node.disabled = b;
                }
            }
            "active" => node.active = self.parse_ui_scalar_string(),
            "icon" => node.icon = self.expect_ident_or_string(),
            "items" | "options" => node.items = self.parse_string_or_ident_list(),
            "columns" => {
                let cols = self.parse_table_columns_list();
                node.table
                    .get_or_insert_with(UiTableDataIr::default)
                    .columns = cols;
            }
            "img" | "media" | "image" => node.media = self.parse_media_ref_value(),
            "go" => node.go = self.parse_ui_go_target(ui_id),
            "badge" | "badges" => node.badges.extend(self.parse_string_or_ident_list()),
            "note" => node.note = self.expect_string(),
            "link" | "links" => node.links.extend(self.parse_ref_list()),
            "code" => node.code.extend(self.parse_string_or_ident_list()),
            _ => {
                let _ = self.parse_loose_json_value();
            }
        }
    }

    fn parse_ui_scalar_string(&mut self) -> Option<String> {
        self.skip_newlines();
        match &self.peek().kind {
            TokenKind::String(s) | TokenKind::Ident(s) => {
                let v = s.clone();
                self.pos += 1;
                Some(v)
            }
            TokenKind::Number(n) => {
                let v = format_number_str(*n);
                self.pos += 1;
                Some(v)
            }
            _ => {
                self.error_here(format!(
                    "Expected string, identifier, or number, found {:?}",
                    self.peek().kind
                ));
                None
            }
        }
    }

    fn parse_ui_bool(&mut self) -> Option<bool> {
        self.skip_newlines();
        match &self.peek().kind {
            TokenKind::Ident(s) if s == "true" => {
                self.pos += 1;
                Some(true)
            }
            TokenKind::Ident(s) if s == "false" => {
                self.pos += 1;
                Some(false)
            }
            TokenKind::String(s) if s == "true" || s == "false" => {
                let b = s == "true";
                self.pos += 1;
                Some(b)
            }
            _ => {
                self.error_here(format!(
                    "Expected boolean 'true' or 'false', found {:?}",
                    self.peek().kind
                ));
                None
            }
        }
    }

    fn parse_ui_go_target(&mut self, current_ui_id: &str) -> Option<RefTarget> {
        self.skip_newlines();
        // Local screen shorthand: `#screen_id`
        if self.eat(&TokenKind::Hash) {
            let elem = self.expect_ident()?;
            return Some(RefTarget {
                diagram: current_ui_id.to_string(),
                element: Some(elem),
            });
        }
        // Quoted form: `"#screen_id"` or `"@other_ui#screen_id"` or `"@diagram"`
        if let TokenKind::String(s) = self.peek().kind.clone() {
            self.advance();
            let trimmed = s.trim();
            if let Some(local) = trimmed.strip_prefix('#')
                && !local.is_empty()
            {
                return Some(RefTarget {
                    diagram: current_ui_id.to_string(),
                    element: Some(local.to_string()),
                });
            }
            let stripped = trimmed.strip_prefix('@').unwrap_or(trimmed);
            if let Some((diag, elem)) = stripped.split_once('#') {
                return Some(RefTarget {
                    diagram: diag.to_string(),
                    element: if elem.is_empty() {
                        None
                    } else {
                        Some(elem.to_string())
                    },
                });
            }
            if !stripped.is_empty() {
                return Some(RefTarget {
                    diagram: stripped.to_string(),
                    element: None,
                });
            }
            self.error_here(format!("Invalid go target '{}'", s));
            return None;
        }
        // Cross-diagram form: `@other_ui#screen_id` or `@diagram`
        self.parse_ref_target()
    }
}

fn format_number_str(n: f64) -> String {
    if n.fract() == 0.0 {
        format!("{}", n as i64)
    } else {
        n.to_string()
    }
}

fn parse_ui_table_row(raw_line: &str) -> Option<Vec<String>> {
    let trimmed = raw_line.trim();
    let body = trimmed.strip_prefix('|')?;
    let body = body.strip_suffix('|').unwrap_or(body);
    let cells: Vec<String> = body.split('|').map(|c| c.trim().to_string()).collect();
    if cells.is_empty() {
        return None;
    }
    // Skip Markdown separator rows like `| --- | --- |`
    if cells
        .iter()
        .all(|c| c.chars().all(|ch| ch == '-' || ch == ':' || ch == ' '))
        && cells.iter().any(|c| c.contains('-'))
    {
        return None;
    }
    Some(cells)
}
