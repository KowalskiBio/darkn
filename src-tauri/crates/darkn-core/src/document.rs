//! darkn project document model.
//!
//! A project is a JSON-serializable collection of sheets (data tables,
//! analysis results, and graphs). All statistical computation happens in R;
//! this module only describes the persisted document format.

use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use uuid::Uuid;

/// Current on-disk format version.
pub const FORMAT_VERSION: u32 = 1;

fn default_version() -> u32 {
    FORMAT_VERSION
}

/// A reusable custom nonlinear-fit equation. The formula is expressed in
/// terms of `x`; every other identifier is a fitted parameter.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EquationDef {
    pub id: String,
    pub name: String,
    pub equation: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    #[serde(default = "default_version")]
    pub version: u32,
    pub id: String,
    pub name: String,
    pub created_at: String,
    #[serde(default)]
    pub sheets: Vec<Sheet>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub equations: Vec<EquationDef>,
}

impl Project {
    /// Create a new project with a single empty column table.
    pub fn new(name: impl Into<String>) -> Self {
        Self {
            version: FORMAT_VERSION,
            id: Uuid::new_v4().to_string(),
            name: name.into(),
            created_at: Utc::now().to_rfc3339(),
            sheets: vec![Sheet::Data(SheetData::empty_column_table("Table 1"))],
            equations: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum Sheet {
    Data(SheetData),
    Results(SheetResults),
    Graph(SheetGraph),
    Layout(SheetLayout),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TableKind {
    Xy,
    Column,
    MultiVariable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ColumnKind {
    X,
    Y,
    Label,
}

/// A table cell: a number, a string, or empty (JSON null).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Cell {
    Number(f64),
    Text(String),
    Empty,
}

pub type Row = Vec<Cell>;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SheetData {
    pub id: String,
    pub title: String,
    pub kind: TableKind,
    #[serde(default)]
    pub columns: Vec<Column>,
    #[serde(default)]
    pub rows: Vec<Row>,
}

impl SheetData {
    pub fn empty_column_table(title: impl Into<String>) -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            title: title.into(),
            kind: TableKind::Column,
            columns: Vec::new(),
            rows: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DerivedTransform {
    Log10,
    Ln,
    Zscore,
    PercentOfMax,
}

/// Live link from a derived column to the column it is computed from.
/// The values remain materialized in `Column::values` for compatibility;
/// the frontend recomputes them when the source changes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DerivedFrom {
    pub column_id: String,
    pub transform: DerivedTransform,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Column {
    pub id: String,
    pub title: String,
    pub kind: ColumnKind,
    #[serde(default)]
    pub values: Vec<Cell>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub derived_from: Option<DerivedFrom>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnalysisSpec {
    pub method: String,
    pub table_id: String,
    #[serde(default)]
    pub params: Value,
    /// Optional column/options binding used by the frontend to refresh this
    /// analysis after its source table changes. Kept as opaque JSON so older
    /// documents remain readable and newer analysis metadata does not require
    /// a backend release.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SheetResults {
    pub id: String,
    pub title: String,
    pub analysis: AnalysisSpec,
    pub output: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SheetGraph {
    pub id: String,
    pub title: String,
    pub table_id: String,
    pub spec: Value,
}

/// One position in a multi-panel figure layout. Null leaves the cell empty.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LayoutCell {
    #[serde(default)]
    pub graph_id: Option<String>,
}

/// A rows × cols grid of Graph sheet references, stored row-major.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SheetLayout {
    pub id: String,
    pub title: String,
    pub rows: usize,
    pub cols: usize,
    #[serde(default)]
    pub cells: Vec<LayoutCell>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn cell_json_shapes() {
        assert_eq!(serde_json::to_value(Cell::Number(1.5)).unwrap(), json!(1.5));
        assert_eq!(
            serde_json::to_value(Cell::Text("a".into())).unwrap(),
            json!("a")
        );
        assert_eq!(serde_json::to_value(Cell::Empty).unwrap(), Value::Null);

        let empty: Cell = serde_json::from_value(Value::Null).unwrap();
        assert_eq!(empty, Cell::Empty);
    }

    #[test]
    fn project_roundtrip() {
        let project = Project::new("Test");
        let encoded = serde_json::to_string(&project).unwrap();
        let decoded: Project = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded.version, FORMAT_VERSION);
        assert_eq!(decoded.name, "Test");
        assert_eq!(decoded.sheets.len(), 1);
        assert!(matches!(decoded.sheets[0], Sheet::Data(_)));
    }

    #[test]
    fn project_equations_default_and_roundtrip() {
        // Documents written before custom equations existed stay readable.
        let legacy: Project = serde_json::from_value(json!({
            "version": 1,
            "id": "project-1",
            "name": "Legacy",
            "created_at": "2024-01-01T00:00:00Z",
            "sheets": [],
        }))
        .unwrap();
        assert!(legacy.equations.is_empty());
        assert!(serde_json::to_value(&legacy).unwrap().get("equations").is_none());

        let mut project = Project::new("Equations");
        project.equations.push(EquationDef {
            id: "eq-1".into(),
            name: "Michaelis–Menten".into(),
            equation: "Vmax * x / (Km + x)".into(),
            created_at: "2024-02-03T04:05:06Z".into(),
        });
        let encoded = serde_json::to_value(&project).unwrap();
        assert_eq!(
            encoded["equations"],
            json!([{
                "id": "eq-1",
                "name": "Michaelis–Menten",
                "equation": "Vmax * x / (Km + x)",
                "createdAt": "2024-02-03T04:05:06Z",
            }])
        );
        let decoded: Project = serde_json::from_value(encoded).unwrap();
        assert_eq!(decoded.equations, project.equations);
    }

    #[test]
    fn layout_sheet_roundtrip() {
        let value = json!({
            "type": "Layout",
            "id": "layout-1",
            "title": "Figure 1",
            "rows": 1,
            "cols": 2,
            "cells": [{"graph_id": "graph-1"}, {"graph_id": null}],
        });
        let sheet: Sheet = serde_json::from_value(value.clone()).unwrap();
        assert!(matches!(sheet, Sheet::Layout(_)));
        assert_eq!(serde_json::to_value(sheet).unwrap(), value);
    }

    #[test]
    fn column_derived_from_defaults_and_roundtrips() {
        let plain: Column = serde_json::from_value(json!({
            "id": "col-1",
            "title": "Control",
            "kind": "y",
            "values": [1.0, 2.0],
        }))
        .unwrap();
        assert!(plain.derived_from.is_none());

        let linked: Column = serde_json::from_value(json!({
            "id": "col-2",
            "title": "Control (log10)",
            "kind": "y",
            "values": [0.0, 0.301],
            "derived_from": {
                "column_id": "col-1",
                "transform": "log10",
            },
        }))
        .unwrap();
        let derived = linked.derived_from.as_ref().unwrap();
        assert_eq!(derived.column_id, "col-1");
        assert_eq!(derived.transform, DerivedTransform::Log10);
        assert_eq!(
            serde_json::to_value(&linked).unwrap()["derived_from"],
            json!({"column_id": "col-1", "transform": "log10"})
        );
    }
}
