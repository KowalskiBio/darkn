//! darkn-core — GUI-independent core shared by the desktop app and the
//! browser-mode HTTP server.
//!
//! - [`document`] is the on-disk project model (JSON, format version 1).
//! - [`rbridge`] owns the long-lived `Rscript r/darkn.R` child process.
//!
//! This crate must never depend on tauri or axum: the server deployment
//! target has neither webkitgtk nor the desktop stack.

pub mod document;
pub mod rbridge;