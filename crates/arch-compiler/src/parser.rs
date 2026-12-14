use crate::lexer::TokenKind;
use crate::parser_helpers::Parser;
use arch_ir::{
    parse_single_media_ref, BadgeDef, ChoiceGroupIr, ConditionExpr, DecisionDef, DecisionOption,
    EdgeIr, GraphIr, GroupIr, MediaRefIr, NodeChoiceMeta, NodeIr, NodeMetaItem, PresetDef,
    RepoDef, WorkspaceIr,
};

impl<'a> Parser<'a> {
    pub fn parse_file(&mut self, ir: &mut WorkspaceIr) {
        loop {
            self.skip_newlines();
            if matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            if self.eat_ident("workspace") {
                self.parse_workspace_block(ir);
            } else if self.eat_ident("decision") {
                if let Some(d) = self.parse_decision_block() {
                    ir.decisions.push(d);
                }
            } else if self.eat_ident("preset") {
                if let Some(p) = self.parse_preset_block() {
                    ir.presets.push(p);
                }
            } else if self.eat_ident("graph") {
                if let Some(g) = self.parse_graph_block() {
                    ir.graphs.push(g);
                }
            } else if self.eat_ident("sequence") {
                if let Some(s) = self.parse_sequence_block() {
                    ir.sequences.push(s);
                }
            } else if self.eat_ident("er") {
                if let Some(e) = self.parse_er_block() {
                    ir.ers.push(e);
                }
            } else if self.eat_ident("timeline") {
                if let Some(t) = self.parse_timeline_block() {
                    ir.timelines.push(t);
                }
            } else if self.eat_ident("table") {
                if let Some(t) = self.parse_table_block() {
                    ir.tables.push(t);
                }
            } else if self.eat_ident("doc") {
                if let Some(d) = self.parse_doc_block() {
                    ir.docs.push(d);
                }
            } else if self.eat_ident("board") {
                if let Some(b) = self.parse_board_block() {
                    ir.boards.push(b);
                }
            } else if self.eat_ident("ui") {
                if let Some(u) = self.parse_ui_block() {
                    ir.uis.push(u);
                }
            } else if self.eat_ident("view") {
                if let Some(v) = self.parse_view_block() {
                    ir.views.push(v);
                }
            } else {
                self.error_here(format!("Unexpected top-level token {:?}", self.peek().kind));
                self.advance();
            }
        }
    }

    fn parse_workspace_block(&mut self, ir: &mut WorkspaceIr) {
        if let Some(title) = self.expect_string() {
            ir.meta.title = title;
        }
        if !self.expect(&TokenKind::LBrace, "'{'") {
            return;
        }
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            if self.eat_ident("theme") {
                self.eat(&TokenKind::Colon);
                if let Some(t) = self.expect_ident_or_string() {
                    ir.meta.theme = t;
                }
            } else if self.eat_ident("description") {
                self.eat(&TokenKind::Colon);
                ir.meta.description = self.expect_string();
            } else if self.eat_ident("asset") {
                if let Some(alias) = self.expect_ident_or_string() {
                    self.eat(&TokenKind::Colon);
                    if let Some(rel_path) = self.expect_string() {
                        ir.meta.assets.insert(alias, rel_path);
                    }
                }
            } else if self.eat_ident("git_host") {
                self.eat(&TokenKind::Colon);
                if let Some(host) = self.expect_string() {
                    ir.meta.git_host = Some(host);
                }
            } else if self.eat_ident("repo") {
                let rspan = self.peek().span(&self.file);
                let mut name = "default".to_string();
                let mut url = String::new();
                let mut git_ref = "main".to_string();
                let mut root: Option<String> = None;

                // 支持三种写法：
                // 1) `repo { url: "...", ref: "main", root: "src" }`（缺省别名 default）
                // 2) `repo "org/app"` 或 `repo "https://..." { ref: "main" }`（缺省别名 default）
                // 3) `repo backend: "org/app"` 或 `repo backend { url: "...", ref: "main", root: "src" }`
                if !matches!(self.peek().kind, TokenKind::LBrace) {
                    let is_unnamed_url = matches!(self.peek().kind, TokenKind::String(_))
                        && !matches!(
                            self.peek_n(1).kind,
                            TokenKind::Colon | TokenKind::String(_)
                        )
                        && matches!(
                            self.peek().kind,
                            TokenKind::String(ref s) if s.contains('/') || s.contains("://")
                        );
                    if is_unnamed_url {
                        if let Some(u) = self.expect_string() {
                            url = u;
                        }
                    } else if let Some(alias) = self.expect_ident_or_string() {
                        name = alias;
                        self.eat(&TokenKind::Colon);
                        if matches!(self.peek().kind, TokenKind::String(_))
                            && let Some(u) = self.expect_string()
                        {
                            url = u;
                        }
                    }
                }

                if self.eat(&TokenKind::LBrace) {
                    loop {
                        self.skip_newlines();
                        if self.eat(&TokenKind::RBrace)
                            || matches!(self.peek().kind, TokenKind::Eof)
                        {
                            break;
                        }
                        let Some(k) = self.expect_ident() else {
                            self.advance();
                            continue;
                        };
                        self.eat(&TokenKind::Colon);
                        match k.as_str() {
                            "url" => {
                                if let Some(u) = self.expect_string() {
                                    url = u;
                                }
                            }
                            "ref" | "branch" => {
                                if let Some(r) = self.expect_ident_or_string() {
                                    git_ref = r;
                                }
                            }
                            "root" | "prefix" => {
                                root = self.expect_string();
                            }
                            _ => {
                                let _ = self.parse_loose_json_value();
                            }
                        }
                        self.eat(&TokenKind::Comma);
                    }
                }

                ir.meta.repos.insert(
                    name.clone(),
                    RepoDef {
                        name,
                        url,
                        git_ref,
                        root,
                        span: Some(rspan),
                    },
                );
            } else if self.eat_ident("badge") {
                if let Some(name) = self.expect_ident_or_string() {
                    let mut def = BadgeDef {
                        name: name.clone(),
                        color: "slate".into(),
                        icon: None,
                        weight: None,
                    };
                    if self.eat(&TokenKind::LBrace) {
                        loop {
                            self.skip_newlines();
                            if self.eat(&TokenKind::RBrace)
                                || matches!(self.peek().kind, TokenKind::Eof)
                            {
                                break;
                            }
                            let Some(k) = self.expect_ident() else {
                                self.advance();
                                continue;
                            };
                            self.eat(&TokenKind::Colon);
                            match k.as_str() {
                                "color" => {
                                    if let Some(c) = self.expect_ident_or_string() {
                                        def.color = c;
                                    }
                                }
                                "icon" => def.icon = self.expect_ident_or_string(),
                                "weight" => def.weight = self.expect_number().map(|n| n as i32),
                                _ => {
                                    let _ = self.parse_loose_json_value();
                                }
                            }
                            self.eat(&TokenKind::Comma);
                        }
                    }
                    ir.meta.badges.insert(name, def);
                }
            } else {
                self.error_here(format!("Unknown workspace property {:?}", self.peek().kind));
                self.advance();
            }
        }
    }

    fn parse_decision_block(&mut self) -> Option<DecisionDef> {
        let span = self.peek().span(&self.file);
        let id = self.expect_ident()?;
        let title = self.expect_string().unwrap_or_else(|| id.clone());
        let mut def = DecisionDef {
            id,
            title,
            kind: "enum".into(),
            status: "pending".into(),
            owner: None,
            note: None,
            default_value: None,
            options: Vec::new(),
            span: Some(span),
        };
        if !self.expect(&TokenKind::LBrace, "'{'") {
            return Some(def);
        }
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            if self.eat_ident("type") {
                self.eat(&TokenKind::Colon);
                if let Some(k) = self.expect_ident_or_string() {
                    def.kind = k;
                }
            } else if self.eat_ident("status") {
                self.eat(&TokenKind::Colon);
                if let Some(s) = self.expect_ident_or_string() {
                    def.status = s;
                }
            } else if self.eat_ident("owner") {
                self.eat(&TokenKind::Colon);
                def.owner = self.expect_ident_or_string();
            } else if self.eat_ident("note") {
                self.eat(&TokenKind::Colon);
                def.note = self.expect_string();
            } else if self.eat_ident("default") {
                self.eat(&TokenKind::Colon);
                def.default_value = self.parse_decision_value();
            } else if self.eat_ident("options") {
                if self.expect(&TokenKind::LBrace, "'{'") {
                    loop {
                        self.skip_newlines();
                        if self.eat(&TokenKind::RBrace)
                            || matches!(self.peek().kind, TokenKind::Eof)
                        {
                            break;
                        }
                        let Some(opt_id) = self.expect_ident_or_string() else {
                            self.advance();
                            continue;
                        };
                        let label = if matches!(self.peek().kind, TokenKind::String(_)) {
                            self.expect_string().unwrap_or_else(|| opt_id.clone())
                        } else {
                            opt_id.clone()
                        };
                        let mut note = None;
                        if self.eat(&TokenKind::LBrace) {
                            loop {
                                self.skip_newlines();
                                if self.eat(&TokenKind::RBrace)
                                    || matches!(self.peek().kind, TokenKind::Eof)
                                {
                                    break;
                                }
                                if self.eat_ident("note") {
                                    self.eat(&TokenKind::Colon);
                                    note = self.expect_string();
                                } else {
                                    self.advance();
                                }
                                self.eat(&TokenKind::Comma);
                            }
                        }
                        def.options.push(DecisionOption {
                            id: opt_id,
                            label,
                            note,
                        });
                    }
                }
            } else {
                self.error_here(format!("Unknown decision field {:?}", self.peek().kind));
                self.advance();
            }
        }
        Some(def)
    }

    fn parse_preset_block(&mut self) -> Option<PresetDef> {
        let span = self.peek().span(&self.file);
        let name = self.expect_ident_or_string()?;
        let mut preset = PresetDef {
            name,
            values: Default::default(),
            span: Some(span),
        };
        if !self.expect(&TokenKind::LBrace, "'{'") {
            return Some(preset);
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
            self.eat(&TokenKind::Eq);
            self.eat(&TokenKind::Colon);
            if let Some(val) = self.parse_decision_value() {
                preset.values.insert(k, val);
            }
            self.eat(&TokenKind::Comma);
        }
        Some(preset)
    }

    fn parse_graph_block(&mut self) -> Option<GraphIr> {
        let span = self.peek().span(&self.file);
        let id = self.expect_ident()?;
        let title = if matches!(self.peek().kind, TokenKind::String(_)) {
            self.expect_string().unwrap_or_else(|| id.clone())
        } else {
            id.clone()
        };
        let mut graph = GraphIr {
            id,
            title,
            direction: "TB".into(),
            groups: Vec::new(),
            choices: Vec::new(),
            nodes: Vec::new(),
            edges: Vec::new(),
            layout: Default::default(),
            span: Some(span),
        };
        if !self.expect(&TokenKind::LBrace, "'{'") {
            return Some(graph);
        }
        self.parse_graph_body(&mut graph, None, None, None);
        Some(graph)
    }

    fn parse_graph_body(
        &mut self,
        graph: &mut GraphIr,
        current_group: Option<&str>,
        active_when: Option<&ConditionExpr>,
        active_choice: Option<&NodeChoiceMeta>,
    ) {
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            if self.eat_ident("direction") {
                self.eat(&TokenKind::Colon);
                if let Some(d) = self.expect_ident_or_string() {
                    graph.direction = d;
                }
                continue;
            }
            if self.eat_ident("layout") {
                self.parse_layout_block(&mut graph.layout);
                continue;
            }
            if self.eat_ident("group") {
                self.parse_group_block(graph, current_group, active_when, active_choice);
                continue;
            }
            if self.eat_ident("choice") {
                self.parse_choice_block(graph, current_group, active_when);
                continue;
            }
            if self.eat_ident("when") {
                if let Some(cond) = self.parse_when_header() {
                    let combined = combine_when(active_when, &cond);
                    if self.expect(&TokenKind::LBrace, "'{' after when") {
                        self.parse_graph_body(graph, current_group, Some(&combined), active_choice);
                    }
                    self.skip_newlines();
                    if self.eat_ident("else") {
                        let negated = ConditionExpr::Not {
                            expr: Box::new(cond),
                        };
                        let else_combined = combine_when(active_when, &negated);
                        if self.expect(&TokenKind::LBrace, "'{' after else") {
                            self.parse_graph_body(
                                graph,
                                current_group,
                                Some(&else_combined),
                                active_choice,
                            );
                        }
                    }
                }
                continue;
            }

            // Determine whether this statement is an Edge (`A -> B`, `A.bottom ==> B.top`) or a Node (`node ID ...` or `ID "Title" ...`)
            if self.eat_ident("node") {
                if let Some(n) = self.parse_node_stmt(current_group, active_when, active_choice) {
                    graph.nodes.push(n);
                }
                continue;
            }

            if self.looks_like_edge() {
                let edges = self.parse_edge_chain(graph.edges.len(), active_when);
                graph.edges.extend(edges);
                continue;
            }

            if matches!(self.peek().kind, TokenKind::Ident(_)) {
                if let Some(n) = self.parse_node_stmt(current_group, active_when, active_choice) {
                    graph.nodes.push(n);
                }
                continue;
            }

            self.error_here(format!("Unexpected token inside graph: {:?}", self.peek().kind));
            self.advance();
        }
    }

    fn parse_choice_block(
        &mut self,
        graph: &mut GraphIr,
        current_group: Option<&str>,
        active_when: Option<&ConditionExpr>,
    ) {
        let span = self.peek().span(&self.file);
        let Some(decision_id) = self.expect_ident() else {
            return;
        };
        if !self.expect(&TokenKind::LBrace, "'{' after choice decision") {
            return;
        }
        let choice_id = format!("choice_{}_{}", graph.choices.len(), decision_id);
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
                        self.parse_graph_body(graph, current_group, Some(&combined), Some(&meta));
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
        graph.choices.push(ChoiceGroupIr {
            id: choice_id,
            decision: decision_id,
            group: current_group.map(str::to_string),
            options,
            span: Some(span),
        });
    }

    fn parse_group_block(
        &mut self,
        graph: &mut GraphIr,
        parent_group: Option<&str>,
        active_when: Option<&ConditionExpr>,
        active_choice: Option<&NodeChoiceMeta>,
    ) {
        let span = self.peek().span(&self.file);
        let Some(id) = self.expect_ident() else {
            return;
        };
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
        graph.groups.push(GroupIr {
            id: id.clone(),
            title,
            parent_group: parent_group.map(str::to_string),
            when: active_when.cloned(),
            badges,
            note: None,
            span: Some(span),
        });
        if self.expect(&TokenKind::LBrace, "'{' after group") {
            self.parse_graph_body(graph, Some(&id), active_when, active_choice);
        }
    }

    pub fn looks_like_edge(&self) -> bool {
        if !matches!(self.peek().kind, TokenKind::Ident(_)) {
            return false;
        }
        let mut idx = 1;
        // Optional `.port`
        if matches!(self.peek_n(idx).kind, TokenKind::Dot) {
            idx += 2;
        }
        matches!(
            self.peek_n(idx).kind,
            TokenKind::ArrowSolid
                | TokenKind::ArrowStrong
                | TokenKind::ArrowDashed
                | TokenKind::ArrowBoth
                | TokenKind::ArrowHidden
        )
    }

    pub fn parse_edge_chain(
        &mut self,
        start_idx: usize,
        active_when: Option<&ConditionExpr>,
    ) -> Vec<EdgeIr> {
        let mut out = Vec::new();
        let Some(first) = self.parse_edge_stmt(start_idx, active_when) else {
            return out;
        };
        let mut prev_to = first.to.clone();
        out.push(first);
        // Support chained edges: `A -> B -> C`
        while matches!(
            self.peek().kind,
            TokenKind::ArrowSolid
                | TokenKind::ArrowStrong
                | TokenKind::ArrowDashed
                | TokenKind::ArrowBoth
                | TokenKind::ArrowHidden
        ) {
            let span = self.peek().span(&self.file);
            let kind = match self.advance().kind {
                TokenKind::ArrowSolid => "solid",
                TokenKind::ArrowStrong => "strong",
                TokenKind::ArrowDashed => "dashed",
                TokenKind::ArrowBoth => "both",
                TokenKind::ArrowHidden => "hidden",
                _ => "solid",
            }
            .to_string();
            let Some(to) = self.expect_ident() else {
                break;
            };
            let to_port = if self.eat(&TokenKind::Dot) {
                self.expect_ident()
            } else {
                None
            };
            let label = if self.eat(&TokenKind::Colon) {
                self.expect_string()
            } else {
                None
            };
            out.push(EdgeIr {
                id: format!("e_{}_{}_{}", start_idx + out.len(), prev_to, to),
                from: prev_to,
                from_port: None,
                to: to.clone(),
                to_port,
                kind,
                label,
                note: None,
                when: active_when.cloned(),
                span: Some(span),
            });
            prev_to = to;
        }
        out
    }

    pub fn parse_edge_stmt(
        &mut self,
        edge_idx: usize,
        active_when: Option<&ConditionExpr>,
    ) -> Option<EdgeIr> {
        let span = self.peek().span(&self.file);
        let from = self.expect_ident()?;
        let from_port = if self.eat(&TokenKind::Dot) {
            self.expect_ident()
        } else {
            None
        };
        let kind = match self.advance().kind {
            TokenKind::ArrowSolid => "solid",
            TokenKind::ArrowStrong => "strong",
            TokenKind::ArrowDashed => "dashed",
            TokenKind::ArrowBoth => "both",
            TokenKind::ArrowHidden => "hidden",
            other => {
                self.error_here(format!("Expected edge arrow, found {:?}", other));
                "solid"
            }
        }
        .to_string();
        let to = self.expect_ident()?;
        let to_port = if self.eat(&TokenKind::Dot) {
            self.expect_ident()
        } else {
            None
        };
        let mut label = None;
        if self.eat(&TokenKind::Colon) {
            label = self.expect_string();
        }
        let mut note = None;
        let mut edge_when = active_when.cloned();
        if self.eat(&TokenKind::LBrace) {
            loop {
                self.skip_newlines();
                if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                    break;
                }
                if self.eat_ident("note") {
                    self.eat(&TokenKind::Colon);
                    note = self.expect_string();
                } else if self.eat_ident("label") {
                    self.eat(&TokenKind::Colon);
                    label = self.expect_string();
                } else if self.eat_ident("when") {
                    self.eat(&TokenKind::Colon);
                    if let Some(c) = self.parse_when_header() {
                        edge_when = Some(combine_when(edge_when.as_ref(), &c));
                    }
                } else {
                    self.advance();
                }
                self.eat(&TokenKind::Comma);
            }
        }
        Some(EdgeIr {
            id: format!("e_{}_{}_{}", edge_idx, from, to),
            from,
            from_port,
            to,
            to_port,
            kind,
            label,
            note,
            when: edge_when,
            span: Some(span),
        })
    }

    fn parse_node_stmt(
        &mut self,
        current_group: Option<&str>,
        active_when: Option<&ConditionExpr>,
        active_choice: Option<&NodeChoiceMeta>,
    ) -> Option<NodeIr> {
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
        let mut node = NodeIr {
            id,
            title,
            group: current_group.map(str::to_string),
            shape: None,
            sub: None,
            badges,
            note: None,
            risk: None,
            impact: None,
            code: Vec::new(),
            code_refs: Vec::new(),
            jira: Vec::new(),
            links: Vec::new(),
            drilldown: None,
            media: None,
            audio: None,
            meta: Default::default(),
            when: active_when.cloned(),
            choice: active_choice.cloned(),
            span: Some(span),
        };
        if self.eat(&TokenKind::LBrace) {
            loop {
                self.skip_newlines();
                if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                    break;
                }
                if self.eat_ident("when") {
                    self.error_here(format!(
                        "Inline 'when' overrides inside node '{}' are disallowed; model each branch as an explicit node inside 'choice <decision> {{ option ... }}' so every branch is visible on the canvas",
                        node.id
                    ));
                    let _ = self.parse_when_header();
                    self.skip_brace_block();
                    continue;
                }
                let Some(k) = self.expect_ident() else {
                    self.advance();
                    continue;
                };
                self.eat(&TokenKind::Colon);
                match k.as_str() {
                    "title" => {
                        if let Some(t) = self.expect_string() {
                            node.title = t;
                        }
                    }
                    "sub" => node.sub = self.expect_string(),
                    "shape" => node.shape = self.expect_ident_or_string(),
                    "badge" | "badges" => node.badges = self.parse_string_or_ident_list(),
                    "note" => node.note = self.expect_string(),
                    "risk" => node.risk = self.expect_string(),
                    "impact" => node.impact = self.expect_string(),
                    "code" => node.code = self.parse_string_or_ident_list(),
                    "jira" => node.jira = self.parse_string_or_ident_list(),
                    "link" | "links" => node.links = self.parse_ref_list(),
                    "drilldown" | "subgraph" => node.drilldown = self.parse_ref_target(),
                    "media" => node.media = self.parse_media_ref_value(),
                    "audio" => node.audio = self.parse_media_ref_value(),
                    "meta" => {
                        self.skip_newlines();
                        if self.expect(&TokenKind::LBrace, "'{' after meta") {
                            loop {
                                self.skip_newlines();
                                if self.eat(&TokenKind::RBrace)
                                    || matches!(self.peek().kind, TokenKind::Eof)
                                {
                                    break;
                                }
                                let Some(mk) = self.expect_ident_or_string() else {
                                    self.advance();
                                    continue;
                                };
                                self.eat(&TokenKind::Colon);
                                if let Some(mv) = self.expect_ident_or_string() {
                                    upsert_node_meta(&mut node.meta, mk, mv);
                                }
                                self.eat(&TokenKind::Comma);
                            }
                        }
                    }
                    other => {
                        if let Some(v) = self.expect_ident_or_string() {
                            upsert_node_meta(&mut node.meta, other.to_string(), v);
                        }
                    }
                }
                self.eat(&TokenKind::Comma);
            }
        }
        Some(node)
    }

    pub(crate) fn parse_media_ref_value(&mut self) -> Option<MediaRefIr> {
        if matches!(self.peek().kind, TokenKind::String(_)) {
            let s = self.expect_string()?;
            let parsed = parse_single_media_ref(&s);
            if parsed.is_none() {
                self.error_here(format!(
                    "Invalid media reference string '{}'; expected @img(mount, \"path\", ...) or @audio(mount, \"path\")",
                    s
                ));
            }
            return parsed;
        }
        if matches!(self.peek().kind, TokenKind::At) {
            let start_off = self.peek().offset;
            self.advance(); // '@'
            let _fn_name = self.expect_ident()?;
            if !self.expect(&TokenKind::LParen, "'(' in @img/@audio") {
                return None;
            }
            let mut depth = 1usize;
            let mut end_off = self.src.len();
            while depth > 0 && !matches!(self.peek().kind, TokenKind::Eof) {
                let tok = self.advance();
                match tok.kind {
                    TokenKind::LParen => depth += 1,
                    TokenKind::RParen => {
                        depth -= 1;
                        if depth == 0 {
                            end_off = (tok.offset + 1).min(self.src.len());
                        }
                    }
                    _ => {}
                }
            }
            let raw = self.src.get(start_off..end_off).unwrap_or("");
            let parsed = parse_single_media_ref(raw);
            if parsed.is_none() {
                self.error_here(format!(
                    "Invalid media expression '{}'; expected @img(mount, \"path\", ...) or @audio(mount, \"path\")",
                    raw
                ));
            }
            return parsed;
        }
        self.error_here("Expected @img(...) or @audio(...) expression");
        None
    }

    fn skip_brace_block(&mut self) {
        self.skip_newlines();
        if !self.eat(&TokenKind::LBrace) {
            return;
        }
        let mut depth = 1usize;
        while depth > 0 && !matches!(self.peek().kind, TokenKind::Eof) {
            match self.advance().kind {
                TokenKind::LBrace => depth += 1,
                TokenKind::RBrace => depth -= 1,
                _ => {}
            }
        }
    }
}

fn upsert_node_meta(meta: &mut Vec<NodeMetaItem>, key: String, value: String) {
    if let Some(existing) = meta.iter_mut().find(|item| item.key == key) {
        existing.value = value;
    } else {
        meta.push(NodeMetaItem { key, value });
    }
}

pub fn combine_when(parent: Option<&ConditionExpr>, child: &ConditionExpr) -> ConditionExpr {
    match parent {
        Some(p) => ConditionExpr::And {
            left: Box::new(p.clone()),
            right: Box::new(child.clone()),
        },
        None => child.clone(),
    }
}
