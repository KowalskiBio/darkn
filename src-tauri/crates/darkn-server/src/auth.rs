//! Browser-mode authentication and per-user session storage.
//!
//! Three independent pieces, all optional except the session store:
//!
//! - a login file (`DARKN_LOGINS`) with `<name> <argon2id-hash>` lines,
//! - a read-only shared account database (`DARKN_BIOSCOM_DB`),
//! - a SQLite session store (`DARKN_SESSION_DB`, default
//!   `<dataDir>/sessions.db`).
//!
//! Sessions are opaque random tokens; only their SHA-256 hash is stored.
//! Each session also stores a SHA-256 fingerprint of the credential hash it
//! was minted against, so a password change in either the login file or the
//! shared DB invalidates it on the next request. The reusable argon2 hash
//! itself is never written to the session database.

use std::collections::HashMap;
use std::fmt::Display;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use argon2::password_hash::{PasswordHash, SaltString};
use argon2::{Argon2, PasswordHasher, PasswordVerifier};
use axum::http::{HeaderMap, header};
use rand::RngCore;
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use sha2::{Digest, Sha256};
use tokio::sync::Semaphore;

/// Cookie carrying the opaque session token.
pub const SESSION_COOKIE: &str = "darkn_session";
/// Session lifetime: 7 days, matching the cookie Max-Age.
pub const SESSION_TTL_SECS: i64 = 7 * 24 * 60 * 60;
/// Failed sign-in budget per submitted identifier.
pub const LOGIN_RATE_LIMIT: usize = 5;
/// Sliding window for the failed sign-in budget.
pub const LOGIN_RATE_WINDOW: Duration = Duration::from_secs(60);
/// Idle expiry for a rate-limit entry (10 minutes after its last failure).
pub const LOGIN_RATE_ENTRY_TTL: Duration = Duration::from_secs(10 * 60);
/// Hard cap on distinct identifiers tracked by the limiter.
pub const LOGIN_RATE_MAX_ENTRIES: usize = 10_000;
/// Maximum number of concurrent Argon2 password verifications.
pub const LOGIN_VERIFY_CONCURRENCY: usize = 8;
/// Longest accepted login identifier (chars).
pub const MAX_IDENTIFIER_LEN: usize = 254;
/// Error text the frontend uses as the "show the login screen" signal.
pub const NOT_SIGNED_IN: &str = "not signed in";

const SESSION_SCHEMA: &str = "\
CREATE TABLE IF NOT EXISTS sessions(
    token_hash TEXT PRIMARY KEY,
    user TEXT NOT NULL,
    display_name TEXT NOT NULL,
    cred_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL
);
";

const SHARED_ACCOUNT_QUERY: &str = "\
SELECT uid, COALESCE(email,''), COALESCE(name,''), password_hash
FROM users
WHERE (email = ?1 COLLATE NOCASE OR uid = ?1)
  AND hash_version = 'argon2id'
  AND password_hash IS NOT NULL
LIMIT 2
";

const SHARED_ACCOUNT_BY_UID_QUERY: &str = "\
SELECT uid, COALESCE(email,''), COALESCE(name,''), password_hash
FROM users
WHERE uid = ?1
  AND hash_version = 'argon2id'
  AND password_hash IS NOT NULL
";

/// Signed-in identity. `safe_user` is the single path component that owns
/// this user's project directory.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Identity {
    pub user: String,
    pub name: String,
    pub safe_user: String,
}

#[derive(Debug, Clone)]
struct LoginEntry {
    name: String,
    password_hash: String,
}

#[derive(Debug, Clone)]
struct SharedAccount {
    uid: String,
    #[allow(dead_code)]
    email: String,
    name: String,
    password_hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoginSuccess {
    pub identity: Identity,
    /// Hex SHA-256 of the live credential hash string at login time. The
    /// reusable argon2 hash itself is never persisted in the session DB.
    pub cred_hash: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoginError {
    InvalidCredentials,
    RateLimited,
}

#[derive(Debug, Clone)]
pub struct AuthConfig {
    pub logins_file: Option<PathBuf>,
    pub bioscom_db: Option<PathBuf>,
    pub session_db: PathBuf,
    pub cookie_secure: bool,
}

impl AuthConfig {
    /// Read the auth-related environment. Session DB defaults to
    /// `<data_dir>/sessions.db`.
    pub fn from_env(data_dir: &Path) -> Self {
        Self {
            logins_file: non_empty_env("DARKN_LOGINS").map(PathBuf::from),
            bioscom_db: non_empty_env("DARKN_BIOSCOM_DB").map(PathBuf::from),
            session_db: non_empty_env("DARKN_SESSION_DB")
                .map(PathBuf::from)
                .unwrap_or_else(|| data_dir.join("sessions.db")),
            cookie_secure: non_empty_env("DARKN_COOKIE_SECURE").as_deref() == Some("1"),
        }
    }
}

fn non_empty_env(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

/// Parse login-file contents. Malformed lines are ignored by design so a
/// stray comment or a non-argon2id hash cannot break the whole file.
fn parse_login_entries(contents: &str) -> Vec<LoginEntry> {
    let mut entries = Vec::new();
    for line in contents.lines() {
        let mut parts = line.split_whitespace();
        let (Some(name), Some(hash), None) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        if !valid_login_name(name) || !hash.starts_with("$argon2id$") {
            continue;
        }
        entries.push(LoginEntry {
            name: name.to_owned(),
            password_hash: hash.to_owned(),
        });
    }
    entries
}

fn valid_login_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
}

fn load_login_entries(path: Option<&Path>) -> Vec<LoginEntry> {
    let Some(path) = path else {
        return Vec::new();
    };
    match std::fs::read_to_string(path) {
        Ok(contents) => parse_login_entries(&contents),
        Err(err) => {
            if err.kind() != std::io::ErrorKind::NotFound {
                tracing::warn!(path = %path.display(), %err, "cannot read login file");
            }
            Vec::new()
        }
    }
}

/// Collision-free storage directory for an identity: `u-` plus the first 32
/// hex chars of `sha256("<kind>:<raw>")`. Hashing (instead of sanitizing) the
/// raw, case-preserved name/uid means `a/b`, `a_b`, `bioscom-<uid>`, and
/// `_legacy` can never collide, and macOS case-insensitivity cannot merge two
/// accounts. `_legacy` is reserved and cannot collide with a `u-…` name.
fn storage_key(kind: &str, raw: &str) -> Option<String> {
    if raw.is_empty() || raw.chars().count() > MAX_IDENTIFIER_LEN {
        return None;
    }
    let identity = format!("{kind}:{raw}");
    let digest = hex::encode(Sha256::digest(identity.as_bytes()));
    Some(format!("u-{}", &digest[..32]))
}

/// Storage key for a login-file account (`login:<name>`).
pub fn login_storage_key(name: &str) -> Option<String> {
    storage_key("login", name)
}

/// Storage key for a shared account (`bioscom:<uid>`).
pub fn shared_storage_key(uid: &str) -> Option<String> {
    storage_key("bioscom", uid)
}

/// Fingerprint of the live credential hash, stored instead of the reusable
/// argon2 hash itself.
fn credential_fingerprint(password_hash: &str) -> String {
    hex::encode(Sha256::digest(password_hash.as_bytes()))
}

fn hash_token(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| i64::try_from(duration.as_secs()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

fn verify_password(password: &str, encoded_hash: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(encoded_hash) else {
        return false;
    };
    Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok()
}

fn hash_password(password: &str) -> String {
    // Fixed, valid salt: this is only used for the dummy hash that makes
    // unknown users cost the same as a wrong password.
    let salt = SaltString::encode_b64(b"darkn-dummy-salt")
        .expect("static dummy salt is a valid argon2 salt");
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .expect("argon2 hashing with a valid salt cannot fail")
        .to_string()
}

/* ---------------------------- rate limiting ---------------------------- */

#[derive(Debug, Clone)]
struct RateEntry {
    failures: Vec<Instant>,
    last_failure: Instant,
}

#[derive(Debug, Default)]
struct RateLimiter {
    failures: HashMap<String, RateEntry>,
}

impl RateLimiter {
    /// Fixed-size key: `hex(sha256(trimmed lowercase identifier))[..16]`.
    /// Raw identifiers are never retained, so attacker-chosen strings cannot
    /// inflate memory.
    fn key(identifier: &str) -> String {
        let normalized = identifier.trim().to_lowercase();
        let digest = hex::encode(Sha256::digest(normalized.as_bytes()));
        digest[..16].to_owned()
    }

    /// Lazy expiry: entries idle for 10 minutes are dropped on access.
    fn sweep(&mut self, now: Instant) {
        self.failures.retain(|_, entry| {
            now.saturating_duration_since(entry.last_failure) < LOGIN_RATE_ENTRY_TTL
        });
    }

    /// Hard cap: when full, drop the oldest-expiry entries first.
    fn make_room(&mut self) {
        if self.failures.len() < LOGIN_RATE_MAX_ENTRIES {
            return;
        }
        let mut oldest: Vec<(Instant, String)> = self
            .failures
            .iter()
            .map(|(key, entry)| (entry.last_failure, key.clone()))
            .collect();
        oldest.sort_by_key(|(last_failure, _)| *last_failure);
        let remove = self.failures.len() + 1 - LOGIN_RATE_MAX_ENTRIES;
        for (_, key) in oldest.into_iter().take(remove) {
            self.failures.remove(&key);
        }
    }

    fn allow_at(&mut self, identifier: &str, now: Instant) -> bool {
        self.sweep(now);
        let key = Self::key(identifier);
        let Some(entry) = self.failures.get_mut(&key) else {
            return true;
        };
        entry
            .failures
            .retain(|attempt| now.saturating_duration_since(*attempt) < LOGIN_RATE_WINDOW);
        entry.failures.len() < LOGIN_RATE_LIMIT
    }

    fn record_failure_at(&mut self, identifier: &str, now: Instant) {
        self.sweep(now);
        let key = Self::key(identifier);
        if !self.failures.contains_key(&key) {
            self.make_room();
        }
        let entry = self.failures.entry(key).or_insert_with(|| RateEntry {
            failures: Vec::new(),
            last_failure: now,
        });
        entry
            .failures
            .retain(|attempt| now.saturating_duration_since(*attempt) < LOGIN_RATE_WINDOW);
        entry.failures.push(now);
        entry.last_failure = now;
    }

    fn clear(&mut self, identifier: &str) {
        self.failures.remove(&Self::key(identifier));
    }
}

/* ------------------------------ sessions ------------------------------- */

#[derive(Debug, Clone, PartialEq, Eq)]
struct SessionRecord {
    user: String,
    display_name: String,
    expires_at: i64,
    cred_hash: String,
}

#[derive(Debug)]
struct SessionStore {
    conn: Connection,
}

#[cfg(unix)]
fn set_private_dir(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700));
}

#[cfg(not(unix))]
fn set_private_dir(_path: &Path) {}

#[cfg(unix)]
fn set_private_file(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
fn set_private_file(_path: &Path) {}

impl SessionStore {
    fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty()
        {
            std::fs::create_dir_all(parent)
                .map_err(|err| format!("cannot create session directory: {err}"))?;
            set_private_dir(parent);
        }
        let existed = path.exists();
        let conn = Connection::open(path)
            .map_err(|err| format!("cannot open session database {}: {err}", path.display()))?;
        if !existed {
            set_private_file(path);
        }
        Self::initialize(conn)
    }

    fn in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory()
            .map_err(|err| format!("cannot open in-memory session database: {err}"))?;
        Self::initialize(conn)
    }

    fn initialize(conn: Connection) -> Result<Self, String> {
        // The feature is unreleased: an older sessions table without
        // `cred_hash` is recreated rather than migrated, and the legacy
        // `session_credentials` table (which held reusable argon2 hashes) is
        // always removed.
        let sessions_exists = conn
            .query_row(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='sessions'",
                [],
                |_| Ok(()),
            )
            .optional()
            .map_err(|err| format!("cannot inspect session database: {err}"))?
            .is_some();
        if sessions_exists {
            let has_cred_hash = {
                let mut stmt = conn
                    .prepare("PRAGMA table_info(sessions)")
                    .map_err(|err| format!("cannot inspect sessions schema: {err}"))?;
                let columns = stmt
                    .query_map([], |row| row.get::<_, String>(1))
                    .map_err(|err| format!("cannot read sessions schema: {err}"))?;
                let mut found = false;
                for column in columns {
                    if column.map_err(|err| format!("cannot read sessions column: {err}"))?
                        == "cred_hash"
                    {
                        found = true;
                        break;
                    }
                }
                found
            };
            if !has_cred_hash {
                tracing::warn!(
                    "session database schema is outdated; recreating the sessions table"
                );
                conn.execute_batch(
                    "DROP TABLE IF EXISTS sessions;
                     DROP TABLE IF EXISTS session_credentials;",
                )
                .map_err(|err| format!("cannot recreate session database: {err}"))?;
            }
        }
        conn.execute_batch("DROP TABLE IF EXISTS session_credentials;")
            .map_err(|err| format!("cannot drop legacy session credentials: {err}"))?;
        conn.execute_batch(SESSION_SCHEMA)
            .map_err(|err| format!("cannot initialize session database: {err}"))?;
        Ok(Self { conn })
    }

    /// Mint a session and return the opaque token. Only its SHA-256 hash and
    /// the credential fingerprint are persisted.
    fn create(
        &mut self,
        user: &str,
        display_name: &str,
        cred_hash: &str,
        now: i64,
        ttl_secs: i64,
    ) -> Result<String, String> {
        let mut bytes = [0_u8; 32];
        // ThreadRng is ChaCha seeded from the OS CSPRNG; it implements
        // RngCore directly (OsRng in rand 0.9 is TryRngCore-only).
        rand::rng().fill_bytes(&mut bytes);
        let token = hex::encode(bytes);
        let token_hash = hash_token(&token);
        let expires_at = now.saturating_add(ttl_secs);

        self.conn
            .execute(
                "INSERT OR REPLACE INTO sessions(
                    token_hash, user, display_name, cred_hash, expires_at
                 )
                 VALUES(?1, ?2, ?3, ?4, ?5)",
                params![token_hash, user, display_name, cred_hash, expires_at],
            )
            .map_err(|err| format!("cannot store session: {err}"))?;
        Ok(token)
    }

    fn verify(&mut self, token: &str, now: i64) -> Option<SessionRecord> {
        self.purge_expired(now);
        let token_hash = hash_token(token);
        let record = self
            .conn
            .query_row(
                "SELECT user, display_name, expires_at, cred_hash
                 FROM sessions
                 WHERE token_hash = ?1",
                params![token_hash],
                |row| {
                    Ok(SessionRecord {
                        user: row.get(0)?,
                        display_name: row.get(1)?,
                        expires_at: row.get(2)?,
                        cred_hash: row.get(3)?,
                    })
                },
            )
            .optional()
            .ok()
            .flatten()?;
        if record.expires_at <= now {
            let _ = self.delete_hash(&token_hash);
            return None;
        }
        Some(record)
    }

    fn delete(&mut self, token: &str) -> Result<(), String> {
        let token_hash = hash_token(token);
        self.delete_hash(&token_hash)
    }

    fn delete_hash(&mut self, token_hash: &str) -> Result<(), String> {
        let tx = self
            .conn
            .transaction()
            .map_err(|err| format!("cannot start session transaction: {err}"))?;
        tx.execute(
            "DELETE FROM sessions WHERE token_hash = ?1",
            params![token_hash],
        )
        .map_err(|err| format!("cannot delete session: {err}"))?;
        tx.commit()
            .map_err(|err| format!("cannot commit session deletion: {err}"))
    }

    fn purge_expired(&mut self, now: i64) {
        if let Ok(tx) = self.conn.transaction() {
            let _ = tx.execute("DELETE FROM sessions WHERE expires_at <= ?1", params![now]);
            let _ = tx.commit();
        }
    }
}

/* --------------------------- shared account DB -------------------------- */

struct SharedAccounts {
    conn: Connection,
}

impl SharedAccounts {
    fn open(path: &Path) -> rusqlite::Result<Self> {
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(Duration::from_secs(2))?;
        Ok(Self { conn })
    }

    fn find(&self, identifier: &str) -> rusqlite::Result<Vec<SharedAccount>> {
        let mut stmt = self.conn.prepare(SHARED_ACCOUNT_QUERY)?;
        let rows = stmt.query_map(params![identifier], shared_account_from_row)?;
        rows.collect()
    }

    fn find_by_uid(&self, uid: &str) -> rusqlite::Result<Option<SharedAccount>> {
        self.conn
            .query_row(
                SHARED_ACCOUNT_BY_UID_QUERY,
                params![uid],
                shared_account_from_row,
            )
            .optional()
    }
}

fn shared_account_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<SharedAccount> {
    let uid: String = row.get(0)?;
    let email: String = row.get(1)?;
    let stored_name: String = row.get(2)?;
    let name = if stored_name.trim().is_empty() {
        // The shared DB may not have a display name yet; fall back to the
        // local part of the account e-mail rather than showing a blank.
        email.split('@').next().unwrap_or("").trim().to_owned()
    } else {
        stored_name.trim().to_owned()
    };
    Ok(SharedAccount {
        uid,
        email,
        name,
        password_hash: row.get(3)?,
    })
}

/* -------------------------------- auth --------------------------------- */

pub struct Auth {
    logins_file: Option<PathBuf>,
    bioscom_db: Option<PathBuf>,
    bioscom_failure_logged: AtomicBool,
    ambiguous_logged: AtomicBool,
    sessions: Mutex<SessionStore>,
    rate_limiter: Mutex<RateLimiter>,
    verify_slots: Semaphore,
    dummy_hash: String,
    cookie_secure: bool,
}

impl Auth {
    pub fn new(config: AuthConfig) -> Self {
        let sessions = match SessionStore::open(&config.session_db) {
            Ok(store) => store,
            Err(err) => {
                tracing::error!(%err, "falling back to in-memory sessions");
                SessionStore::in_memory().expect("in-memory session store must open")
            }
        };
        // Parse once at startup so a missing/unreadable file is logged early;
        // authentication re-reads it to notice credential changes.
        let _ = load_login_entries(config.logins_file.as_deref());
        Self {
            logins_file: config.logins_file,
            bioscom_db: config.bioscom_db,
            bioscom_failure_logged: AtomicBool::new(false),
            ambiguous_logged: AtomicBool::new(false),
            sessions: Mutex::new(sessions),
            rate_limiter: Mutex::new(RateLimiter::default()),
            verify_slots: Semaphore::new(LOGIN_VERIFY_CONCURRENCY),
            dummy_hash: hash_password("darkn-dummy-password"),
            cookie_secure: config.cookie_secure,
        }
    }

    pub fn cookie_secure(&self) -> bool {
        self.cookie_secure
    }

    fn login_entries(&self) -> Vec<LoginEntry> {
        load_login_entries(self.logins_file.as_deref())
    }

    fn allow_attempt(&self, identifier: &str) -> bool {
        match self.rate_limiter.lock() {
            Ok(mut limiter) => limiter.allow_at(identifier, Instant::now()),
            Err(_) => true,
        }
    }

    fn record_failure(&self, identifier: &str) {
        if let Ok(mut limiter) = self.rate_limiter.lock() {
            limiter.record_failure_at(identifier, Instant::now());
        }
    }

    fn clear_failures(&self, identifier: &str) {
        if let Ok(mut limiter) = self.rate_limiter.lock() {
            limiter.clear(identifier);
        }
    }

    fn log_shared_failure(&self, err: &dyn Display) {
        if !self.bioscom_failure_logged.swap(true, Ordering::Relaxed) {
            tracing::warn!(error = %err, "shared account database unavailable");
        }
    }

    fn log_ambiguous(&self, identifier: &str) {
        if !self.ambiguous_logged.swap(true, Ordering::Relaxed) {
            tracing::warn!(
                identifier,
                "multiple shared accounts match one identifier; refusing sign-in"
            );
        }
    }

    /// Look up a shared account by email or uid. A missing DB, an open error,
    /// and a query error all mean "no shared accounts available".
    fn find_shared_accounts(&self, identifier: &str) -> Vec<SharedAccount> {
        let Some(path) = self.bioscom_db.as_deref() else {
            return Vec::new();
        };
        match SharedAccounts::open(path) {
            Ok(db) => match db.find(identifier) {
                Ok(accounts) => accounts,
                Err(err) => {
                    self.log_shared_failure(&err);
                    Vec::new()
                }
            },
            Err(err) => {
                self.log_shared_failure(&err);
                Vec::new()
            }
        }
    }

    /// `Ok(None)` means the account is absent; `Err` means the shared DB
    /// could not be consulted (a transient outage must not revoke sessions).
    fn find_shared_by_uid(&self, uid: &str) -> Result<Option<SharedAccount>, String> {
        let Some(path) = self.bioscom_db.as_deref() else {
            return Ok(None);
        };
        match SharedAccounts::open(path) {
            Ok(db) => match db.find_by_uid(uid) {
                Ok(account) => Ok(account),
                Err(err) => {
                    self.log_shared_failure(&err);
                    Err(err.to_string())
                }
            },
            Err(err) => {
                self.log_shared_failure(&err);
                Err(err.to_string())
            }
        }
    }

    /// Run the blocking login under the global Argon2 concurrency budget.
    pub async fn login_async(
        &self,
        identifier: &str,
        password: &str,
    ) -> Result<LoginSuccess, LoginError> {
        let _permit = self
            .verify_slots
            .acquire()
            .await
            .map_err(|_| LoginError::InvalidCredentials)?;
        self.login(identifier, password)
    }

    fn login(&self, identifier: &str, password: &str) -> Result<LoginSuccess, LoginError> {
        let identifier = identifier.trim();
        // Reject empty/oversized identifiers before they reach the limiter or
        // the account stores.
        if identifier.is_empty() || identifier.chars().count() > MAX_IDENTIFIER_LEN {
            return Err(LoginError::InvalidCredentials);
        }
        if !self.allow_attempt(identifier) {
            return Err(LoginError::RateLimited);
        }

        // Login file wins when the name matches. It is re-read here so a
        // credential change is picked up without a restart.
        let entries = self.login_entries();
        if let Some(entry) = entries.iter().find(|entry| entry.name == identifier) {
            if verify_password(password, &entry.password_hash) {
                if let Some(safe_user) = login_storage_key(&entry.name) {
                    self.clear_failures(identifier);
                    return Ok(LoginSuccess {
                        identity: Identity {
                            user: entry.name.clone(),
                            name: entry.name.clone(),
                            safe_user,
                        },
                        cred_hash: credential_fingerprint(&entry.password_hash),
                    });
                }
                tracing::warn!(user = %entry.name, "login-file name cannot own storage");
            }
            self.record_failure(identifier);
            return Err(LoginError::InvalidCredentials);
        }

        // Otherwise consult the shared account DB (email or uid).
        let accounts = self.find_shared_accounts(identifier);
        if accounts.len() == 2 {
            // Ambiguous: refuse without multiplying Argon2 work. Pay one
            // dummy verification so timing matches other failures.
            self.log_ambiguous(identifier);
            let _ = verify_password(password, &self.dummy_hash);
            self.record_failure(identifier);
            return Err(LoginError::InvalidCredentials);
        }
        let matched = match accounts.first() {
            Some(account) => {
                if verify_password(password, &account.password_hash) {
                    Some(account)
                } else {
                    None
                }
            }
            None => {
                // Unknown user: pay the same argon2 cost as a wrong password.
                let _ = verify_password(password, &self.dummy_hash);
                None
            }
        };

        let Some(account) = matched else {
            self.record_failure(identifier);
            return Err(LoginError::InvalidCredentials);
        };
        let Some(safe_user) = shared_storage_key(&account.uid) else {
            tracing::warn!(uid = %account.uid, "shared account uid cannot own storage");
            self.record_failure(identifier);
            return Err(LoginError::InvalidCredentials);
        };
        self.clear_failures(identifier);
        Ok(LoginSuccess {
            identity: Identity {
                user: format!("bioscom:{}", account.uid),
                name: account.name.clone(),
                safe_user,
            },
            cred_hash: credential_fingerprint(&account.password_hash),
        })
    }

    pub fn create_session(&self, login: &LoginSuccess) -> Result<String, String> {
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| "session store lock poisoned".to_owned())?;
        sessions.create(
            &login.identity.user,
            &login.identity.name,
            &login.cred_hash,
            now_secs(),
            SESSION_TTL_SECS,
        )
    }

    /// Resolve a session token to an identity. Every request re-derives the
    /// credential fingerprint from the live source (login file or shared DB);
    /// a changed credential or a removed account deletes the session.
    pub fn authenticate(&self, token: &str) -> Option<Identity> {
        let now = now_secs();
        let record = {
            let mut sessions = self.sessions.lock().ok()?;
            sessions.verify(token, now)?
        };

        if let Some(uid) = record.user.strip_prefix("bioscom:") {
            return match self.find_shared_by_uid(uid) {
                Ok(Some(account)) => {
                    if record.cred_hash != credential_fingerprint(&account.password_hash) {
                        self.revoke(token);
                        return None;
                    }
                    let safe_user = shared_storage_key(&account.uid)?;
                    Some(Identity {
                        user: record.user,
                        name: account.name,
                        safe_user,
                    })
                }
                Ok(None) => {
                    self.revoke(token);
                    None
                }
                // Keep the session through a transient DB outage.
                Err(_) => None,
            };
        }

        let entries = self.login_entries();
        let Some(entry) = entries.iter().find(|entry| entry.name == record.user) else {
            self.revoke(token);
            return None;
        };
        if record.cred_hash != credential_fingerprint(&entry.password_hash) {
            self.revoke(token);
            return None;
        }
        let safe_user = login_storage_key(&entry.name)?;
        Some(Identity {
            user: record.user,
            name: record.display_name,
            safe_user,
        })
    }

    fn revoke(&self, token: &str) {
        if let Err(err) = self.logout(token) {
            tracing::warn!(%err, "cannot delete revoked session");
        }
    }

    pub fn logout(&self, token: &str) -> Result<(), String> {
        let mut sessions = self
            .sessions
            .lock()
            .map_err(|_| "session store lock poisoned".to_owned())?;
        sessions.delete(token)
    }
}

/* ------------------------------- cookies ------------------------------- */

pub fn session_token_from_headers(headers: &HeaderMap) -> Option<String> {
    let raw = headers.get(header::COOKIE)?.to_str().ok()?;
    for part in raw.split(';') {
        let part = part.trim();
        if let Some(value) = part.strip_prefix(&format!("{SESSION_COOKIE}="))
            && !value.is_empty()
        {
            return Some(value.to_owned());
        }
    }
    None
}

/// `Secure` when the request is HTTPS (reverse proxy header) or when the
/// deployment opts in. The LAST comma-separated hop is used because proxies
/// append the value they observed; earlier values are client-supplied.
/// Plain localhost HTTP keeps working without it.
pub fn request_is_https(headers: &HeaderMap, env_secure: bool) -> bool {
    if env_secure {
        return true;
    }
    headers
        .get("x-forwarded-proto")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(',').next_back())
        .is_some_and(|proto| proto.trim().eq_ignore_ascii_case("https"))
}

pub fn session_cookie(token: &str, secure: bool) -> String {
    let mut cookie = format!(
        "{SESSION_COOKIE}={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age={SESSION_TTL_SECS}"
    );
    if secure {
        cookie.push_str("; Secure");
    }
    cookie
}

pub fn cleared_session_cookie(secure: bool) -> String {
    let mut cookie = format!(
        "{SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; \
         Expires=Thu, 01 Jan 1970 00:00:00 GMT"
    );
    if secure {
        cookie.push_str("; Secure");
    }
    cookie
}

/* -------------------------------- tests -------------------------------- */

#[cfg(test)]
mod tests {
    use super::*;

    fn test_hash(password: &str) -> String {
        hash_password(password)
    }

    fn auth_with_logins(contents: &str) -> (Auth, tempfile::TempDir) {
        let dir = tempfile::tempdir().expect("temp dir");
        let logins = dir.path().join("logins");
        std::fs::write(&logins, contents).expect("write login file");
        let auth = Auth::new(AuthConfig {
            logins_file: Some(logins),
            bioscom_db: None,
            session_db: dir.path().join("sessions.db"),
            cookie_secure: false,
        });
        (auth, dir)
    }

    #[test]
    fn login_file_parser_ignores_malformed_lines() {
        let contents = "\
# comment

alice $argon2id$v=19$m=19456,t=2,p=1$c2FsdA$hash
bob $argon2i$v=19$m=19456,t=2,p=1$c2FsdA$hash
carol $argon2id$abc extra
dave not-a-hash
valid.name-1 $argon2id$v=19$m=19456,t=2,p=1$c2FsdA$hash
";
        let entries = parse_login_entries(contents);
        let names: Vec<&str> = entries.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(names, vec!["alice", "valid.name-1"]);
    }

    #[test]
    fn login_file_verifies_password_and_unknown_users_fail() {
        let hash = test_hash("correct horse");
        let (auth, _dir) = auth_with_logins(&format!("alice {hash}\n"));

        let success = auth
            .login("alice", "correct horse")
            .expect("valid login-file credentials");
        assert_eq!(success.identity.user, "alice");
        assert_eq!(success.identity.name, "alice");
        assert_eq!(
            success.identity.safe_user,
            login_storage_key("alice").expect("storage key")
        );
        assert_eq!(
            success.cred_hash,
            credential_fingerprint(&test_hash("correct horse"))
        );

        assert_eq!(
            auth.login("alice", "wrong"),
            Err(LoginError::InvalidCredentials)
        );
        assert_eq!(
            auth.login("mallory", "wrong"),
            Err(LoginError::InvalidCredentials)
        );
    }

    fn fixture_shared_db(dir: &Path, rows: &[(&str, &str, &str, &str, &str)]) -> PathBuf {
        let path = dir.join("bioscom.db");
        let conn = Connection::open(&path).expect("open fixture db");
        conn.execute_batch(
            "CREATE TABLE users(
                uid TEXT,
                email TEXT,
                name TEXT,
                password_hash TEXT,
                hash_version TEXT
            );",
        )
        .expect("create users table");
        for (uid, email, name, hash, version) in rows {
            conn.execute(
                "INSERT INTO users(uid, email, name, password_hash, hash_version)
                 VALUES(?1, ?2, ?3, ?4, ?5)",
                params![uid, email, name, hash, version],
            )
            .expect("insert fixture user");
        }
        path
    }

    #[test]
    fn shared_accounts_find_by_email_or_uid_and_verify() {
        let dir = tempfile::tempdir().expect("temp dir");
        let hash = test_hash("shared-secret");
        let path = fixture_shared_db(
            dir.path(),
            &[
                ("uid-1", "User@Example.com", "Shared User", &hash, "argon2id"),
                ("uid-2", "old@example.com", "Old User", &hash, "argon2i"),
                ("uid-3", "nameless@example.com", "", &hash, "argon2id"),
            ],
        );
        let db = SharedAccounts::open(&path).expect("open read-only");
        assert_eq!(db.find("user@example.com").expect("query").len(), 1);
        assert_eq!(db.find("uid-1").expect("query").len(), 1);
        assert!(db.find("uid-2").expect("query").is_empty());
        assert!(db.find("nobody@example.com").expect("query").is_empty());
        assert_eq!(
            db.find("uid-3").expect("query")[0].name,
            "nameless",
            "blank display names fall back to the e-mail local part"
        );

        let auth = Auth::new(AuthConfig {
            logins_file: None,
            bioscom_db: Some(path),
            session_db: dir.path().join("sessions.db"),
            cookie_secure: false,
        });
        let success = auth
            .login("USER@example.com", "shared-secret")
            .expect("email login");
        assert_eq!(success.identity.user, "bioscom:uid-1");
        assert_eq!(success.identity.name, "Shared User");
        assert_eq!(
            success.identity.safe_user,
            shared_storage_key("uid-1").expect("storage key")
        );
        assert_eq!(success.cred_hash, credential_fingerprint(&hash));

        let by_uid = auth.login("uid-1", "shared-secret").expect("uid login");
        assert_eq!(by_uid.identity.user, "bioscom:uid-1");
        assert_eq!(
            auth.login("uid-1", "bad"),
            Err(LoginError::InvalidCredentials)
        );
    }

    #[test]
    fn shared_session_recheck_invalidates_changed_password() {
        let dir = tempfile::tempdir().expect("temp dir");
        let original = test_hash("before");
        let path = fixture_shared_db(
            dir.path(),
            &[("uid-1", "user@example.com", "User", &original, "argon2id")],
        );
        let auth = Auth::new(AuthConfig {
            logins_file: None,
            bioscom_db: Some(path.clone()),
            session_db: dir.path().join("sessions.db"),
            cookie_secure: false,
        });
        let login = auth.login("uid-1", "before").expect("login");
        let token = auth.create_session(&login).expect("session");
        assert_eq!(
            auth.authenticate(&token).map(|identity| identity.user),
            Some("bioscom:uid-1".to_owned())
        );

        let conn = Connection::open(&path).expect("open fixture db");
        let changed = test_hash("after");
        conn.execute(
            "UPDATE users SET password_hash = ?1 WHERE uid = 'uid-1'",
            params![changed],
        )
        .expect("change password");
        drop(conn);

        assert!(auth.authenticate(&token).is_none());
        assert!(auth.authenticate(&token).is_none(), "session row is gone");
    }

    #[test]
    fn login_file_session_is_revoked_when_the_hash_changes_or_user_disappears() {
        let dir = tempfile::tempdir().expect("temp dir");
        let logins = dir.path().join("logins");
        let before = test_hash("before");
        std::fs::write(&logins, format!("alice {before}\n")).expect("write logins");
        let auth = Auth::new(AuthConfig {
            logins_file: Some(logins.clone()),
            bioscom_db: None,
            session_db: dir.path().join("sessions.db"),
            cookie_secure: false,
        });
        let login = auth.login("alice", "before").expect("login");
        let token = auth.create_session(&login).expect("session");
        assert!(auth.authenticate(&token).is_some());

        // A file edit alone revokes the session; the row is deleted.
        let after = test_hash("after");
        std::fs::write(&logins, format!("alice {after}\n")).expect("rewrite logins");
        assert!(auth.authenticate(&token).is_none());
        assert!(auth.authenticate(&token).is_none(), "session row is gone");

        // Removing the user entirely also revokes.
        let login = auth.login("alice", "after").expect("login with new hash");
        let token = auth.create_session(&login).expect("session");
        assert!(auth.authenticate(&token).is_some());
        std::fs::write(&logins, "").expect("empty logins");
        assert!(auth.authenticate(&token).is_none());
    }

    #[test]
    fn ambiguous_shared_identifier_is_rejected_generically() {
        let dir = tempfile::tempdir().expect("temp dir");
        let hash = test_hash("shared-secret");
        let path = fixture_shared_db(
            dir.path(),
            &[
                ("uid-1", "dup@example.com", "First", &hash, "argon2id"),
                ("uid-2", "dup@example.com", "Second", &hash, "argon2id"),
            ],
        );
        let auth = Auth::new(AuthConfig {
            logins_file: None,
            bioscom_db: Some(path),
            session_db: dir.path().join("sessions.db"),
            cookie_secure: false,
        });
        assert_eq!(
            auth.login("dup@example.com", "shared-secret"),
            Err(LoginError::InvalidCredentials)
        );
        // Unambiguous uid lookup still works.
        assert!(auth.login("uid-1", "shared-secret").is_ok());
    }

    #[test]
    fn session_create_verify_expire_and_logout() {
        let mut store = SessionStore::in_memory().expect("store");
        let token = store
            .create("alice", "Alice", "cred-a", 1_000, 10)
            .expect("create session");
        assert_eq!(token.len(), 64, "32 random bytes are hex encoded");
        assert_ne!(token, hash_token(&token), "raw token is not stored");

        let record = store.verify(&token, 1_005).expect("valid session");
        assert_eq!(record.user, "alice");
        assert_eq!(record.display_name, "Alice");
        assert_eq!(record.expires_at, 1_010);
        assert_eq!(record.cred_hash, "cred-a");

        assert!(store.verify(&token, 1_010).is_none(), "expired");
        assert!(store.verify("not-a-token", 1_000).is_none());

        let token = store
            .create("bob", "Bob", "cred-b", 1_000, 10)
            .expect("create session");
        assert_eq!(
            store.verify(&token, 1_001).map(|record| record.cred_hash),
            Some("cred-b".to_owned())
        );
        store.delete(&token).expect("delete session");
        assert!(store.verify(&token, 1_002).is_none());
    }

    #[test]
    fn session_store_recreates_legacy_schema_and_drops_reusable_hashes() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("sessions.db");
        let conn = Connection::open(&path).expect("open legacy db");
        conn.execute_batch(
            "CREATE TABLE sessions(
                token_hash TEXT PRIMARY KEY,
                user TEXT NOT NULL,
                display_name TEXT NOT NULL,
                expires_at INTEGER NOT NULL
            );
            CREATE TABLE session_credentials(
                token_hash TEXT PRIMARY KEY,
                password_hash TEXT NOT NULL
            );
            INSERT INTO sessions VALUES('old-token', 'alice', 'Alice', 1);
            INSERT INTO session_credentials VALUES('old-token', '$argon2id$secret');",
        )
        .expect("legacy schema");
        drop(conn);

        let mut store = SessionStore::open(&path).expect("open and migrate");
        let columns: Vec<String> = {
            let mut stmt = store.conn.prepare("PRAGMA table_info(sessions)").expect("pragma");
            let rows = stmt
                .query_map([], |row| row.get::<_, String>(1))
                .expect("columns");
            rows.map(|column| column.expect("column")).collect()
        };
        assert!(columns.iter().any(|column| column == "cred_hash"));
        let legacy_table: Option<String> = store
            .conn
            .query_row(
                "SELECT name FROM sqlite_master
                 WHERE type='table' AND name='session_credentials'",
                [],
                |row| row.get(0),
            )
            .optional()
            .expect("query");
        assert!(legacy_table.is_none(), "reusable hashes must be dropped");
        assert!(store.verify("old-token", 0).is_none(), "old rows are gone");
    }

    #[cfg(unix)]
    #[test]
    fn session_database_files_are_private() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().expect("temp dir");
        let data_dir = dir.path().join("data");
        let path = data_dir.join("sessions.db");
        let _store = SessionStore::open(&path).expect("open");
        let dir_mode = std::fs::metadata(&data_dir)
            .expect("dir metadata")
            .permissions()
            .mode()
            & 0o777;
        let file_mode = std::fs::metadata(&path)
            .expect("file metadata")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(dir_mode, 0o700);
        assert_eq!(file_mode, 0o600);
    }

    #[test]
    fn rate_limiter_trips_after_five_failures_and_clears_on_success() {
        let mut limiter = RateLimiter::default();
        let start = Instant::now();
        for _ in 0..LOGIN_RATE_LIMIT {
            assert!(limiter.allow_at("alice", start));
            limiter.record_failure_at("alice", start);
        }
        assert!(!limiter.allow_at("alice", start));
        // A different submitted identifier has its own budget.
        assert!(limiter.allow_at("bob", start));
        // The window slides.
        assert!(limiter.allow_at("alice", start + LOGIN_RATE_WINDOW));
        limiter.clear("alice");
        assert!(limiter.allow_at("alice", start));
    }

    #[test]
    fn rate_limiter_keys_are_hashed_and_normalized() {
        let mut limiter = RateLimiter::default();
        let now = Instant::now();
        limiter.record_failure_at("  Alice@Example.com  ", now);
        let key = RateLimiter::key("alice@example.com");
        assert_eq!(key.len(), 16, "fixed-size key");
        assert!(key.bytes().all(|byte| byte.is_ascii_hexdigit()));
        assert!(limiter.failures.contains_key(&key));
        assert!(
            !limiter
                .failures
                .keys()
                .any(|stored| stored.contains("alice")),
            "raw identifier must not be retained"
        );
        assert_eq!(RateLimiter::key("ALICE@example.com"), key);
        assert_ne!(RateLimiter::key("bob@example.com"), key);
    }

    #[test]
    fn rate_limiter_expires_idle_entries_and_evicts_oldest_at_cap() {
        let mut limiter = RateLimiter::default();
        let start = Instant::now();

        // Idle entries are swept on access.
        limiter.record_failure_at("idle", start);
        assert_eq!(limiter.failures.len(), 1);
        assert!(limiter.allow_at("idle", start + LOGIN_RATE_ENTRY_TTL));
        assert!(limiter.failures.is_empty());

        // Fill to the hard cap with strictly increasing last-failure times.
        for index in 0..LOGIN_RATE_MAX_ENTRIES {
            limiter.record_failure_at(
                &format!("user-{index}"),
                start + Duration::from_millis(index as u64),
            );
        }
        assert_eq!(limiter.failures.len(), LOGIN_RATE_MAX_ENTRIES);
        let oldest = RateLimiter::key("user-0");
        assert!(limiter.failures.contains_key(&oldest));

        limiter.record_failure_at(
            "one-too-many",
            start + Duration::from_millis(LOGIN_RATE_MAX_ENTRIES as u64),
        );
        assert_eq!(limiter.failures.len(), LOGIN_RATE_MAX_ENTRIES);
        assert!(
            !limiter.failures.contains_key(&oldest),
            "oldest-expiry entry is evicted first"
        );
        assert!(
            limiter
                .failures
                .contains_key(&RateLimiter::key("one-too-many"))
        );
    }

    #[test]
    fn storage_keys_are_hashed_and_collision_free() {
        let alice = login_storage_key("alice").expect("storage key");
        assert!(alice.starts_with("u-"));
        assert_eq!(alice.len(), 2 + 32);
        assert!(alice[2..].bytes().all(|byte| byte.is_ascii_hexdigit()));

        // Sanitization collisions are gone.
        assert_ne!(
            login_storage_key("a/b").expect("key"),
            login_storage_key("a_b").expect("key")
        );
        assert_ne!(
            shared_storage_key("uid-1").expect("key"),
            login_storage_key("uid-1").expect("key")
        );
        assert_ne!(
            login_storage_key("Alice").expect("key"),
            login_storage_key("alice").expect("key"),
            "case is preserved"
        );
        assert_ne!(login_storage_key("_legacy").expect("key"), "_legacy");
        assert!(login_storage_key("_legacy")
            .expect("key")
            .starts_with("u-"));

        assert_eq!(login_storage_key(""), None);
        assert_eq!(shared_storage_key(""), None);
        assert_eq!(login_storage_key(&"x".repeat(255)), None);
        assert!(login_storage_key(&"x".repeat(254)).is_some());
    }

    #[test]
    fn cookies_are_http_only_and_secure_only_on_https() {
        let plain = session_cookie("abc", false);
        assert!(plain.contains("darkn_session=abc"));
        assert!(plain.contains("HttpOnly"));
        assert!(plain.contains("SameSite=Lax"));
        assert!(plain.contains("Max-Age=604800"));
        assert!(!plain.contains("Secure"));
        assert!(session_cookie("abc", true).ends_with("; Secure"));

        let cleared = cleared_session_cookie(false);
        assert!(cleared.contains("Max-Age=0"));
        assert!(!cleared.contains("Secure"));

        let mut headers = HeaderMap::new();
        assert!(!request_is_https(&headers, false));
        headers.insert("x-forwarded-proto", "https".parse().unwrap());
        assert!(request_is_https(&headers, false));
        // The proxy-appended last hop wins over a client-supplied first hop.
        headers.insert("x-forwarded-proto", "https, http".parse().unwrap());
        assert!(!request_is_https(&headers, false));
        headers.insert("x-forwarded-proto", "http, https".parse().unwrap());
        assert!(request_is_https(&headers, false));
        headers.insert("x-forwarded-proto", "http, HTTPS ".parse().unwrap());
        assert!(request_is_https(&headers, false));
        assert!(request_is_https(&HeaderMap::new(), true));

        let mut headers = HeaderMap::new();
        headers.insert(
            header::COOKIE,
            "other=1; darkn_session=token123; theme=dark".parse().unwrap(),
        );
        assert_eq!(
            session_token_from_headers(&headers).as_deref(),
            Some("token123")
        );
    }
}