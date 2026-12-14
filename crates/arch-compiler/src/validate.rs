use arch_ir::{
    media_kind_matches_mime, media_mime_for_path, normalize_git_host, normalize_repo_url,
    parse_inline_code_refs, parse_inline_media_refs, resolve_code_anchor, CodeAnchorIr,
    ConditionExpr, Diagnostic, DocBlockIr, MediaRefIr, RefTarget, SequenceStepIr, SourceSpan,
    WorkspaceIr, WorkspaceMeta,
};
use std::collections::{BTreeMap, HashSet};
#[cfg(feature = "fs")]
use std::path::Path;

pub fn validate_workspace(ir: &mut WorkspaceIr) {
    let mut diags: Vec<Diagnostic> = Vec::new();

    // 1. Decision symbol table: id -> (kind, ordered options, option set)
    let mut decision_opts: BTreeMap<String, (String, Vec<String>, HashSet<String>)> =
        BTreeMap::new();
    for d in &ir.decisions {
        if decision_opts.contains_key(&d.id) {
            push_diag(&mut diags, "error", d.span.as_ref(), format!("Duplicate decision '{}'", d.id));
        }
        let ordered: Vec<String> = d.options.iter().map(|o| o.id.clone()).collect();
        let opts: HashSet<String> = ordered.iter().cloned().collect();
        decision_opts.insert(d.id.clone(), (d.kind.clone(), ordered, opts));
    }

    // 2. Diagram element symbol table (diagram_id -> set of element IDs)
    let mut symbols: BTreeMap<String, HashSet<String>> = BTreeMap::new();
    for g in &ir.graphs {
        let entry = symbols.entry(g.id.clone()).or_default();
        for gr in &g.groups {
            entry.insert(gr.id.clone());
        }
        for n in &g.nodes {
            if !entry.insert(n.id.clone()) {
                push_diag(&mut diags, "warning", n.span.as_ref(), format!("Duplicate node '{}' in graph '{}'", n.id, g.id));
            }
        }
    }
    for s in &ir.sequences {
        let entry = symbols.entry(s.id.clone()).or_default();
        for p in &s.participants {
            entry.insert(p.id.clone());
        }
    }
    for e in &ir.ers {
        let entry = symbols.entry(e.id.clone()).or_default();
        for ent in &e.entities {
            entry.insert(ent.id.clone());
        }
    }
    for t in &ir.timelines {
        let entry = symbols.entry(t.id.clone()).or_default();
        for l in &t.lanes {
            entry.insert(l.id.clone());
            for b in &l.bars {
                entry.insert(b.id.clone());
            }
        }
        for m in &t.milestones {
            entry.insert(m.id.clone());
        }
    }
    for tb in &ir.tables {
        let entry = symbols.entry(tb.id.clone()).or_default();
        for r in &tb.rows {
            entry.insert(r.id.clone());
        }
    }
    for doc in &ir.docs {
        let entry = symbols.entry(doc.id.clone()).or_default();
        doc.visit_blocks(&mut |b| {
            entry.insert(b.id.clone());
        });
    }
    for bd in &ir.boards {
        let entry = symbols.entry(bd.id.clone()).or_default();
        for item in &bd.items {
            entry.insert(item.id.clone());
        }
    }
    for ui in &ir.uis {
        let entry = symbols.entry(ui.id.clone()).or_default();
        let mut seen_explicit: HashSet<String> = HashSet::new();
        for screen in &ui.screens {
            if !seen_explicit.insert(screen.id.clone()) {
                push_diag(
                    &mut diags,
                    "warning",
                    screen.span.as_ref().or(ui.span.as_ref()),
                    format!(
                        "Duplicate screen ID '{}' in ui '{}'",
                        screen.id, ui.id
                    ),
                );
            }
            entry.insert(screen.id.clone());
        }
        ui.visit_nodes(&mut |n| {
            if n.explicit_id && !seen_explicit.insert(n.id.clone()) {
                push_diag(
                    &mut diags,
                    "warning",
                    n.span.as_ref().or(ui.span.as_ref()),
                    format!(
                        "Duplicate explicit node ID '{}' in ui '{}'",
                        n.id, ui.id
                    ),
                );
            }
            entry.insert(n.id.clone());
        });
    }

    // 3. Validate presets
    for preset in &ir.presets {
        for (k, val) in &preset.values {
            match decision_opts.get(k) {
                None => push_diag(&mut diags, "error", preset.span.as_ref(), format!("Preset '{}' references unknown decision '{}'", preset.name, k)),
                Some((kind, _, opts)) if kind == "enum" => {
                    if let Some(s) = val.as_str()
                        && !opts.is_empty()
                        && !opts.contains(s)
                    {
                        push_diag(&mut diags, "error", preset.span.as_ref(), format!("Preset '{}' sets unknown option '{}' for decision '{}'", preset.name, s, k));
                    }
                }
                _ => {}
            }
        }
    }

    // 4. Validate graphs: choices, edges, when expressions, links
    for g in &ir.graphs {
        let g_elems = symbols.get(&g.id).cloned().unwrap_or_default();
        for ch in &g.choices {
            match decision_opts.get(&ch.decision) {
                None => push_diag(
                    &mut diags,
                    "error",
                    ch.span.as_ref(),
                    format!("Choice block in graph '{}' references unknown decision '{}'", g.id, ch.decision),
                ),
                Some((kind, ordered_opts, opt_set)) => {
                    let mut seen: HashSet<String> = HashSet::new();
                    for opt in &ch.options {
                        if !seen.insert(opt.clone()) {
                            push_diag(
                                &mut diags,
                                "warning",
                                ch.span.as_ref(),
                                format!("Duplicate option '{}' in choice '{}' of graph '{}'", opt, ch.decision, g.id),
                            );
                        }
                        if kind == "enum" && !opt_set.is_empty() && !opt_set.contains(opt) {
                            push_diag(
                                &mut diags,
                                "error",
                                ch.span.as_ref(),
                                format!("Choice '{}' in graph '{}' uses unknown option '{}'", ch.decision, g.id, opt),
                            );
                        } else if kind == "bool" && opt != "true" && opt != "false" {
                            push_diag(
                                &mut diags,
                                "error",
                                ch.span.as_ref(),
                                format!("Boolean choice '{}' in graph '{}' expects 'true' or 'false', found '{}'", ch.decision, g.id, opt),
                            );
                        }
                    }
                    // Exhaustiveness warning so no branch is accidentally omitted on the canvas
                    let expected: Vec<String> = if kind == "bool" {
                        vec!["true".into(), "false".into()]
                    } else {
                        ordered_opts.clone()
                    };
                    let missing: Vec<String> = expected
                        .into_iter()
                        .filter(|o| !seen.contains(o))
                        .collect();
                    if !missing.is_empty() {
                        push_diag(
                            &mut diags,
                            "warning",
                            ch.span.as_ref(),
                            format!(
                                "Choice '{}' in graph '{}' is missing option(s) [{}]; add explicit branch node(s) so all branches are visible on canvas",
                                ch.decision,
                                g.id,
                                missing.join(", ")
                            ),
                        );
                    }
                }
            }
        }
        for n in &g.nodes {
            if let Some(w) = &n.when {
                validate_when(w, n.span.as_ref(), &decision_opts, &mut diags);
                if n.choice.is_none() && is_merged_branch_condition(w) {
                    push_diag(
                        &mut diags,
                        "warning",
                        n.span.as_ref(),
                        format!(
                            "Node '{}' in graph '{}' merges multiple branch options into one 'when' condition; split into explicit nodes using 'choice <decision> {{ option ... }}' so every branch is visible and clickable on canvas",
                            n.id, g.id
                        ),
                    );
                }
            }
            for l in &n.links {
                validate_ref(l, n.span.as_ref(), &symbols, &mut diags);
            }
            if let Some(dd) = &n.drilldown {
                if dd.diagram == g.id && dd.element.is_none() {
                    push_diag(
                        &mut diags,
                        "error",
                        n.span.as_ref(),
                        format!(
                            "Node '{}' in graph '{}' cannot drill down into its own graph",
                            n.id, g.id
                        ),
                    );
                } else {
                    match symbols.get(&dd.diagram) {
                        None => push_diag(
                            &mut diags,
                            "error",
                            n.span.as_ref(),
                            format!(
                                "Node '{}' in graph '{}' drilldown '@{}' points to unknown diagram",
                                n.id, g.id, dd.diagram
                            ),
                        ),
                        Some(elems) => {
                            if let Some(el) = &dd.element
                                && !elems.contains(el)
                            {
                                push_diag(
                                    &mut diags,
                                    "warning",
                                    n.span.as_ref(),
                                    format!(
                                        "Node '{}' in graph '{}' drilldown '@{}#{}' points to unknown element '{}'",
                                        n.id, g.id, dd.diagram, el, el
                                    ),
                                );
                            }
                        }
                    }
                }
            }
            if let Some(m) = &n.media {
                validate_media_ref(m, n.span.as_ref(), ir, &mut diags);
            }
            if let Some(a) = &n.audio {
                validate_media_ref(a, n.span.as_ref(), ir, &mut diags);
            }
        }
        for e in &g.edges {
            if !g_elems.contains(&e.from) {
                push_diag(&mut diags, "error", e.span.as_ref(), format!("Edge references unknown source node '{}' in graph '{}'", e.from, g.id));
            }
            if !g_elems.contains(&e.to) {
                push_diag(&mut diags, "error", e.span.as_ref(), format!("Edge references unknown target node '{}' in graph '{}'", e.to, g.id));
            }
            if let Some(w) = &e.when {
                validate_when(w, e.span.as_ref(), &decision_opts, &mut diags);
            }
        }
    }

    // 4a. Detect cross-graph drilldown cycles (warning only)
    validate_drilldown_cycles(ir, &mut diags);

    // 4b. Validate timelines (stages axis) and boards
    for tl in &ir.timelines {
        if tl.axis_kind == "stages" {
            if tl.stages.is_empty() {
                push_diag(
                    &mut diags,
                    "error",
                    tl.span.as_ref(),
                    format!("Timeline '{}' uses stages axis but defines no stages", tl.id),
                );
            } else {
                let stage_set: HashSet<&str> = tl.stages.iter().map(|s| s.as_str()).collect();
                for lane in &tl.lanes {
                    for bar in &lane.bars {
                        if !stage_set.contains(bar.start.as_str()) {
                            push_diag(
                                &mut diags,
                                "warning",
                                bar.span.as_ref().or(tl.span.as_ref()),
                                format!(
                                    "Timeline '{}' bar '{}' start stage '{}' is not listed in axis stages",
                                    tl.id, bar.id, bar.start
                                ),
                            );
                        }
                        if !stage_set.contains(bar.end.as_str()) {
                            push_diag(
                                &mut diags,
                                "warning",
                                bar.span.as_ref().or(tl.span.as_ref()),
                                format!(
                                    "Timeline '{}' bar '{}' end stage '{}' is not listed in axis stages",
                                    tl.id, bar.id, bar.end
                                ),
                            );
                        }
                    }
                }
                for ms in &tl.milestones {
                    if !stage_set.contains(ms.at.as_str()) {
                        push_diag(
                            &mut diags,
                            "warning",
                            tl.span.as_ref(),
                            format!(
                                "Timeline '{}' milestone '{}' stage '{}' is not listed in axis stages",
                                tl.id, ms.id, ms.at
                            ),
                        );
                    }
                }
            }
        }
    }

    for bd in &ir.boards {
        if bd.columns.is_empty() {
            push_diag(
                &mut diags,
                "error",
                bd.span.as_ref(),
                format!("Board '{}' must declare at least one column", bd.id),
            );
        }
        let mut col_ids: HashSet<&str> = HashSet::new();
        for c in &bd.columns {
            if !col_ids.insert(c.id.as_str()) {
                push_diag(
                    &mut diags,
                    "error",
                    bd.span.as_ref(),
                    format!("Board '{}' defines duplicate column '{}'", bd.id, c.id),
                );
            }
        }
        for item in &bd.items {
            if !col_ids.is_empty() && !col_ids.contains(item.column.as_str()) {
                push_diag(
                    &mut diags,
                    "error",
                    item.span.as_ref().or(bd.span.as_ref()),
                    format!(
                        "Board '{}' item '{}' references unknown column '{}'",
                        bd.id, item.id, item.column
                    ),
                );
            }
            if let Some(w) = &item.when {
                validate_when(w, item.span.as_ref(), &decision_opts, &mut diags);
            }
            if let Some(rf) = &item.target {
                validate_ref(rf, item.span.as_ref(), &symbols, &mut diags);
            }
        }
    }

    // 5. Validate tables & docs
    for tb in &ir.tables {
        let col_count = tb.columns.len();
        for r in &tb.rows {
            if col_count > 0 && r.cells.len() != col_count {
                push_diag(
                    &mut diags,
                    "error",
                    r.span.as_ref(),
                    format!(
                        "Table '{}' row '{}' has {} cell(s), expected {} column(s)",
                        tb.id,
                        r.id,
                        r.cells.len(),
                        col_count
                    ),
                );
            }
            if let Some(w) = &r.when {
                validate_when(w, r.span.as_ref(), &decision_opts, &mut diags);
            }
            for rf in &r.refs {
                validate_ref(rf, r.span.as_ref(), &symbols, &mut diags);
            }
            for cell in &r.cells {
                for m in parse_inline_media_refs(cell) {
                    validate_media_ref(&m, r.span.as_ref().or(tb.span.as_ref()), ir, &mut diags);
                }
            }
        }
    }
    let graph_ids: HashSet<&str> = ir.graphs.iter().map(|g| g.id.as_str()).collect();
    let table_ids: HashSet<&str> = ir.tables.iter().map(|t| t.id.as_str()).collect();
    let board_ids: HashSet<&str> = ir.boards.iter().map(|b| b.id.as_str()).collect();
    let preset_names: HashSet<&str> = ir.presets.iter().map(|p| p.name.as_str()).collect();
    for doc in &ir.docs {
        doc.visit_blocks(&mut |b| {
            if let Some(w) = &b.when {
                validate_when(w, b.span.as_ref(), &decision_opts, &mut diags);
            }
            for m in parse_inline_media_refs(&b.content) {
                validate_media_ref(&m, b.span.as_ref().or(doc.span.as_ref()), ir, &mut diags);
            }
            if b.kind == "chart"
                && let Some(spec) = &b.chart
            {
                if spec.chart_kind != "preset_compare"
                    && spec.chart_kind != "decision_breakdown"
                    && spec.chart_kind != "status_summary"
                    && spec.chart_kind != "parity_overview"
                {
                    push_diag(
                        &mut diags,
                        "error",
                        b.span.as_ref(),
                        format!(
                            "Chart '{}' in doc '{}' uses unknown kind '{}' (expected 'preset_compare', 'decision_breakdown', 'status_summary', or 'parity_overview')",
                            b.id, doc.id, spec.chart_kind
                        ),
                    );
                }
                if spec.chart_kind == "parity_overview" {
                    if spec.sources.is_empty() {
                        push_diag(
                            &mut diags,
                            "error",
                            b.span.as_ref(),
                            format!(
                                "Chart '{}' in doc '{}' with kind 'parity_overview' must specify non-empty 'sources: [...]'",
                                b.id, doc.id
                            ),
                        );
                    }
                    for s in &spec.sources {
                        let ok = match s.kind.as_str() {
                            "table" => table_ids.contains(s.id.as_str()),
                            "board" => board_ids.contains(s.id.as_str()),
                            "graph" => graph_ids.contains(s.id.as_str()),
                            _ => false,
                        };
                        if !ok {
                            push_diag(
                                &mut diags,
                                "error",
                                b.span.as_ref(),
                                format!(
                                    "Chart '{}' in doc '{}' references unknown {} source '{}'",
                                    b.id, doc.id, s.kind, s.id
                                ),
                            );
                        }
                    }
                } else {
                    let src_ok = match spec.source_kind.as_str() {
                        "table" => !spec.source_graph.is_empty() && table_ids.contains(spec.source_graph.as_str()),
                        "board" => !spec.source_graph.is_empty() && board_ids.contains(spec.source_graph.as_str()),
                        _ => !spec.source_graph.is_empty() && graph_ids.contains(spec.source_graph.as_str()),
                    };
                    if !src_ok {
                        push_diag(
                            &mut diags,
                            "error",
                            b.span.as_ref(),
                            format!(
                                "Chart '{}' in doc '{}' references unknown {} source '{}'",
                                b.id, doc.id, spec.source_kind, spec.source_graph
                            ),
                        );
                    }
                }
                if let Some(base) = &spec.baseline
                    && !preset_names.contains(base.as_str())
                {
                    push_diag(
                        &mut diags,
                        "warning",
                        b.span.as_ref(),
                        format!(
                            "Chart '{}' in doc '{}' specifies unknown baseline preset '{}'",
                            b.id, doc.id, base
                        ),
                    );
                }
                if spec.source_kind != "board" {
                    for badge in &spec.stack_by {
                        if !ir.meta.badges.contains_key(badge) {
                            push_diag(
                                &mut diags,
                                "warning",
                                b.span.as_ref(),
                                format!(
                                    "Chart '{}' in doc '{}' references undefined badge '{}' in stack_by",
                                    b.id, doc.id, badge
                                ),
                            );
                        }
                    }
                }
            }
        });
    }

    // 5b. Validate UI diagrams
    for ui in &ir.uis {
        for ch in &ui.choices {
            match decision_opts.get(&ch.decision) {
                None => push_diag(
                    &mut diags,
                    "error",
                    ch.span.as_ref().or(ui.span.as_ref()),
                    format!(
                        "Choice block in ui '{}' references unknown decision '{}'",
                        ui.id, ch.decision
                    ),
                ),
                Some((kind, ordered_opts, opt_set)) => {
                    let mut seen: HashSet<String> = HashSet::new();
                    for opt in &ch.options {
                        if !seen.insert(opt.clone()) {
                            push_diag(
                                &mut diags,
                                "warning",
                                ch.span.as_ref().or(ui.span.as_ref()),
                                format!(
                                    "Duplicate option '{}' in choice '{}' of ui '{}'",
                                    opt, ch.decision, ui.id
                                ),
                            );
                        }
                        if kind == "enum" && !opt_set.is_empty() && !opt_set.contains(opt) {
                            push_diag(
                                &mut diags,
                                "error",
                                ch.span.as_ref().or(ui.span.as_ref()),
                                format!(
                                    "Choice '{}' in ui '{}' uses unknown option '{}'",
                                    ch.decision, ui.id, opt
                                ),
                            );
                        } else if kind == "bool" && opt != "true" && opt != "false" {
                            push_diag(
                                &mut diags,
                                "error",
                                ch.span.as_ref().or(ui.span.as_ref()),
                                format!(
                                    "Boolean choice '{}' in ui '{}' expects 'true' or 'false', found '{}'",
                                    ch.decision, ui.id, opt
                                ),
                            );
                        }
                    }
                    let expected: Vec<String> = if kind == "bool" {
                        vec!["true".into(), "false".into()]
                    } else {
                        ordered_opts.clone()
                    };
                    let missing: Vec<String> = expected
                        .into_iter()
                        .filter(|o| !seen.contains(o))
                        .collect();
                    if !missing.is_empty() {
                        push_diag(
                            &mut diags,
                            "warning",
                            ch.span.as_ref().or(ui.span.as_ref()),
                            format!(
                                "Choice '{}' in ui '{}' is missing option(s) [{}]; add explicit branch option(s) so all variants can be previewed",
                                ch.decision,
                                ui.id,
                                missing.join(", ")
                            ),
                        );
                    }
                }
            }
        }

        let screen_ids: HashSet<&str> = ui.screens.iter().map(|s| s.id.as_str()).collect();
        for screen in &ui.screens {
            let screen_sp = screen.span.as_ref().or(ui.span.as_ref());
            if !matches!(
                screen.device.as_str(),
                "desktop" | "tablet" | "mobile" | "modal" | "drawer"
            ) {
                push_diag(
                    &mut diags,
                    "warning",
                    screen_sp,
                    format!(
                        "UI '{}' screen '{}' uses unknown device '{}' (expected desktop|tablet|mobile|modal|drawer)",
                        ui.id, screen.id, screen.device
                    ),
                );
            }
            if let Some(w) = &screen.when {
                validate_when(w, screen_sp, &decision_opts, &mut diags);
            }
            for l in &screen.links {
                validate_ref(l, screen_sp, &symbols, &mut diags);
            }
            if let Some(note) = &screen.note {
                for m in parse_inline_media_refs(note) {
                    validate_media_ref(&m, screen_sp, ir, &mut diags);
                }
            }
            screen.visit_nodes(&mut |n| {
                let sp = n.span.as_ref().or(screen_sp);
                if let Some(w) = &n.when {
                    validate_when(w, sp, &decision_opts, &mut diags);
                }
                if let Some(go) = &n.go {
                    if go.diagram == ui.id {
                        if let Some(el) = &go.element
                            && !screen_ids.contains(el.as_str())
                        {
                            push_diag(
                                &mut diags,
                                "warning",
                                sp,
                                format!(
                                    "UI '{}' node '{}' go target '#{}' does not match any screen in ui '{}'",
                                    ui.id, n.id, el, ui.id
                                ),
                            );
                        }
                    } else {
                        validate_ref(go, sp, &symbols, &mut diags);
                    }
                }
                for l in &n.links {
                    validate_ref(l, sp, &symbols, &mut diags);
                }
                if let Some(m) = &n.media {
                    validate_media_ref(m, sp, ir, &mut diags);
                }
                if let Some(note) = &n.note {
                    for m in parse_inline_media_refs(note) {
                        validate_media_ref(&m, sp, ir, &mut diags);
                    }
                }
                if let Some(tbl) = &n.table {
                    let col_count = tbl.columns.len();
                    for (idx, row) in tbl.rows.iter().enumerate() {
                        if col_count > 0 && row.len() != col_count {
                            push_diag(
                                &mut diags,
                                "error",
                                sp,
                                format!(
                                    "UI '{}' table node '{}' row {} has {} cell(s), expected {} column(s)",
                                    ui.id,
                                    n.id,
                                    idx + 1,
                                    row.len(),
                                    col_count
                                ),
                            );
                        }
                        for cell in row {
                            for m in parse_inline_media_refs(cell) {
                                validate_media_ref(&m, sp, ir, &mut diags);
                            }
                        }
                    }
                }
            });
        }
    }

    // 6. Validate views
    let ui_ids: HashSet<&str> = ir.uis.iter().map(|u| u.id.as_str()).collect();
    for v in &ir.views {
        for d in &v.pin_decisions {
            if !decision_opts.contains_key(d) {
                push_diag(&mut diags, "warning", v.span.as_ref(), format!("View '{}' pins unknown decision '{}'", v.id, d));
            }
        }
        for p in &v.panels {
            if !symbols.contains_key(&p.target_id) {
                push_diag(&mut diags, "error", v.span.as_ref(), format!("View '{}' panel references unknown target '{}'", v.id, p.target_id));
            } else if p.kind == "ui" && !ui_ids.contains(p.target_id.as_str()) {
                push_diag(&mut diags, "error", v.span.as_ref(), format!("View '{}' panel 'ui({})' does not refer to a ui diagram", v.id, p.target_id));
            }
            for tab in &p.tabs {
                if !symbols.contains_key(&tab.target_id) {
                    push_diag(&mut diags, "error", v.span.as_ref(), format!("View '{}' tab references unknown target '{}'", v.id, tab.target_id));
                } else if tab.kind == "ui" && !ui_ids.contains(tab.target_id.as_str()) {
                    push_diag(&mut diags, "error", v.span.as_ref(), format!("View '{}' tab 'ui({})' does not refer to a ui diagram", v.id, tab.target_id));
                }
            }
        }
    }

    // 7. Validate & normalize repository config and resolve code anchors across all views/docs
    resolve_and_validate_code_anchors(ir, &mut diags);

    ir.diagnostics.extend(diags);
}

fn resolve_code_list(
    raw_list: &[String],
    span: Option<&SourceSpan>,
    meta: &WorkspaceMeta,
    diags: &mut Vec<Diagnostic>,
) -> Vec<CodeAnchorIr> {
    let mut out = Vec::with_capacity(raw_list.len());
    for raw in raw_list {
        let (anchor, item_diags) = resolve_code_anchor(raw, meta);
        for d in item_diags {
            push_diag(diags, d.severity, span, d.message);
        }
        out.push(anchor);
    }
    out
}

fn validate_inline_code_text(
    text: &str,
    span: Option<&SourceSpan>,
    meta: &WorkspaceMeta,
    diags: &mut Vec<Diagnostic>,
) {
    for raw in parse_inline_code_refs(text) {
        let (_, item_diags) = resolve_code_anchor(&raw, meta);
        for d in item_diags {
            push_diag(diags, d.severity, span, d.message);
        }
    }
}

fn validate_doc_blocks_inline_code(
    blocks: &[DocBlockIr],
    fallback_span: Option<&SourceSpan>,
    meta: &WorkspaceMeta,
    diags: &mut Vec<Diagnostic>,
) {
    for b in blocks {
        let sp = b.span.as_ref().or(fallback_span);
        if !b.content.is_empty() {
            validate_inline_code_text(&b.content, sp, meta, diags);
        }
        if !b.children.is_empty() {
            validate_doc_blocks_inline_code(&b.children, sp, meta, diags);
        }
    }
}

fn resolve_and_validate_code_anchors(ir: &mut WorkspaceIr, diags: &mut Vec<Diagnostic>) {
    // 1. Validate & normalize workspace git_host
    if let Some(raw_host) = ir.meta.git_host.clone() {
        match normalize_git_host(&raw_host) {
            Ok(clean) => ir.meta.git_host = Some(clean),
            Err(msg) => push_diag(diags, "error", None, msg),
        }
    }

    // 2. Validate & normalize workspace repos
    let git_host = ir.meta.git_host.clone();
    for (alias, repo) in ir.meta.repos.iter_mut() {
        if repo.url.trim().is_empty() {
            push_diag(
                diags,
                "error",
                repo.span.as_ref(),
                format!("Repository '{alias}' is missing a 'url'"),
            );
        } else {
            match normalize_repo_url(&repo.url, git_host.as_deref()) {
                Ok(clean) => repo.url = clean,
                Err(msg) => push_diag(
                    diags,
                    "error",
                    repo.span.as_ref(),
                    format!("Repository '{alias}': {msg}"),
                ),
            }
        }
        if repo.git_ref.trim().is_empty() {
            push_diag(
                diags,
                "error",
                repo.span.as_ref(),
                format!("Repository '{alias}' ref cannot be empty"),
            );
        }
    }

    // 3. Clone validated metadata for read-only anchor resolution across all diagrams
    let meta = ir.meta.clone();

    for d in &ir.decisions {
        if let Some(note) = &d.note {
            validate_inline_code_text(note, d.span.as_ref(), &meta, diags);
        }
        for opt in &d.options {
            if let Some(note) = &opt.note {
                validate_inline_code_text(note, d.span.as_ref(), &meta, diags);
            }
        }
    }

    for g in &mut ir.graphs {
        let g_span = g.span.clone();
        for n in &mut g.nodes {
            let sp = n.span.as_ref().or(g_span.as_ref());
            n.code_refs = resolve_code_list(&n.code, sp, &meta, diags);
            if let Some(sub) = &n.sub {
                validate_inline_code_text(sub, sp, &meta, diags);
            }
            if let Some(note) = &n.note {
                validate_inline_code_text(note, sp, &meta, diags);
            }
            if let Some(risk) = &n.risk {
                validate_inline_code_text(risk, sp, &meta, diags);
            }
            if let Some(impact) = &n.impact {
                validate_inline_code_text(impact, sp, &meta, diags);
            }
            for item in &n.meta {
                validate_inline_code_text(&item.value, sp, &meta, diags);
            }
        }
        for e in &g.edges {
            if let Some(note) = &e.note {
                validate_inline_code_text(note, e.span.as_ref().or(g_span.as_ref()), &meta, diags);
            }
        }
    }

    for s in &mut ir.sequences {
        let s_span = s.span.clone();
        for p in &mut s.participants {
            let sp = p.span.as_ref().or(s_span.as_ref());
            p.code_refs = resolve_code_list(&p.code, sp, &meta, diags);
        }
        for step in &mut s.steps {
            match step {
                SequenceStepIr::Message {
                    note,
                    code,
                    code_refs,
                    ..
                } => {
                    *code_refs = resolve_code_list(code, s_span.as_ref(), &meta, diags);
                    if let Some(n) = note {
                        validate_inline_code_text(n, s_span.as_ref(), &meta, diags);
                    }
                }
                SequenceStepIr::Note { text, .. } => {
                    validate_inline_code_text(text, s_span.as_ref(), &meta, diags);
                }
            }
        }
    }

    for er in &mut ir.ers {
        let er_span = er.span.clone();
        for ent in &mut er.entities {
            let sp = ent.span.as_ref().or(er_span.as_ref());
            ent.code_refs = resolve_code_list(&ent.code, sp, &meta, diags);
            if let Some(note) = &ent.note {
                validate_inline_code_text(note, sp, &meta, diags);
            }
            for f in &ent.fields {
                if let Some(note) = &f.note {
                    validate_inline_code_text(note, sp, &meta, diags);
                }
            }
        }
    }

    for tl in &mut ir.timelines {
        let tl_span = tl.span.clone();
        for lane in &mut tl.lanes {
            for bar in &mut lane.bars {
                let sp = bar.span.as_ref().or(tl_span.as_ref());
                bar.code_refs = resolve_code_list(&bar.code, sp, &meta, diags);
                if let Some(note) = &bar.note {
                    validate_inline_code_text(note, sp, &meta, diags);
                }
                if let Some(risk) = &bar.risk {
                    validate_inline_code_text(risk, sp, &meta, diags);
                }
            }
        }
        for ms in &tl.milestones {
            if let Some(note) = &ms.note {
                validate_inline_code_text(note, tl_span.as_ref(), &meta, diags);
            }
        }
    }

    for tb in &mut ir.tables {
        let tb_span = tb.span.clone();
        for row in &mut tb.rows {
            let sp = row.span.as_ref().or(tb_span.as_ref());
            row.code_refs = resolve_code_list(&row.code, sp, &meta, diags);
            for cell in &row.cells {
                validate_inline_code_text(cell, sp, &meta, diags);
            }
        }
    }

    for doc in &ir.docs {
        validate_doc_blocks_inline_code(&doc.blocks, doc.span.as_ref(), &meta, diags);
    }

    for bd in &mut ir.boards {
        let bd_span = bd.span.clone();
        for item in &mut bd.items {
            let sp = item.span.as_ref().or(bd_span.as_ref());
            item.code_refs = resolve_code_list(&item.code, sp, &meta, diags);
            if !item.description.is_empty() {
                validate_inline_code_text(&item.description, sp, &meta, diags);
            }
            if let Some(steps) = &item.repro_steps {
                validate_inline_code_text(steps, sp, &meta, diags);
            }
        }
    }

    for ui in &mut ir.uis {
        let ui_span = ui.span.clone();
        for screen in &mut ui.screens {
            let screen_span = screen.span.clone().or_else(|| ui_span.clone());
            screen.code_refs = resolve_code_list(&screen.code, screen_span.as_ref(), &meta, diags);
            if let Some(note) = &screen.note {
                validate_inline_code_text(note, screen_span.as_ref(), &meta, diags);
            }
            screen.visit_nodes_mut(&mut |n| {
                let sp = n.span.as_ref().or(screen_span.as_ref());
                n.code_refs = resolve_code_list(&n.code, sp, &meta, diags);
                if let Some(note) = &n.note {
                    validate_inline_code_text(note, sp, &meta, diags);
                }
                if let Some(sub) = &n.sub {
                    validate_inline_code_text(sub, sp, &meta, diags);
                }
                if let Some(tbl) = &n.table {
                    for row in &tbl.rows {
                        for cell in row {
                            validate_inline_code_text(cell, sp, &meta, diags);
                        }
                    }
                }
            });
        }
    }
}

fn is_merged_branch_condition(expr: &ConditionExpr) -> bool {
    match expr {
        ConditionExpr::In { values, .. } => values.len() > 1,
        ConditionExpr::Or { .. } => true,
        ConditionExpr::And { left, right } => {
            is_merged_branch_condition(left) || is_merged_branch_condition(right)
        }
        _ => false,
    }
}

fn validate_when(
    expr: &ConditionExpr,
    span: Option<&SourceSpan>,
    decision_opts: &BTreeMap<String, (String, Vec<String>, HashSet<String>)>,
    diags: &mut Vec<Diagnostic>,
) {
    let mut refs = Vec::new();
    expr.collect_refs(&mut refs);
    for (name, vals) in refs {
        match decision_opts.get(&name) {
            None => push_diag(diags, "error", span, format!("Condition references unknown decision '{}'", name)),
            Some((kind, _, opts)) if kind == "enum" && !opts.is_empty() => {
                for v in vals {
                    if !opts.contains(&v) {
                        push_diag(diags, "error", span, format!("Condition uses unknown option '{}' for decision '{}'", v, name));
                    }
                }
            }
            _ => {}
        }
    }
}

fn validate_ref(
    rf: &RefTarget,
    span: Option<&SourceSpan>,
    symbols: &BTreeMap<String, HashSet<String>>,
    diags: &mut Vec<Diagnostic>,
) {
    match symbols.get(&rf.diagram) {
        None => push_diag(diags, "warning", span, format!("Reference '@{}' points to unknown diagram/table", rf.diagram)),
        Some(elems) => {
            if let Some(el) = &rf.element
                && !elems.contains(el)
            {
                push_diag(diags, "warning", span, format!("Reference '@{}#{}' points to unknown element '{}'", rf.diagram, el, el));
            }
        }
    }
}

fn validate_media_ref(
    m: &MediaRefIr,
    span: Option<&SourceSpan>,
    ir: &WorkspaceIr,
    diags: &mut Vec<Diagnostic>,
) {
    let Some(mount_rel) = ir.meta.assets.get(&m.mount) else {
        push_diag(
            diags,
            "error",
            span,
            format!(
                "Media reference '@{}({}, \"{}\")' uses undeclared asset mount '{}' (declare 'asset {}: \"...\"' inside workspace {{ ... }})",
                if m.kind == "audio" { "audio" } else { "img" },
                m.mount,
                m.path,
                m.mount,
                m.mount
            ),
        );
        return;
    };

    if m.path.starts_with('/') || m.path.contains('\\') || m.path.split('/').any(|s| s == "..") {
        push_diag(
            diags,
            "error",
            span,
            format!(
                "Media reference path '{}' under mount '{}' must be a clean relative path without '..' or leading '/'",
                m.path, m.mount
            ),
        );
        return;
    }

    match media_mime_for_path(&m.path) {
        None => {
            push_diag(
                diags,
                "error",
                span,
                format!(
                    "Media reference '{}' uses unsupported file extension (allowed: png, jpg, jpeg, webp, gif, svg, wav, mp3, ogg, m4a)",
                    m.path
                ),
            );
            return;
        }
        Some(mime) if !media_kind_matches_mime(&m.kind, mime) => {
            push_diag(
                diags,
                "error",
                span,
                format!(
                    "Media reference '{}' has MIME '{}' which does not match @{}()",
                    m.path,
                    mime,
                    if m.kind == "audio" { "audio" } else { "img" }
                ),
            );
            return;
        }
        _ => {}
    }

    if let Some([_, _, w, h]) = m.crop
        && (w == 0 || h == 0)
    {
        push_diag(
            diags,
            "error",
            span,
            format!("Media '{}' crop width/height must be positive", m.path),
        );
    }
    if let Some([_, cols, size]) = m.tile
        && (cols == 0 || size == 0)
    {
        push_diag(
            diags,
            "error",
            span,
            format!("Media '{}' tile cols/size must be positive", m.path),
        );
    }
    if let Some([_, _, w, h]) = m.grid
        && (w == 0 || h == 0)
    {
        push_diag(
            diags,
            "error",
            span,
            format!("Media '{}' grid cell width/height must be positive", m.path),
        );
    }

    #[cfg(feature = "fs")]
    if !ir.workspace_dir.is_empty() {
        let ws_dir = Path::new(&ir.workspace_dir);
        if ws_dir.is_dir() {
            let mount_root = ws_dir.join(mount_rel);
            match std::fs::canonicalize(&mount_root) {
                Err(_) => {
                    push_diag(
                        diags,
                        "warning",
                        span,
                        format!(
                            "Asset mount '{}' directory '{}' does not exist on disk",
                            m.mount, mount_rel
                        ),
                    );
                }
                Ok(canon_mount) => {
                    let candidate = canon_mount.join(&m.path);
                    match std::fs::canonicalize(&candidate) {
                        Err(_) => {
                            push_diag(
                                diags,
                                "warning",
                                span,
                                format!(
                                    "Media file '{}' was not found under asset mount '{}' ({})",
                                    m.path, m.mount, mount_rel
                                ),
                            );
                        }
                        Ok(canon_target) => {
                            if !canon_target.starts_with(&canon_mount) || !canon_target.is_file() {
                                push_diag(
                                    diags,
                                    "error",
                                    span,
                                    format!(
                                        "Media path '{}' escapes asset mount '{}' or is not a regular file",
                                        m.path, m.mount
                                    ),
                                );
                            }
                        }
                    }
                }
            }
        }
    }
    #[cfg(not(feature = "fs"))]
    let _ = mount_rel;
}

type DrilldownEdge<'a> = (&'a str, &'a str, Option<&'a SourceSpan>);
type DrilldownAdj<'a> = BTreeMap<&'a str, Vec<DrilldownEdge<'a>>>;

/// 检测跨图 `drilldown` 循环引用（如 `A -> B -> A`），仅发 warning 提示作者避免无限嵌套。
fn validate_drilldown_cycles(ir: &WorkspaceIr, diags: &mut Vec<Diagnostic>) {
    let mut adj: DrilldownAdj<'_> = BTreeMap::new();
    for g in &ir.graphs {
        let entry = adj.entry(g.id.as_str()).or_default();
        for n in &g.nodes {
            if let Some(dd) = &n.drilldown
                && dd.diagram != g.id
            {
                entry.push((dd.diagram.as_str(), n.id.as_str(), n.span.as_ref()));
            }
        }
    }

    let mut state: BTreeMap<&str, u8> = BTreeMap::new(); // 0=unvisited, 1=visiting, 2=done
    let mut reported: HashSet<(String, String)> = HashSet::new();

    #[allow(clippy::too_many_arguments)]
    fn dfs<'a>(
        u: &'a str,
        adj: &DrilldownAdj<'a>,
        state: &mut BTreeMap<&'a str, u8>,
        stack: &mut Vec<&'a str>,
        reported: &mut HashSet<(String, String)>,
        diags: &mut Vec<Diagnostic>,
    ) {
        state.insert(u, 1);
        stack.push(u);
        if let Some(edges) = adj.get(u) {
            for &(v, node_id, span) in edges {
                match state.get(v).copied().unwrap_or(0) {
                    1 => {
                        let key = (u.to_string(), v.to_string());
                        if reported.insert(key) {
                            let pos = stack.iter().position(|&x| x == v).unwrap_or(0);
                            let mut chain: Vec<&str> = stack[pos..].to_vec();
                            chain.push(v);
                            push_diag(
                                diags,
                                "warning",
                                span,
                                format!(
                                    "Cyclic drilldown detected at node '{}' in graph '{}': {}",
                                    node_id,
                                    u,
                                    chain.join(" -> ")
                                ),
                            );
                        }
                    }
                    0 if adj.contains_key(v) => {
                        dfs(v, adj, state, stack, reported, diags);
                    }
                    _ => {}
                }
            }
        }
        stack.pop();
        state.insert(u, 2);
    }

    let keys: Vec<&str> = adj.keys().copied().collect();
    let mut stack = Vec::new();
    for k in keys {
        if state.get(k).copied().unwrap_or(0) == 0 {
            dfs(k, &adj, &mut state, &mut stack, &mut reported, diags);
        }
    }
}

fn push_diag(
    diags: &mut Vec<Diagnostic>,
    severity: &str,
    span: Option<&SourceSpan>,
    message: String,
) {
    let (file, line, col) = span
        .map(|s| (s.file.clone(), s.line, s.col))
        .unwrap_or_else(|| ("<workspace>".into(), 1, 1));
    diags.push(Diagnostic {
        severity: severity.into(),
        file,
        line,
        col,
        message,
    });
}
