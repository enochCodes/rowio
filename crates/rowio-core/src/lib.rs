//! Rowio engine (milestone 0): turns row policies into parameterised SQL.
//!
//! A policy is a [`Filter`]: allow every row, allow none, or a set of
//! field equalities. [`compile_find`] combines the read policy with the
//! caller's own filter and returns SQL plus bound parameters. Field names
//! are checked against the model; values never enter the SQL text.

use std::fmt;

/// A value a filter can compare against. Mirrors the TypeScript `Where` values.
#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Null,
    Bool(bool),
    Number(f64),
    Text(String),
    Int(i64),
}

/// A row filter. Mirrors the TypeScript `boolean | Where` returned by a policy.
#[derive(Debug, Clone, PartialEq)]
pub enum Filter {
    /// The policy allows every row (`true`).
    All,
    /// The policy allows no row (`false`).
    None,
    /// Every `(field, value)` must match. An empty list matches every row.
    Match(Vec<(String, Value)>),
}

#[derive(Debug, Clone, PartialEq)]
pub enum Error {
    /// A name is not a plain identifier (letters, digits, underscores; no leading digit).
    InvalidName(String),
    /// A filter names a field the model does not have.
    UnknownField { model: String, field: String },
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::InvalidName(name) => write!(f, "invalid identifier \"{name}\""),
            Error::UnknownField { model, field } => {
                write!(f, "unknown field \"{field}\" on \"{model}\"")
            }
        }
    }
}

impl std::error::Error for Error {}

/// A table and its user-defined fields. `id` is always present.
#[derive(Debug, Clone, PartialEq)]
pub struct Model {
    name: String,
    fields: Vec<String>,
}

impl Model {
    pub fn new(name: &str, fields: &[&str]) -> Result<Self, Error> {
        check_identifier(name)?;
        for field in fields {
            check_identifier(field)?;
        }
        Ok(Model {
            name: name.to_string(),
            fields: fields.iter().map(|f| f.to_string()).collect(),
        })
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    /// Every readable column, `id` first.
    pub fn columns(&self) -> Vec<&str> {
        std::iter::once("id")
            .chain(self.fields.iter().map(String::as_str))
            .collect()
    }

    fn has_column(&self, field: &str) -> bool {
        field == "id" || self.fields.iter().any(|f| f == field)
    }
}

/// SQL text with its bound parameters, in `$1..$n` order.
#[derive(Debug, Clone, PartialEq)]
pub struct Compiled {
    pub sql: String,
    pub params: Vec<Value>,
}

fn check_identifier(name: &str) -> Result<(), Error> {
    let mut chars = name.chars();
    let first_ok = matches!(chars.next(), Some(c) if c.is_ascii_alphabetic() || c == '_');
    let rest_ok = chars.all(|c| c.is_ascii_alphanumeric() || c == '_');
    if first_ok && rest_ok {
        Ok(())
    } else {
        Err(Error::InvalidName(name.to_string()))
    }
}

/// Safe to quote directly because every name has passed `check_identifier`.
fn quote(identifier: &str) -> String {
    format!("\"{identifier}\"")
}

/// Compile one filter into a SQL condition, pushing its values onto `params`.
pub fn condition(model: &Model, filter: &Filter, params: &mut Vec<Value>) -> Result<String, Error> {
    match filter {
        Filter::All => Ok("TRUE".to_string()),
        Filter::None => Ok("FALSE".to_string()),
        Filter::Match(pairs) if pairs.is_empty() => Ok("TRUE".to_string()),
        Filter::Match(pairs) => {
            let mut parts = Vec::with_capacity(pairs.len());
            for (field, value) in pairs {
                if !model.has_column(field) {
                    return Err(Error::UnknownField {
                        model: model.name.clone(),
                        field: field.clone(),
                    });
                }
                match value {
                    Value::Null => parts.push(format!("{} IS NULL", quote(field))),
                    value => {
                        params.push(value.clone());
                        parts.push(format!("{} = ${}", quote(field), params.len()));
                    }
                }
            }
            Ok(format!("({})", parts.join(" AND ")))
        }
    }
}

/// Compile a read: the policy's filter AND the caller's filter, newest-first
/// by `id`, with a row limit. Same shape as `find()` in the TypeScript layer.
pub fn compile_find(
    model: &Model,
    read: &Filter,
    extra: &Filter,
    limit: i64,
) -> Result<Compiled, Error> {
    let mut params = Vec::new();
    let policy = condition(model, read, &mut params)?;
    let caller = condition(model, extra, &mut params)?;
    params.push(Value::Int(limit));
    let select = model
        .columns()
        .into_iter()
        .map(quote)
        .collect::<Vec<_>>()
        .join(", ");
    let sql = format!(
        "SELECT {select} FROM {table} WHERE {policy} AND {caller} ORDER BY \"id\" LIMIT ${n}",
        table = quote(&model.name),
        n = params.len(),
    );
    Ok(Compiled { sql, params })
}
