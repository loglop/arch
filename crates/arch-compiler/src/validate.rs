use arch_ir::{ConditionExpr, Diagnostic, RefTarget, SourceSpan, WorkspaceIr};
use std::collections::{BTreeMap, HashSet};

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
        }
    }
    let graph_ids: HashSet<&str> = ir.graphs.iter().map(|g| g.id.as_str()).collect();
    let preset_names: HashSet<&str> = ir.presets.iter().map(|p| p.name.as_str()).collect();
    for doc in &ir.docs {
        doc.visit_blocks(&mut |b| {
            if let Some(w) = &b.when {
                validate_when(w, b.span.as_ref(), &decision_opts, &mut diags);
            }
            if b.kind == "chart"
                && let Some(spec) = &b.chart
            {
                if spec.chart_kind != "preset_compare" && spec.chart_kind != "decision_breakdown" {
                    push_diag(
                        &mut diags,
                        "error",
                        b.span.as_ref(),
                        format!(
                            "Chart '{}' in doc '{}' uses unknown kind '{}' (expected 'preset_compare' or 'decision_breakdown')",
                            b.id, doc.id, spec.chart_kind
                        ),
                    );
                }
                if spec.source_graph.is_empty() || !graph_ids.contains(spec.source_graph.as_str()) {
                    push_diag(
                        &mut diags,
                        "error",
                        b.span.as_ref(),
                        format!(
                            "Chart '{}' in doc '{}' references unknown source graph '{}'",
                            b.id, doc.id, spec.source_graph
                        ),
                    );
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
        });
    }

    // 6. Validate views
    for v in &ir.views {
        for d in &v.pin_decisions {
            if !decision_opts.contains_key(d) {
                push_diag(&mut diags, "warning", v.span.as_ref(), format!("View '{}' pins unknown decision '{}'", v.id, d));
            }
        }
        for p in &v.panels {
            if !symbols.contains_key(&p.target_id) {
                push_diag(&mut diags, "error", v.span.as_ref(), format!("View '{}' panel references unknown target '{}'", v.id, p.target_id));
            }
            for tab in &p.tabs {
                if !symbols.contains_key(&tab.target_id) {
                    push_diag(&mut diags, "error", v.span.as_ref(), format!("View '{}' tab references unknown target '{}'", v.id, tab.target_id));
                }
            }
        }
    }

    ir.diagnostics.extend(diags);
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
