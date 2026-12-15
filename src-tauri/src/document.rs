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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    #[serde(default = "default_version")]
    pub version: u32,
    pub id: String,
    pub name: String,
    pub created_at: String,
    #[serde(default)]
    pub sheets: Vec<Sheet>,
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
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum Sheet {
    Data(SheetData),
    Results(SheetResults),
    Graph(SheetGraph),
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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Column {
    pub id: String,
    pub title: String,
    pub kind: ColumnKind,
    #[serde(default)]
    pub values: Vec<Cell>,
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
}