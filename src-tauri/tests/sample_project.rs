//! Integration tests for the bundled `samples/sample-project.json` fixture.
//!
//! NOTE: `src-tauri/src/lib.rs` declares `mod document;` (private) and has no
//! `pub use` re-export, so `darkn_lib::document::Project` is not reachable
//! from an integration test. Per the task constraints we do not modify
//! `lib.rs`; instead the real model source is compiled into this test crate
//! via `#[path]` so the fixture is still validated against the actual
//! `Project`/`Sheet`/`Cell` types. If `pub mod document;` is added later,
//! replace the `#[path]` module with `use darkn_lib::document::{...};`.

use std::path::PathBuf;

use serde_json::{json, Value};

#[path = "../src/document.rs"]
mod document;

use document::{Cell, ColumnKind, Project, Sheet, TableKind};

fn sample_project_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../samples/sample-project.json")
}

fn read_sample_json() -> String {
    let path = sample_project_path();
    std::fs::read_to_string(&path)
        .unwrap_or_else(|err| panic!("failed to read {}: {err}", path.display()))
}

fn load_sample_project() -> Project {
    let path = sample_project_path();
    serde_json::from_str(&read_sample_json())
        .unwrap_or_else(|err| panic!("failed to parse {}: {err}", path.display()))
}

fn data_sheet(sheet: &Sheet) -> &document::SheetData {
    match sheet {
        Sheet::Data(data) => data,
        other => panic!("expected a Data sheet, got {other:?}"),
    }
}

#[test]
fn sample_project_structure() {
    let project = load_sample_project();

    assert_eq!(project.version, 1);
    assert_eq!(project.name, "Morning demo");
    assert_eq!(project.sheets.len(), 3, "expected exactly three sheets");
    assert!(
        project
            .sheets
            .iter()
            .all(|sheet| matches!(sheet, Sheet::Data(_))),
        "sample project must contain only Data sheets"
    );

    // 1. Treatment vs control — column table, two groups of 10.
    let treat = data_sheet(&project.sheets[0]);
    assert_eq!(treat.id, "sh-treat");
    assert_eq!(treat.title, "Treatment vs control");
    assert_eq!(treat.kind, TableKind::Column);
    assert_eq!(treat.columns.len(), 2);
    assert_eq!(treat.columns[0].title, "Treatment");
    assert_eq!(treat.columns[0].kind, ColumnKind::Y);
    assert_eq!(treat.columns[0].values.len(), 10);
    assert_eq!(treat.columns[0].values[0], Cell::Number(12.3));
    assert_eq!(treat.columns[1].title, "Control");
    assert_eq!(treat.columns[1].kind, ColumnKind::Y);
    assert_eq!(treat.columns[1].values.len(), 10);
    assert_eq!(treat.columns[1].values[0], Cell::Number(10.1));
    assert_eq!(treat.columns[1].values[9], Cell::Number(12.1));

    // 2. Dose response — xy table, X = Dose, Y = Response.
    let dose = data_sheet(&project.sheets[1]);
    assert_eq!(dose.id, "sh-dose");
    assert_eq!(dose.title, "Dose response");
    assert_eq!(dose.kind, TableKind::Xy);
    assert_eq!(dose.columns.len(), 2);
    assert_eq!(dose.columns[0].title, "Dose");
    assert_eq!(dose.columns[0].kind, ColumnKind::X);
    assert_eq!(dose.columns[0].values.len(), 10);
    assert_eq!(dose.columns[0].values[0], Cell::Number(0.0));
    assert_eq!(dose.columns[1].title, "Response");
    assert_eq!(dose.columns[1].kind, ColumnKind::Y);
    assert_eq!(dose.columns[1].values.len(), 10);
    assert_eq!(dose.columns[1].values[9], Cell::Number(23.5));

    // 3. Survival — multiVariable table, 15 rows per column.
    let survival = data_sheet(&project.sheets[2]);
    assert_eq!(survival.id, "sh-survival");
    assert_eq!(survival.title, "Survival");
    assert_eq!(survival.kind, TableKind::MultiVariable);
    assert_eq!(survival.columns.len(), 3);
    assert_eq!(survival.columns[0].title, "Months");
    assert_eq!(survival.columns[0].kind, ColumnKind::X);
    assert_eq!(survival.columns[1].title, "Status");
    assert_eq!(survival.columns[1].kind, ColumnKind::Y);
    assert_eq!(survival.columns[2].title, "Group");
    assert_eq!(survival.columns[2].kind, ColumnKind::Label);
    for column in &survival.columns {
        assert_eq!(
            column.values.len(),
            15,
            "column {} should have 15 rows",
            column.title
        );
    }
    assert_eq!(survival.columns[0].values[0], Cell::Number(6.0));
    assert_eq!(survival.columns[1].values[2], Cell::Number(0.0));
    assert_eq!(
        survival.columns[2].values[0],
        Cell::Text("DrugA".to_string())
    );
    assert_eq!(
        survival.columns[2].values[14],
        Cell::Text("Vehicle".to_string())
    );
}

#[test]
fn sample_project_uses_internal_type_tags() {
    // Confirm the on-disk shape: internally tagged Sheet enum with
    // `"type": "Data"`, and no Results/Graph sheets.
    let value: Value = serde_json::from_str(&read_sample_json()).unwrap();
    assert_eq!(value["version"], json!(1));
    assert_eq!(value["name"], json!("Morning demo"));

    let sheets = value["sheets"].as_array().expect("sheets must be an array");
    assert_eq!(sheets.len(), 3);
    for sheet in sheets {
        assert_eq!(sheet["type"], json!("Data"));
        assert!(sheet.get("id").is_some());
        assert!(sheet.get("title").is_some());
        assert!(sheet.get("kind").is_some());
        assert!(sheet.get("columns").is_some());
    }
}

#[test]
fn sample_project_roundtrip() {
    let project = load_sample_project();

    let encoded = serde_json::to_string(&project).expect("serialize project");
    let decoded: Project = serde_json::from_str(&encoded).expect("deserialize project");

    // Compare via serde_json::Value to avoid float-format noise.
    let before = serde_json::to_value(&project).expect("project -> Value");
    let after = serde_json::to_value(&decoded).expect("decoded -> Value");
    assert_eq!(before, after);
}