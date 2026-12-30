use rowio_core::{compile_find, condition, Error, Filter, Model, Value};

fn orders() -> Model {
    Model::new("order", &["customerId", "status", "totalCents"]).unwrap()
}

fn text(s: &str) -> Value {
    Value::Text(s.to_string())
}

#[test]
fn all_and_none_compile_to_constants() {
    let m = orders();
    let mut params = Vec::new();
    assert_eq!(condition(&m, &Filter::All, &mut params).unwrap(), "TRUE");
    assert_eq!(condition(&m, &Filter::None, &mut params).unwrap(), "FALSE");
    assert!(params.is_empty());
}

#[test]
fn empty_match_is_unrestricted() {
    let m = orders();
    let mut params = Vec::new();
    assert_eq!(
        condition(&m, &Filter::Match(vec![]), &mut params).unwrap(),
        "TRUE"
    );
    assert!(params.is_empty());
}

#[test]
fn values_are_bound_not_inlined() {
    let m = orders();
    let mut params = Vec::new();
    let filter = Filter::Match(vec![
        ("customerId".into(), text("sara'; DROP TABLE \"order\"; --")),
        ("totalCents".into(), Value::Number(1250.0)),
    ]);
    let sql = condition(&m, &filter, &mut params).unwrap();
    assert_eq!(sql, "(\"customerId\" = $1 AND \"totalCents\" = $2)");
    assert!(!sql.contains("DROP"));
    assert_eq!(
        params,
        vec![
            text("sara'; DROP TABLE \"order\"; --"),
            Value::Number(1250.0)
        ]
    );
}

#[test]
fn null_becomes_is_null_without_a_parameter() {
    let m = orders();
    let mut params = Vec::new();
    let filter = Filter::Match(vec![("status".into(), Value::Null)]);
    assert_eq!(
        condition(&m, &filter, &mut params).unwrap(),
        "(\"status\" IS NULL)"
    );
    assert!(params.is_empty());
}

#[test]
fn id_is_always_a_known_field() {
    let m = orders();
    let mut params = Vec::new();
    let filter = Filter::Match(vec![("id".into(), text("o1"))]);
    assert_eq!(
        condition(&m, &filter, &mut params).unwrap(),
        "(\"id\" = $1)"
    );
}

#[test]
fn unknown_field_is_rejected() {
    let m = orders();
    let mut params = Vec::new();
    let filter = Filter::Match(vec![("secret".into(), text("x"))]);
    assert_eq!(
        condition(&m, &filter, &mut params),
        Err(Error::UnknownField {
            model: "order".into(),
            field: "secret".into()
        })
    );
}

#[test]
fn identifiers_that_could_inject_are_rejected_at_model_build() {
    for bad in ["", "1abc", "a b", "a\"b", "x; DROP TABLE y", "naïve"] {
        assert_eq!(
            Model::new(bad, &[]),
            Err(Error::InvalidName(bad.to_string())),
            "{bad}"
        );
        assert!(Model::new("order", &[bad]).is_err(), "{bad}");
    }
}

#[test]
fn find_combines_policy_and_caller_filter_in_order() {
    let m = orders();
    // Policy: a customer sees only their own orders. Caller: only paid ones.
    let read = Filter::Match(vec![("customerId".into(), text("sara"))]);
    let extra = Filter::Match(vec![("status".into(), text("paid"))]);
    let compiled = compile_find(&m, &read, &extra, 50).unwrap();
    assert_eq!(
        compiled.sql,
        "SELECT \"id\", \"customerId\", \"status\", \"totalCents\" FROM \"order\" \
         WHERE (\"customerId\" = $1) AND (\"status\" = $2) ORDER BY \"id\" LIMIT $3"
    );
    assert_eq!(
        compiled.params,
        vec![text("sara"), text("paid"), Value::Int(50)]
    );
}

#[test]
fn denied_policy_still_produces_valid_sql_that_matches_nothing() {
    let m = orders();
    let compiled = compile_find(&m, &Filter::None, &Filter::Match(vec![]), 10).unwrap();
    assert!(compiled.sql.contains("WHERE FALSE AND TRUE"));
    assert_eq!(compiled.params, vec![Value::Int(10)]);
}

#[test]
fn find_rejects_unknown_caller_fields_before_building_sql() {
    let m = orders();
    let extra = Filter::Match(vec![("nope".into(), text("x"))]);
    assert!(compile_find(&m, &Filter::All, &extra, 10).is_err());
}
