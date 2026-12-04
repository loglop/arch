use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum DecisionValue {
    Bool(bool),
    String(String),
    List(Vec<String>),
}

impl DecisionValue {
    pub fn as_str(&self) -> Option<&str> {
        match self {
            DecisionValue::String(s) => Some(s.as_str()),
            DecisionValue::Bool(true) => Some("true"),
            DecisionValue::Bool(false) => Some("false"),
            DecisionValue::List(_) => None,
        }
    }

    pub fn as_bool(&self) -> bool {
        match self {
            DecisionValue::Bool(b) => *b,
            DecisionValue::String(s) => !s.is_empty() && s != "false" && s != "none",
            DecisionValue::List(v) => !v.is_empty(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum ConditionExpr {
    /// Bare boolean decision identifier, e.g. `enable_audit_stream`
    Var { name: String },
    Eq { name: String, value: DecisionValue },
    Neq { name: String, value: DecisionValue },
    In { name: String, values: Vec<String> },
    NotIn { name: String, values: Vec<String> },
    Contains { name: String, value: String },
    Not { expr: Box<ConditionExpr> },
    And { left: Box<ConditionExpr>, right: Box<ConditionExpr> },
    Or { left: Box<ConditionExpr>, right: Box<ConditionExpr> },
}

impl ConditionExpr {
    pub fn evaluate(&self, state: &BTreeMap<String, DecisionValue>) -> bool {
        match self {
            ConditionExpr::Var { name } => state.get(name).is_some_and(DecisionValue::as_bool),
            ConditionExpr::Eq { name, value } => match state.get(name) {
                Some(v) => values_equal(v, value),
                None => false,
            },
            ConditionExpr::Neq { name, value } => match state.get(name) {
                Some(v) => !values_equal(v, value),
                None => true,
            },
            ConditionExpr::In { name, values } => match state.get(name) {
                Some(v) => v
                    .as_str()
                    .is_some_and(|s| values.iter().any(|cand| cand == s)),
                None => false,
            },
            ConditionExpr::NotIn { name, values } => match state.get(name) {
                Some(v) => v
                    .as_str()
                    .is_none_or(|s| !values.iter().any(|cand| cand == s)),
                None => true,
            },
            ConditionExpr::Contains { name, value } => match state.get(name) {
                Some(DecisionValue::List(list)) => list.iter().any(|item| item == value),
                Some(DecisionValue::String(s)) => s == value,
                _ => false,
            },
            ConditionExpr::Not { expr } => !expr.evaluate(state),
            ConditionExpr::And { left, right } => left.evaluate(state) && right.evaluate(state),
            ConditionExpr::Or { left, right } => left.evaluate(state) || right.evaluate(state),
        }
    }

    pub fn collect_refs(&self, out: &mut Vec<(String, Vec<String>)>) {
        match self {
            ConditionExpr::Var { name } => out.push((name.clone(), vec![])),
            ConditionExpr::Eq { name, value } | ConditionExpr::Neq { name, value } => {
                let vals = value.as_str().map(|s| vec![s.to_string()]).unwrap_or_default();
                out.push((name.clone(), vals));
            }
            ConditionExpr::In { name, values } | ConditionExpr::NotIn { name, values } => {
                out.push((name.clone(), values.clone()));
            }
            ConditionExpr::Contains { name, value } => {
                out.push((name.clone(), vec![value.clone()]));
            }
            ConditionExpr::Not { expr } => expr.collect_refs(out),
            ConditionExpr::And { left, right } | ConditionExpr::Or { left, right } => {
                left.collect_refs(out);
                right.collect_refs(out);
            }
        }
    }
}

fn values_equal(a: &DecisionValue, b: &DecisionValue) -> bool {
    if a == b {
        return true;
    }
    match (a.as_str(), b.as_str()) {
        (Some(sa), Some(sb)) => sa == sb,
        _ => false,
    }
}
