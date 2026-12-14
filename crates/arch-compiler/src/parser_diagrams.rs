use crate::lexer::TokenKind;
use crate::parser::combine_when;
use crate::parser_helpers::Parser;
use arch_ir::{
    BoardColumnIr, BoardIr, BoardSeedItemIr, ChartSourceRef, ConditionExpr, DocBlockIr,
    DocChartSpec, DocIr, EntityFieldIr, EntityIr, ErIr, ErRelationIr, MetricSpecIr, ParticipantIr,
    RefTarget, SequenceIr, SequenceStepIr, SourceSpan, TableIr, TableRowIr, TimelineBarIr,
    TimelineIr, TimelineLaneIr, TimelineMilestoneIr, ViewIr, ViewPanelIr, ViewTabRef,
};

impl<'a> Parser<'a> {
    // ========================================================================
    // Sequence Diagram
    // ========================================================================
    pub fn parse_sequence_block(&mut self) -> Option<SequenceIr> {
        let span = self.peek().span(&self.file);
        let id = self.expect_ident()?;
        let title = if matches!(self.peek().kind, TokenKind::String(_)) {
            self.expect_string().unwrap_or_else(|| id.clone())
        } else {
            id.clone()
        };
        let mut seq = SequenceIr {
            id,
            title,
            participants: Vec::new(),
            steps: Vec::new(),
            layout: Default::default(),
            span: Some(span),
        };
        if self.expect(&TokenKind::LBrace, "'{'") {
            self.parse_sequence_body(&mut seq, None);
        }
        Some(seq)
    }

    fn parse_sequence_body(&mut self, seq: &mut SequenceIr, active_when: Option<&ConditionExpr>) {
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            if self.eat_ident("layout") {
                self.parse_layout_block(&mut seq.layout);
                continue;
            }
            if self.eat_ident("participant") {
                let p_span = self.peek().span(&self.file);
                if let Some(pid) = self.expect_ident() {
                    let ptitle = if matches!(self.peek().kind, TokenKind::String(_)) {
                        self.expect_string().unwrap_or_else(|| pid.clone())
                    } else {
                        pid.clone()
                    };
                    let badges = if matches!(self.peek().kind, TokenKind::LBracket) {
                        self.parse_string_or_ident_list()
                    } else {
                        Vec::new()
                    };
                    let mut shape = None;
                    let mut code = Vec::new();
                    let mut links = Vec::new();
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
                                "shape" => shape = self.expect_ident_or_string(),
                                "code" => code = self.parse_string_or_ident_list(),
                                "link" | "links" => links = self.parse_ref_list(),
                                _ => {
                                    let _ = self.parse_loose_json_value();
                                }
                            }
                            self.eat(&TokenKind::Comma);
                        }
                    }
                    seq.participants.push(ParticipantIr {
                        id: pid,
                        title: ptitle,
                        shape,
                        badges,
                        code,
                        code_refs: Vec::new(),
                        links,
                        span: Some(p_span),
                    });
                }
                continue;
            }
            if self.eat_ident("note") {
                self.eat_ident("over");
                let mut over = Vec::new();
                while let Some(p) = self.expect_ident() {
                    over.push(p);
                    if !self.eat(&TokenKind::Comma) {
                        break;
                    }
                }
                self.eat(&TokenKind::Colon);
                let text = self.expect_string().unwrap_or_default();
                let step_id = format!("sn_{}", seq.steps.len());
                seq.steps.push(SequenceStepIr::Note {
                    id: step_id,
                    over,
                    text,
                    when: active_when.cloned(),
                });
                continue;
            }
            if self.eat_ident("when") {
                if let Some(cond) = self.parse_when_header() {
                    let combined = combine_when(active_when, &cond);
                    if self.expect(&TokenKind::LBrace, "'{'") {
                        self.parse_sequence_body(seq, Some(&combined));
                    }
                    self.skip_newlines();
                    if self.eat_ident("else") {
                        let neg = ConditionExpr::Not {
                            expr: Box::new(cond),
                        };
                        let else_c = combine_when(active_when, &neg);
                        if self.expect(&TokenKind::LBrace, "'{'") {
                            self.parse_sequence_body(seq, Some(&else_c));
                        }
                    }
                }
                continue;
            }
            // Message: `A ->> B : "label"`
            if matches!(self.peek().kind, TokenKind::Ident(_)) {
                let Some(from) = self.expect_ident() else {
                    continue;
                };
                let arrow = match self.advance().kind {
                    TokenKind::SeqSync => "sync",
                    TokenKind::SeqAsync => "async",
                    TokenKind::ArrowSolid => "plain",
                    other => {
                        self.error_here(format!("Expected sequence arrow, found {:?}", other));
                        "sync"
                    }
                }
                .to_string();
                let Some(to) = self.expect_ident() else {
                    continue;
                };
                self.eat(&TokenKind::Colon);
                let label = self.expect_string().unwrap_or_default();
                let mut note = None;
                let mut code = Vec::new();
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
                            "note" => note = self.expect_string(),
                            "code" => code = self.parse_string_or_ident_list(),
                            _ => {
                                let _ = self.parse_loose_json_value();
                            }
                        }
                        self.eat(&TokenKind::Comma);
                    }
                }
                let step_id = format!("sm_{}", seq.steps.len());
                seq.steps.push(SequenceStepIr::Message {
                    id: step_id,
                    from,
                    to,
                    arrow,
                    label,
                    note,
                    code,
                    code_refs: Vec::new(),
                    when: active_when.cloned(),
                });
                continue;
            }
            self.error_here(format!("Unexpected token in sequence: {:?}", self.peek().kind));
            self.advance();
        }
    }

    // ========================================================================
    // ER Diagram
    // ========================================================================
    pub fn parse_er_block(&mut self) -> Option<ErIr> {
        let span = self.peek().span(&self.file);
        let id = self.expect_ident()?;
        let title = if matches!(self.peek().kind, TokenKind::String(_)) {
            self.expect_string().unwrap_or_else(|| id.clone())
        } else {
            id.clone()
        };
        let mut er = ErIr {
            id,
            title,
            entities: Vec::new(),
            relations: Vec::new(),
            layout: Default::default(),
            span: Some(span),
        };
        if self.expect(&TokenKind::LBrace, "'{'") {
            self.parse_er_body(&mut er, None);
        }
        Some(er)
    }

    fn parse_er_body(&mut self, er: &mut ErIr, active_when: Option<&ConditionExpr>) {
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            if self.eat_ident("layout") {
                self.parse_layout_block(&mut er.layout);
                continue;
            }
            if self.eat_ident("entity") {
                if let Some(ent) = self.parse_entity_block(active_when) {
                    er.entities.push(ent);
                }
                continue;
            }
            if self.eat_ident("when") {
                if let Some(cond) = self.parse_when_header() {
                    let combined = combine_when(active_when, &cond);
                    if self.expect(&TokenKind::LBrace, "'{'") {
                        self.parse_er_body(er, Some(&combined));
                    }
                }
                continue;
            }
            // Relation: `orders 1--N order_items : "label"`
            if matches!(self.peek().kind, TokenKind::Ident(_))
                && matches!(self.peek_n(1).kind, TokenKind::ErCard(_))
            {
                let from = self.expect_ident().unwrap();
                let card = match self.advance().kind {
                    TokenKind::ErCard(c) => c,
                    _ => "1--N".into(),
                };
                let to = self.expect_ident().unwrap_or_default();
                let label = if self.eat(&TokenKind::Colon) {
                    self.expect_string()
                } else {
                    None
                };
                let rid = format!("er_{}_{}_{}", er.relations.len(), from, to);
                er.relations.push(ErRelationIr {
                    id: rid,
                    from,
                    to,
                    cardinality: card,
                    label,
                    when: active_when.cloned(),
                });
                continue;
            }
            self.error_here(format!("Unexpected token in er: {:?}", self.peek().kind));
            self.advance();
        }
    }

    fn parse_entity_block(&mut self, active_when: Option<&ConditionExpr>) -> Option<EntityIr> {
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
        let mut ent = EntityIr {
            id,
            title,
            badges,
            note: None,
            code: Vec::new(),
            code_refs: Vec::new(),
            fields: Vec::new(),
            when: active_when.cloned(),
            span: Some(span),
        };
        if self.expect(&TokenKind::LBrace, "'{'") {
            self.parse_entity_fields(&mut ent, active_when);
        }
        Some(ent)
    }

    fn parse_entity_fields(&mut self, ent: &mut EntityIr, active_when: Option<&ConditionExpr>) {
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            if self.eat_ident("when") {
                if let Some(cond) = self.parse_when_header() {
                    let combined = combine_when(active_when, &cond);
                    if self.expect(&TokenKind::LBrace, "'{'") {
                        self.parse_entity_fields(ent, Some(&combined));
                    }
                }
                continue;
            }
            // 实体级元属性：`code: [...]` 或 `note: "..."`（通过值形态与同名数据库字段如 `code : varchar(64)` 严格消歧）
            if matches!(self.peek().kind, TokenKind::Ident(ref k) if k == "code")
                && matches!(self.peek_n(1).kind, TokenKind::Colon)
                && matches!(self.peek_n(2).kind, TokenKind::LBracket)
            {
                self.advance();
                self.eat(&TokenKind::Colon);
                ent.code = self.parse_string_or_ident_list();
                self.eat(&TokenKind::Comma);
                continue;
            }
            if matches!(self.peek().kind, TokenKind::Ident(ref k) if k == "note")
                && matches!(self.peek_n(1).kind, TokenKind::Colon)
                && matches!(self.peek_n(2).kind, TokenKind::String(_))
            {
                self.advance();
                self.eat(&TokenKind::Colon);
                ent.note = self.expect_string();
                self.eat(&TokenKind::Comma);
                continue;
            }
            let Some(fname) = self.expect_ident() else {
                self.advance();
                continue;
            };
            self.eat(&TokenKind::Colon);
            // Parse field type like `varchar(64)` or `bigint`
            let mut ftype = self.expect_ident_or_string().unwrap_or_else(|| "string".into());
            if self.eat(&TokenKind::LParen) {
                let mut inner = String::new();
                while !self.eat(&TokenKind::RParen) && !matches!(self.peek().kind, TokenKind::Eof) {
                    match &self.advance().kind {
                        TokenKind::Number(n) => inner.push_str(&format!("{}", *n as i64)),
                        TokenKind::Ident(s) | TokenKind::String(s) => inner.push_str(s),
                        TokenKind::Comma => inner.push(','),
                        _ => {}
                    }
                }
                ftype = format!("{}({})", ftype, inner);
            }
            let tags = if matches!(self.peek().kind, TokenKind::LBracket) {
                self.parse_string_or_ident_list()
            } else {
                Vec::new()
            };
            let mut note = None;
            if self.eat(&TokenKind::LBrace) {
                loop {
                    self.skip_newlines();
                    if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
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
            ent.fields.push(EntityFieldIr {
                name: fname,
                field_type: ftype,
                tags,
                note,
                when: active_when.cloned(),
            });
        }
    }

    // ========================================================================
    // Timeline Diagram
    // ========================================================================
    pub fn parse_timeline_block(&mut self) -> Option<TimelineIr> {
        let span = self.peek().span(&self.file);
        let id = self.expect_ident()?;
        let title = if matches!(self.peek().kind, TokenKind::String(_)) {
            self.expect_string().unwrap_or_else(|| id.clone())
        } else {
            id.clone()
        };
        let mut tl = TimelineIr {
            id,
            title,
            axis_kind: "time".into(),
            stages: Vec::new(),
            axis_start: "00:00".into(),
            axis_end: "24:00".into(),
            tick: Some("2h".into()),
            lanes: Vec::new(),
            milestones: Vec::new(),
            edges: Vec::new(),
            layout: Default::default(),
            span: Some(span),
        };
        if !self.expect(&TokenKind::LBrace, "'{'") {
            return Some(tl);
        }
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            if self.eat_ident("layout") {
                self.parse_layout_block(&mut tl.layout);
                continue;
            }
            if self.eat_ident("axis") {
                self.eat(&TokenKind::Colon);
                let axis_fn = self.expect_ident().unwrap_or_else(|| "time".into());
                if axis_fn == "stages" || axis_fn == "milestones" {
                    tl.axis_kind = "stages".into();
                    tl.tick = None;
                    if self.eat(&TokenKind::LParen) {
                        if matches!(self.peek().kind, TokenKind::LBracket) {
                            tl.stages = self.parse_string_or_ident_list();
                        } else {
                            while !matches!(self.peek().kind, TokenKind::RParen | TokenKind::Eof) {
                                if let Some(s) = self.expect_ident_or_string() {
                                    tl.stages.push(s);
                                } else {
                                    self.advance();
                                }
                                self.eat(&TokenKind::Comma);
                            }
                        }
                        self.eat(&TokenKind::RParen);
                    }
                    if let (Some(first), Some(last)) = (tl.stages.first(), tl.stages.last()) {
                        tl.axis_start = first.clone();
                        tl.axis_end = last.clone();
                    }
                } else if self.eat(&TokenKind::LParen) {
                    tl.axis_kind = "time".into();
                    if let Some(s) = self.expect_string() {
                        tl.axis_start = s;
                    }
                    self.eat(&TokenKind::DotDot);
                    if let Some(e) = self.expect_string() {
                        tl.axis_end = e;
                    }
                    while !self.eat(&TokenKind::RParen)
                        && !matches!(self.peek().kind, TokenKind::Eof)
                    {
                        self.eat(&TokenKind::Comma);
                        if self.eat_ident("tick") {
                            self.eat(&TokenKind::Colon);
                            tl.tick = self.expect_ident_or_string();
                        } else {
                            self.advance();
                        }
                    }
                }
                continue;
            }
            if self.eat_ident("lane") {
                let Some(lid) = self.expect_ident() else {
                    continue;
                };
                let ltitle = if matches!(self.peek().kind, TokenKind::String(_)) {
                    self.expect_string().unwrap_or_else(|| lid.clone())
                } else {
                    lid.clone()
                };
                let mut lane = TimelineLaneIr {
                    id: lid,
                    title: ltitle,
                    bars: Vec::new(),
                };
                if self.expect(&TokenKind::LBrace, "'{'") {
                    self.parse_lane_bars(&mut lane, None);
                }
                tl.lanes.push(lane);
                continue;
            }
            if self.eat_ident("milestone") {
                if let Some(mid) = self.expect_ident() {
                    let mtitle = self.expect_string().unwrap_or_else(|| mid.clone());
                    self.eat_ident("at");
                    let at = self.expect_string().unwrap_or_else(|| "00:00".into());
                    let badges = if matches!(self.peek().kind, TokenKind::LBracket) {
                        self.parse_string_or_ident_list()
                    } else {
                        Vec::new()
                    };
                    tl.milestones.push(TimelineMilestoneIr {
                        id: mid,
                        title: mtitle,
                        at,
                        badges,
                        note: None,
                        when: None,
                    });
                }
                continue;
            }
            if self.looks_like_edge() {
                if let Some(e) = self.parse_edge_stmt(tl.edges.len(), None) {
                    tl.edges.push(e);
                }
                continue;
            }
            self.error_here(format!("Unexpected token in timeline: {:?}", self.peek().kind));
            self.advance();
        }
        Some(tl)
    }

    fn parse_lane_bars(&mut self, lane: &mut TimelineLaneIr, active_when: Option<&ConditionExpr>) {
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            if self.eat_ident("when") {
                if let Some(cond) = self.parse_when_header() {
                    let combined = combine_when(active_when, &cond);
                    if self.expect(&TokenKind::LBrace, "'{'") {
                        self.parse_lane_bars(lane, Some(&combined));
                    }
                }
                continue;
            }
            if self.eat_ident("bar") {
                let bspan = self.peek().span(&self.file);
                let Some(bid) = self.expect_ident() else {
                    continue;
                };
                let btitle = self.expect_string().unwrap_or_else(|| bid.clone());
                let mut start = "00:00".to_string();
                let mut end = "01:00".to_string();
                if self.expect(&TokenKind::LBracket, "'[' for time range") {
                    if let Some(s) = self.expect_string() {
                        start = s;
                    }
                    self.eat(&TokenKind::DotDot);
                    if let Some(e) = self.expect_string() {
                        end = e;
                    }
                    self.expect(&TokenKind::RBracket, "']'");
                }
                let badges = if matches!(self.peek().kind, TokenKind::LBracket) {
                    self.parse_string_or_ident_list()
                } else {
                    Vec::new()
                };
                let mut note = None;
                let mut risk = None;
                let mut tentative = false;
                let mut code = Vec::new();
                let mut links = Vec::new();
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
                            "note" => note = self.expect_string(),
                            "risk" => risk = self.expect_string(),
                            "tentative" => {
                                if let Some(v) = self.expect_ident_or_string() {
                                    tentative = matches!(v.as_str(), "true" | "1" | "yes");
                                }
                            }
                            "code" => code = self.parse_string_or_ident_list(),
                            "link" | "links" => links = self.parse_ref_list(),
                            _ => {
                                let _ = self.parse_loose_json_value();
                            }
                        }
                        self.eat(&TokenKind::Comma);
                    }
                }
                lane.bars.push(TimelineBarIr {
                    id: bid,
                    title: btitle,
                    start,
                    end,
                    badges,
                    note,
                    risk,
                    tentative,
                    code,
                    code_refs: Vec::new(),
                    links,
                    when: active_when.cloned(),
                    span: Some(bspan),
                });
                continue;
            }
            self.advance();
        }
    }

    // ========================================================================
    // Reactive Pipe Table (`table`)
    // ========================================================================
    pub fn parse_table_block(&mut self) -> Option<TableIr> {
        let span = self.peek().span(&self.file);
        let id = self.expect_ident()?;
        let title = if matches!(self.peek().kind, TokenKind::String(_)) {
            self.expect_string().unwrap_or_else(|| id.clone())
        } else {
            id.clone()
        };
        let mut table = TableIr {
            id,
            title,
            columns: Vec::new(),
            rows: Vec::new(),
            span: Some(span),
        };
        if !self.expect(&TokenKind::LBrace, "'{'") {
            return Some(table);
        }
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            if self.eat_ident("columns") {
                self.eat(&TokenKind::Colon);
                table.columns = self.parse_table_columns_list();
                continue;
            }
            if let TokenKind::TableRow(raw_line) = self.peek().kind.clone() {
                let row_tok = self.advance();
                if let Some(row) = parse_pipe_table_row(
                    raw_line.trim(),
                    table.rows.len(),
                    SourceSpan {
                        file: self.file.clone(),
                        line: row_tok.line,
                        col: row_tok.col,
                    },
                    &mut self.diagnostics,
                ) {
                    table.rows.push(row);
                }
                continue;
            }
            self.error_here(format!("Unexpected token in table: {:?}", self.peek().kind));
            self.advance();
        }
        Some(table)
    }

    /// 按逗号分隔解析表格列名列表；单个未加引号列名中若含空格（多个连续 token），自动合并为同一列。
    pub(crate) fn parse_table_columns_list(&mut self) -> Vec<String> {
        let mut cols = Vec::new();
        if !self.eat(&TokenKind::LBracket) {
            if let Some(one) = self.expect_ident_or_string() {
                cols.push(one);
            }
            return cols;
        }
        let mut parts: Vec<String> = Vec::new();
        loop {
            self.skip_newlines();
            match &self.peek().kind {
                TokenKind::RBracket | TokenKind::Eof => {
                    if !parts.is_empty() {
                        cols.push(parts.join(" "));
                    }
                    self.eat(&TokenKind::RBracket);
                    break;
                }
                TokenKind::Comma => {
                    self.advance();
                    if !parts.is_empty() {
                        cols.push(parts.join(" "));
                        parts.clear();
                    }
                }
                TokenKind::String(s) => {
                    let s = s.clone();
                    self.advance();
                    parts.push(s);
                }
                TokenKind::Ident(s) => {
                    let s = s.clone();
                    self.advance();
                    parts.push(s);
                }
                TokenKind::Number(n) => {
                    let s = if n.fract() == 0.0 {
                        format!("{}", *n as i64)
                    } else {
                        n.to_string()
                    };
                    self.advance();
                    parts.push(s);
                }
                _ => {
                    self.advance();
                }
            }
        }
        cols
    }

    // ========================================================================
    // Reactive Doc Block (`doc`)
    // ========================================================================
    pub fn parse_doc_block(&mut self) -> Option<DocIr> {
        let span = self.peek().span(&self.file);
        let id = self.expect_ident()?;
        let title = if matches!(self.peek().kind, TokenKind::String(_)) {
            self.expect_string().unwrap_or_else(|| id.clone())
        } else {
            id.clone()
        };
        let mut doc = DocIr {
            id,
            title,
            blocks: Vec::new(),
            span: Some(span),
        };
        if self.expect(&TokenKind::LBrace, "'{'") {
            let mut counter = 0usize;
            self.parse_doc_blocks(&mut doc.blocks, &mut counter, None);
        }
        Some(doc)
    }

    fn parse_doc_blocks(
        &mut self,
        blocks: &mut Vec<DocBlockIr>,
        counter: &mut usize,
        active_when: Option<&ConditionExpr>,
    ) {
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            if self.eat_ident("when") {
                if let Some(cond) = self.parse_when_header() {
                    let combined = combine_when(active_when, &cond);
                    if self.expect(&TokenKind::LBrace, "'{'") {
                        self.parse_doc_blocks(blocks, counter, Some(&combined));
                    }
                    self.skip_newlines();
                    if self.eat_ident("else") {
                        let neg = ConditionExpr::Not {
                            expr: Box::new(cond),
                        };
                        let else_c = combine_when(active_when, &neg);
                        if self.expect(&TokenKind::LBrace, "'{'") {
                            self.parse_doc_blocks(blocks, counter, Some(&else_c));
                        }
                    }
                }
                continue;
            }
            if self.eat_ident("row") || self.eat_ident("grid") {
                let bspan = self.peek().span(&self.file);
                let mut cols: Option<String> = None;
                let mut gap: Option<u32> = None;
                if self.eat(&TokenKind::LParen) {
                    while !self.eat(&TokenKind::RParen)
                        && !matches!(self.peek().kind, TokenKind::Eof)
                    {
                        if let Some(k) = self.expect_ident() {
                            self.eat(&TokenKind::Colon);
                            match k.as_str() {
                                "cols" => cols = self.expect_ident_or_string(),
                                "gap" => gap = self.expect_number().map(|n| n.max(0.0).round() as u32),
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
                let mut children = Vec::new();
                if self.expect(&TokenKind::LBrace, "'{' after row/grid") {
                    self.parse_doc_blocks(&mut children, counter, None);
                }
                *counter += 1;
                blocks.push(DocBlockIr {
                    id: format!("row_{}", *counter),
                    kind: "row".into(),
                    title: None,
                    content: String::new(),
                    when: active_when.cloned(),
                    cols,
                    gap,
                    children,
                    chart: None,
                    span: Some(bspan),
                });
                continue;
            }
            if self.eat_ident("chart") {
                let bspan = self.peek().span(&self.file);
                let Some(cid) = self.expect_ident() else {
                    continue;
                };
                let ctitle = if matches!(self.peek().kind, TokenKind::String(_)) {
                    self.expect_string()
                } else {
                    None
                };
                let mut spec = DocChartSpec {
                    chart_kind: "preset_compare".into(),
                    source_kind: "graph".into(),
                    source_graph: String::new(),
                    sources: Vec::new(),
                    done_badges: Vec::new(),
                    partial_badges: Vec::new(),
                    stack_by: Vec::new(),
                    baseline: None,
                    unit: None,
                    height: None,
                };
                if self.expect(&TokenKind::LBrace, "'{' after chart") {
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
                            "source" => {
                                if let Some(first) = self.expect_ident_or_string() {
                                    if matches!(first.as_str(), "graph" | "table" | "board")
                                        && self.eat(&TokenKind::LParen)
                                    {
                                        spec.source_kind = first;
                                        if let Some(sid) = self.expect_ident_or_string() {
                                            spec.source_graph = sid;
                                        }
                                        self.expect(&TokenKind::RParen, "')'");
                                    } else {
                                        spec.source_kind = "graph".into();
                                        spec.source_graph = first;
                                    }
                                }
                            }
                            "sources" => {
                                if self.expect(&TokenKind::LBracket, "'[' after sources") {
                                    loop {
                                        self.skip_newlines();
                                        if self.eat(&TokenKind::RBracket)
                                            || matches!(self.peek().kind, TokenKind::Eof)
                                        {
                                            break;
                                        }
                                        if let Some(first) = self.expect_ident_or_string() {
                                            let (src_kind, src_id) = if matches!(
                                                first.as_str(),
                                                "graph" | "table" | "board"
                                            ) && self.eat(&TokenKind::LParen)
                                            {
                                                let sid = self
                                                    .expect_ident_or_string()
                                                    .unwrap_or_default();
                                                self.expect(&TokenKind::RParen, "')'");
                                                (first, sid)
                                            } else {
                                                ("table".to_string(), first)
                                            };
                                            let label = if matches!(
                                                self.peek().kind,
                                                TokenKind::String(_)
                                            ) {
                                                self.expect_string()
                                            } else {
                                                None
                                            };
                                            if !src_id.is_empty() {
                                                spec.sources.push(ChartSourceRef {
                                                    kind: src_kind,
                                                    id: src_id,
                                                    label,
                                                });
                                            }
                                        } else {
                                            self.advance();
                                        }
                                        self.eat(&TokenKind::Comma);
                                    }
                                }
                            }
                            "done_badges" => {
                                spec.done_badges = self.parse_string_or_ident_list();
                            }
                            "partial_badges" => {
                                spec.partial_badges = self.parse_string_or_ident_list();
                            }
                            "kind" => {
                                if let Some(v) = self.expect_ident_or_string() {
                                    spec.chart_kind = v;
                                }
                            }
                            "stack_by" => {
                                spec.stack_by = self.parse_string_or_ident_list();
                            }
                            "baseline" => {
                                spec.baseline = self.expect_ident_or_string();
                            }
                            "unit" => {
                                spec.unit = self.expect_ident_or_string();
                            }
                            "height" => {
                                spec.height = self.expect_number().map(|n| n.max(0.0).round() as u32);
                            }
                            _ => {
                                let _ = self.parse_loose_json_value();
                            }
                        }
                        self.eat(&TokenKind::Comma);
                    }
                }
                blocks.push(DocBlockIr {
                    id: cid,
                    kind: "chart".into(),
                    title: ctitle,
                    content: String::new(),
                    when: active_when.cloned(),
                    cols: None,
                    gap: None,
                    children: Vec::new(),
                    chart: Some(spec),
                    span: Some(bspan),
                });
                continue;
            }
            if self.eat_ident("callout") {
                let bspan = self.peek().span(&self.file);
                let kind = self.expect_ident().unwrap_or_else(|| "info".into());
                let ctitle = if matches!(self.peek().kind, TokenKind::String(_)) {
                    self.expect_string()
                } else {
                    None
                };
                let mut content = String::new();
                if self.expect(&TokenKind::LBrace, "'{'") {
                    self.skip_newlines();
                    if let Some(s) = self.expect_string() {
                        content = s;
                    }
                    self.skip_newlines();
                    self.expect(&TokenKind::RBrace, "'}'");
                }
                *counter += 1;
                blocks.push(DocBlockIr {
                    id: format!("b_{}", *counter),
                    kind,
                    title: ctitle,
                    content,
                    when: active_when.cloned(),
                    cols: None,
                    gap: None,
                    children: Vec::new(),
                    chart: None,
                    span: Some(bspan),
                });
                continue;
            }
            if self.eat_ident("markdown") {
                let bspan = self.peek().span(&self.file);
                let mtitle = if matches!(self.peek().kind, TokenKind::String(_)) {
                    self.expect_string()
                } else {
                    None
                };
                let mut content = String::new();
                if self.expect(&TokenKind::LBrace, "'{'") {
                    self.skip_newlines();
                    if let Some(s) = self.expect_string() {
                        content = s;
                    }
                    self.skip_newlines();
                    self.expect(&TokenKind::RBrace, "'}'");
                }
                *counter += 1;
                blocks.push(DocBlockIr {
                    id: format!("b_{}", *counter),
                    kind: "markdown".into(),
                    title: mtitle,
                    content,
                    when: active_when.cloned(),
                    cols: None,
                    gap: None,
                    children: Vec::new(),
                    chart: None,
                    span: Some(bspan),
                });
                continue;
            }
            if matches!(self.peek().kind, TokenKind::String(_)) {
                let bspan = self.peek().span(&self.file);
                let content = self.expect_string().unwrap_or_default();
                *counter += 1;
                blocks.push(DocBlockIr {
                    id: format!("b_{}", *counter),
                    kind: "markdown".into(),
                    title: None,
                    content,
                    when: active_when.cloned(),
                    cols: None,
                    gap: None,
                    children: Vec::new(),
                    chart: None,
                    span: Some(bspan),
                });
                continue;
            }
            self.error_here(format!("Unexpected token in doc: {:?}", self.peek().kind));
            self.advance();
        }
    }

    // ========================================================================
    // Interactive Kanban Board (`board`)
    // ========================================================================
    pub fn parse_board_block(&mut self) -> Option<BoardIr> {
        let span = self.peek().span(&self.file);
        let id = self.expect_ident()?;
        let title = if matches!(self.peek().kind, TokenKind::String(_)) {
            self.expect_string().unwrap_or_else(|| id.clone())
        } else {
            id.clone()
        };
        let mut board = BoardIr {
            id,
            title,
            kind: "issue".into(),
            prefix: "ISS".into(),
            columns: Vec::new(),
            priorities: vec!["P0".into(), "P1".into(), "P2".into(), "P3".into()],
            tags: Vec::new(),
            items: Vec::new(),
            span: Some(span),
        };
        if !self.expect(&TokenKind::LBrace, "'{'") {
            return Some(board);
        }
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            if self.eat_ident("kind") {
                self.eat(&TokenKind::Colon);
                if let Some(k) = self.expect_ident_or_string() {
                    board.kind = k;
                }
            } else if self.eat_ident("prefix") {
                self.eat(&TokenKind::Colon);
                if let Some(p) = self.expect_ident_or_string() {
                    board.prefix = p;
                }
            } else if self.eat_ident("priorities") {
                self.eat(&TokenKind::Colon);
                let list = self.parse_string_or_ident_list();
                if !list.is_empty() {
                    board.priorities = list;
                }
            } else if self.eat_ident("tags") {
                self.eat(&TokenKind::Colon);
                board.tags = self.parse_string_or_ident_list();
            } else if self.eat_ident("columns") {
                if self.eat(&TokenKind::Colon) {
                    let list = self.parse_string_or_ident_list();
                    for col_id in list {
                        let terminal = matches!(col_id.as_str(), "done" | "closed" | "resolved");
                        board.columns.push(BoardColumnIr {
                            title: col_id.clone(),
                            id: col_id,
                            color: if terminal { "green".into() } else { "slate".into() },
                            terminal,
                        });
                    }
                } else if self.expect(&TokenKind::LBrace, "'{' after columns") {
                    loop {
                        self.skip_newlines();
                        if self.eat(&TokenKind::RBrace)
                            || matches!(self.peek().kind, TokenKind::Eof)
                        {
                            break;
                        }
                        let Some(cid) = self.expect_ident() else {
                            self.advance();
                            continue;
                        };
                        let ctitle = if matches!(self.peek().kind, TokenKind::String(_)) {
                            self.expect_string().unwrap_or_else(|| cid.clone())
                        } else {
                            cid.clone()
                        };
                        let mut color = "slate".to_string();
                        let mut terminal = false;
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
                                            color = c;
                                        }
                                    }
                                    "terminal" => {
                                        if let Some(v) = self.expect_ident_or_string() {
                                            terminal = v == "true";
                                        }
                                    }
                                    _ => {
                                        let _ = self.parse_loose_json_value();
                                    }
                                }
                                self.eat(&TokenKind::Comma);
                            }
                        }
                        board.columns.push(BoardColumnIr {
                            id: cid,
                            title: ctitle,
                            color,
                            terminal,
                        });
                    }
                }
            } else if self.eat_ident("item") {
                if let Some(item) = self.parse_board_seed_item(None) {
                    board.items.push(item);
                }
            } else if self.eat_ident("when") {
                if let Some(cond) = self.parse_when_header()
                    && self.expect(&TokenKind::LBrace, "'{' after when")
                {
                    loop {
                        self.skip_newlines();
                        if self.eat(&TokenKind::RBrace)
                            || matches!(self.peek().kind, TokenKind::Eof)
                        {
                            break;
                        }
                        if self.eat_ident("item") {
                            if let Some(item) = self.parse_board_seed_item(Some(&cond)) {
                                board.items.push(item);
                            }
                        } else {
                            self.advance();
                        }
                    }
                }
            } else {
                self.error_here(format!("Unexpected token in board: {:?}", self.peek().kind));
                self.advance();
            }
        }
        Some(board)
    }

    fn parse_board_seed_item(&mut self, active_when: Option<&ConditionExpr>) -> Option<BoardSeedItemIr> {
        let span = self.peek().span(&self.file);
        let id = self.expect_ident_or_string()?;
        let title = if matches!(self.peek().kind, TokenKind::String(_)) {
            self.expect_string().unwrap_or_else(|| id.clone())
        } else {
            id.clone()
        };
        let mut item = BoardSeedItemIr {
            id,
            title,
            column: "open".into(),
            priority: "P2".into(),
            tags: Vec::new(),
            description: String::new(),
            repro_steps: None,
            target: None,
            code: Vec::new(),
            code_refs: Vec::new(),
            when: active_when.cloned(),
            span: Some(span),
        };
        if self.eat(&TokenKind::LBrace) {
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
                    "column" | "status" => {
                        if let Some(v) = self.expect_ident_or_string() {
                            item.column = v;
                        }
                    }
                    "priority" | "severity" => {
                        if let Some(v) = self.expect_ident_or_string() {
                            item.priority = v;
                        }
                    }
                    "tags" => {
                        item.tags = self.parse_string_or_ident_list();
                    }
                    "description" | "note" => {
                        if let Some(v) = self.expect_string() {
                            item.description = v;
                        }
                    }
                    "steps" | "repro" | "repro_steps" => {
                        item.repro_steps = self.expect_string();
                    }
                    "link" | "target" | "ref" => {
                        item.target = self.parse_ref_target();
                    }
                    "code" => {
                        item.code = self.parse_string_or_ident_list();
                    }
                    _ => {
                        let _ = self.parse_loose_json_value();
                    }
                }
                self.eat(&TokenKind::Comma);
            }
        }
        Some(item)
    }

    // ========================================================================
    // Composable View (`view`)
    // ========================================================================
    pub fn parse_view_block(&mut self) -> Option<ViewIr> {
        let span = self.peek().span(&self.file);
        let id = self.expect_ident()?;
        let title = if matches!(self.peek().kind, TokenKind::String(_)) {
            self.expect_string().unwrap_or_else(|| id.clone())
        } else {
            id.clone()
        };
        let mut view = ViewIr {
            id,
            title,
            pin_decisions: Vec::new(),
            mode: None,
            metrics: Vec::new(),
            grid_cols: None,
            grid_rows: None,
            gap: None,
            panels: Vec::new(),
            span: Some(span),
        };
        if !self.expect(&TokenKind::LBrace, "'{'") {
            return Some(view);
        }
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            if self.eat_ident("pin_decisions") {
                self.eat(&TokenKind::Colon);
                view.pin_decisions = self.parse_string_or_ident_list();
            } else if self.eat_ident("mode") {
                self.eat(&TokenKind::Colon);
                view.mode = self.expect_ident_or_string();
            } else if self.eat_ident("metrics") {
                self.parse_view_metrics(&mut view);
            } else if self.eat_ident("layout") {
                self.eat(&TokenKind::Colon);
                let _ = self.expect_ident(); // grid
                if self.eat(&TokenKind::LParen) {
                    while !self.eat(&TokenKind::RParen)
                        && !matches!(self.peek().kind, TokenKind::Eof)
                    {
                        if let Some(k) = self.expect_ident() {
                            self.eat(&TokenKind::Colon);
                            match k.as_str() {
                                "cols" => view.grid_cols = self.expect_ident_or_string(),
                                "rows" => view.grid_rows = self.expect_ident_or_string(),
                                "gap" => view.gap = self.expect_number(),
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
                if self.expect(&TokenKind::LBrace, "'{' after view layout") {
                    self.parse_view_panels(&mut view);
                }
            } else if self.eat_ident("panel") {
                if let Some(p) = self.parse_single_panel() {
                    view.panels.push(p);
                }
            } else {
                self.advance();
            }
        }
        Some(view)
    }

    fn parse_view_metrics(&mut self, view: &mut ViewIr) {
        if !self.expect(&TokenKind::LBrace, "'{'") {
            return;
        }
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            let Some(label) = self.expect_ident_or_string() else {
                self.advance();
                continue;
            };
            self.eat(&TokenKind::Eq);
            self.eat(&TokenKind::Colon);
            // Parse `count(checkout_flow.active_nodes where badge == 新开发)` or `count(decisions where status == pending)`
            let _ = self.eat_ident("count");
            if self.eat(&TokenKind::LParen) {
                let first = self.expect_ident().unwrap_or_default();
                let (diagram_id, target) = if self.eat(&TokenKind::Dot) {
                    let tgt = self.expect_ident().unwrap_or_else(|| "active_nodes".into());
                    (Some(first), tgt)
                } else {
                    (None, first)
                };
                let mut filter_field = None;
                let mut filter_value = None;
                if self.eat_ident("where") {
                    filter_field = self.expect_ident();
                    self.eat(&TokenKind::EqEq);
                    filter_value = self.expect_ident_or_string();
                }
                self.expect(&TokenKind::RParen, "')'");
                view.metrics.push(MetricSpecIr {
                    label,
                    target,
                    diagram_id,
                    filter_field,
                    filter_value,
                });
            }
        }
    }

    fn parse_view_panels(&mut self, view: &mut ViewIr) {
        loop {
            self.skip_newlines();
            if self.eat(&TokenKind::RBrace) || matches!(self.peek().kind, TokenKind::Eof) {
                break;
            }
            if self.eat_ident("panel") {
                if let Some(p) = self.parse_single_panel() {
                    view.panels.push(p);
                }
            } else {
                self.advance();
            }
        }
    }

    fn parse_single_panel(&mut self) -> Option<ViewPanelIr> {
        let kind = self.expect_ident()?;
        self.expect(&TokenKind::LParen, "'('");
        let target_id = self.expect_ident()?;
        self.expect(&TokenKind::RParen, "')'");
        let mut panel = ViewPanelIr {
            kind,
            target_id,
            tabs: Vec::new(),
            at: None,
            span: None,
        };
        if self.eat(&TokenKind::LBrace) {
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
                    "at" => {
                        if let Some([r, c]) = self.parse_pair_or_single_f64() {
                            panel.at = Some([r as u32, c as u32]);
                        }
                    }
                    "span" => {
                        if let Some([r, c]) = self.parse_pair_or_single_f64() {
                            panel.span = Some([r as u32, c as u32]);
                        }
                    }
                    "tabs" => {
                        if self.eat(&TokenKind::LBracket) {
                            loop {
                                self.skip_newlines();
                                if self.eat(&TokenKind::RBracket)
                                    || matches!(self.peek().kind, TokenKind::Eof)
                                {
                                    break;
                                }
                                if let Some(tk) = self.expect_ident() {
                                    self.expect(&TokenKind::LParen, "'('");
                                    let tid = self.expect_ident().unwrap_or_default();
                                    self.expect(&TokenKind::RParen, "')'");
                                    panel.tabs.push(ViewTabRef {
                                        kind: tk,
                                        target_id: tid,
                                    });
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
        Some(panel)
    }
}

fn parse_pipe_table_row(
    raw_line: &str,
    row_idx: usize,
    span: SourceSpan,
    diagnostics: &mut Vec<arch_ir::Diagnostic>,
) -> Option<TableRowIr> {
    // Strip leading '|'
    let trimmed = raw_line.strip_prefix('|')?.trim();
    // Find last '|' separating cells from trailing annotations (`#R1 @when(...) @ref(...)`)
    let last_pipe = trimmed.rfind('|')?;
    let cells_part = &trimmed[..last_pipe];
    let tail_part = trimmed[last_pipe + 1..].trim();

    let cells: Vec<String> = cells_part
        .split('|')
        .map(|c| c.trim().to_string())
        .collect();

    // Skip Markdown separator rows like `--- | ---`
    if cells
        .iter()
        .all(|c| c.chars().all(|ch| ch == '-' || ch == ':' || ch == ' '))
    {
        return None;
    }

    let mut row_id = format!("R{}", row_idx + 1);
    let mut when_expr = None;
    let mut refs: Vec<RefTarget> = Vec::new();
    let mut code: Vec<String> = Vec::new();

    if !tail_part.is_empty() {
        match crate::lexer::tokenize(tail_part) {
            Ok(toks) => {
                let mut sub = Parser::new(span.file.clone(), tail_part, toks);
                while !matches!(sub.peek().kind, TokenKind::Eof) {
                    sub.skip_newlines();
                    if sub.eat(&TokenKind::Hash) {
                        if let Some(id) = sub.expect_ident() {
                            row_id = id;
                        }
                    } else if sub.eat(&TokenKind::At) {
                        if sub.eat_ident("when") {
                            when_expr = sub.parse_when_header();
                        } else if sub.eat_ident("ref") {
                            if sub.eat(&TokenKind::LParen) {
                                while !sub.eat(&TokenKind::RParen)
                                    && !matches!(sub.peek().kind, TokenKind::Eof)
                                {
                                    if let Some(r) = sub.parse_ref_target() {
                                        refs.push(r);
                                    } else {
                                        sub.advance();
                                    }
                                    sub.eat(&TokenKind::Comma);
                                }
                            }
                        } else if sub.eat_ident("code") {
                            if sub.eat(&TokenKind::LParen) {
                                while !sub.eat(&TokenKind::RParen)
                                    && !matches!(sub.peek().kind, TokenKind::Eof)
                                {
                                    if let Some(c) = sub.expect_ident_or_string() {
                                        code.push(c);
                                    } else {
                                        sub.advance();
                                    }
                                    sub.eat(&TokenKind::Comma);
                                }
                            }
                        } else {
                            sub.advance();
                        }
                    } else {
                        sub.advance();
                    }
                }
                for mut d in sub.diagnostics {
                    d.line = span.line;
                    diagnostics.push(d);
                }
            }
            Err((_, col, msg)) => {
                diagnostics.push(arch_ir::Diagnostic {
                    severity: "error".into(),
                    file: span.file.clone(),
                    line: span.line,
                    col: span.col + col,
                    message: format!("Invalid table row annotation: {}", msg),
                });
            }
        }
    }

    Some(TableRowIr {
        id: row_id,
        cells,
        when: when_expr,
        refs,
        code,
        code_refs: Vec::new(),
        span: Some(span),
    })
}
