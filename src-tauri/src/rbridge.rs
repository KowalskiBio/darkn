//! Bridge to a single long-lived `Rscript r/tessera.R` child process.
//!
//! Protocol: newline-delimited JSON over the child's stdin/stdout.
//! Requests:  {"id": N, "method": "...", "params": {...}}
//! Responses: {"id": N, "ok": true, "result": ...}
//!         or {"id": N, "ok": false, "error": "..."}
//!
//! A writer thread owns the child's stdin and a reader thread owns stdout;
//! callers register a oneshot sender keyed by request id and await the
//! matching response with a 30 second timeout. If the child dies it is
//! respawned on the next call.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::oneshot;

const CALL_TIMEOUT: Duration = Duration::from_secs(30);

type PendingMap = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>;

#[derive(Debug, thiserror::Error)]
pub enum RBridgeError {
    #[error("failed to spawn Rscript: {0}")]
    Spawn(#[from] std::io::Error),
    #[error("R child process has no stdin")]
    NoStdin,
    #[error("R child process has no stdout")]
    NoStdout,
    #[error("failed to serialize R request: {0}")]
    Serialize(#[from] serde_json::Error),
    #[error("R bridge lock poisoned")]
    LockPoisoned,
    #[error("R process is not running")]
    ProcessGone,
    #[error("R call timed out after 30s")]
    Timeout,
    #[error("R process closed the connection")]
    ChannelClosed,
    #[error("R error: {0}")]
    Remote(String),
}

#[derive(Debug, Deserialize)]
struct RpcResponse {
    id: u64,
    ok: bool,
    #[serde(default)]
    result: Option<Value>,
    #[serde(default)]
    error: Option<String>,
}

struct RunningProcess {
    child: Child,
    stdin_tx: mpsc::Sender<String>,
}

struct BridgeInner {
    running: Option<RunningProcess>,
    next_id: u64,
    pending: PendingMap,
}

impl BridgeInner {
    /// Ensure a live child exists, respawning it if a previous one exited.
    fn ensure_running(&mut self, script_path: &Path) -> Result<(), RBridgeError> {
        if let Some(running) = self.running.as_mut() {
            match running.child.try_wait() {
                Ok(None) => return Ok(()),
                Ok(Some(status)) => {
                    tracing::warn!(?status, "R process exited; restarting");
                }
                Err(err) => {
                    tracing::warn!(%err, "failed to poll R process; restarting");
                }
            }
            self.running = None;
        }

        self.running = Some(spawn_r(script_path, self.pending.clone())?);
        tracing::info!(path = %script_path.display(), "spawned R bridge process");
        Ok(())
    }
}

/// Handle to the R child process. Cheap to store in Tauri state; all mutable
/// process state lives behind a mutex and is only held while (re)starting the
/// child or registering a request, never across an await.
pub struct RBridge {
    script_path: PathBuf,
    inner: Mutex<BridgeInner>,
}

impl RBridge {
    pub fn new(script_path: PathBuf) -> Self {
        Self {
            script_path,
            inner: Mutex::new(BridgeInner {
                running: None,
                next_id: 1,
                pending: Arc::new(Mutex::new(HashMap::new())),
            }),
        }
    }

    /// Send a request and return a future resolving to the R result.
    ///
    /// The returned future owns everything it needs, so callers can drop the
    /// bridge lock before awaiting it.
    pub fn invoke(
        &self,
        method: &str,
        params: Value,
    ) -> Result<
        impl Future<Output = Result<Value, RBridgeError>> + use<>,
        RBridgeError,
    > {
        let mut inner = self.inner.lock().map_err(|_| RBridgeError::LockPoisoned)?;
        inner.ensure_running(&self.script_path)?;

        let id = inner.next_id;
        inner.next_id = inner.next_id.wrapping_add(1);

        let (tx, rx) = oneshot::channel();
        let pending = inner.pending.clone();
        pending
            .lock()
            .map_err(|_| RBridgeError::LockPoisoned)?
            .insert(id, tx);

        let line = serde_json::to_string(&json!({
            "id": id,
            "method": method,
            "params": params,
        }))?;

        // The child may die between ensure_running and the send, so retry once
        // with a freshly spawned process before giving up.
        let mut sent = send_line(&inner, &line);
        if !sent {
            inner.running = None;
            if inner.ensure_running(&self.script_path).is_ok() {
                sent = send_line(&inner, &line);
            }
        }
        if !sent {
            if let Ok(mut map) = pending.lock() {
                map.remove(&id);
            }
            return Err(RBridgeError::ProcessGone);
        }
        drop(inner);

        Ok(async move {
            match tokio::time::timeout(CALL_TIMEOUT, rx).await {
                Ok(Ok(Ok(value))) => Ok(value),
                Ok(Ok(Err(message))) => Err(RBridgeError::Remote(message)),
                Ok(Err(_)) => Err(RBridgeError::ChannelClosed),
                Err(_) => {
                    if let Ok(mut map) = pending.lock() {
                        map.remove(&id);
                    }
                    Err(RBridgeError::Timeout)
                }
            }
        })
    }
}

fn send_line(inner: &BridgeInner, line: &str) -> bool {
    match inner.running.as_ref() {
        Some(running) => running.stdin_tx.send(line.to_owned()).is_ok(),
        None => false,
    }
}

fn spawn_r(script_path: &Path, pending: PendingMap) -> Result<RunningProcess, RBridgeError> {
    let mut child = Command::new("Rscript")
        .arg(script_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;

    let mut stdin = child.stdin.take().ok_or(RBridgeError::NoStdin)?;
    let stdout = child.stdout.take().ok_or(RBridgeError::NoStdout)?;
    let stderr = child.stderr.take();

    let (stdin_tx, stdin_rx) = mpsc::channel::<String>();

    thread::Builder::new()
        .name("r-stdin-writer".into())
        .spawn(move || {
            for line in stdin_rx {
                if writeln!(stdin, "{line}")
                    .and_then(|()| stdin.flush())
                    .is_err()
                {
                    tracing::warn!("failed to write to R stdin; writer thread exiting");
                    break;
                }
            }
        })?;

    let reader_pending = pending.clone();
    thread::Builder::new()
        .name("r-stdout-reader".into())
        .spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines() {
                match line {
                    Ok(line) => handle_response_line(&line, &reader_pending),
                    Err(err) => {
                        tracing::warn!(%err, "failed to read R stdout");
                        break;
                    }
                }
            }
            // EOF: fail every request that was still waiting on this process.
            if let Ok(mut map) = reader_pending.lock() {
                for (_, sender) in map.drain() {
                    let _ = sender.send(Err("R process exited".to_owned()));
                }
            }
            tracing::warn!("R stdout closed");
        })?;

    if let Some(stderr) = stderr {
        thread::Builder::new()
            .name("r-stderr-reader".into())
            .spawn(move || {
                let reader = BufReader::new(stderr);
                for line in reader.lines() {
                    match line {
                        Ok(line) => tracing::debug!(target: "r", "{line}"),
                        Err(_) => break,
                    }
                }
            })?;
    }

    Ok(RunningProcess { child, stdin_tx })
}

fn handle_response_line(line: &str, pending: &PendingMap) {
    if line.trim().is_empty() {
        return;
    }
    let response: RpcResponse = match serde_json::from_str(line) {
        Ok(response) => response,
        Err(err) => {
            tracing::warn!(%err, line, "unparseable line from R");
            return;
        }
    };

    let sender = pending
        .lock()
        .ok()
        .and_then(|mut map| map.remove(&response.id));

    match sender {
        Some(sender) => {
            let payload = if response.ok {
                Ok(response.result.unwrap_or(Value::Null))
            } else {
                Err(response
                    .error
                    .unwrap_or_else(|| "unknown R error".to_owned()))
            };
            let _ = sender.send(payload);
        }
        None => {
            tracing::warn!(id = response.id, "received response with no pending request");
        }
    }
}