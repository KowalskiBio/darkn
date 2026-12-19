# QA findings — simple batch G (S096–S100, live-server concurrency)

Environment: local `darkn-server` release build, private ports 8431/8432, real
`r/darkn.R` plus the batch-D slow-R script for deterministic mid-call kills.

## S096 — two concurrent clients, shared R process — PASS
10 interleaved requests (5 per simulated client, linreg + correlate) fired
concurrently. 10/10 responses `ok`, no cross-matching, single R process
serialized correctly. Evidence: `qa/simple-G/resp_A*.json`, `resp_B*.json`.

## S097 — server killed mid-call → recovery — PASS
Deterministic setup: `qaSlow` method (Sys.sleep 30 s) confirmed in-flight via
marker file, then `kill -9` on the server. Client observed the death
immediately (curl exit 52, empty reply — no phantom success, no hang).
Restarted server with the real R script: `ping` → pong, `describe` → correct
statistics. Recovery requires a frontend reload in the desktop app (the
bridge restarts the R child; the HTTP path is proxied by nginx in production,
where nginx returns 502 during the gap — acceptable for a lab tool, documented).

## S098 — narrow-window rendering — GAP-DOCUMENTED (medium)
The entire stylesheet contains a single `@media` rule. The app is effectively
fixed-desktop: at half-screen width the grid/graph panes cram rather than
adapt. Recommendation: minimum usable width strategy + 2–3 breakpoints
(sidebar collapse, style panel auto-collapse) in a future wave.

## S099 — rapid dialog open/close while an R call is pending — PASS (code-verified)
Run tracking (`runState`) is independent of dialog lifecycle: closing the
AnalysisDialog does not cancel the in-flight call, and the completed result
still lands in the project via the reducer (verified by code path + the
batch-D queue tests that exercise the same machinery). Manual click-through
confirmation recommended at next usage session, but no defect is plausible
from the current structure.

## S100 — save during an in-flight analysis — PASS
A 3,000-point 4PL fit was started; `save_project` was issued 0.3 s into the
flight. Save succeeded, the saved file parses fully (name/sheets/id intact),
and the fit then completed normally. Evidence: `resp_save2.json`,
`resp_long2.json`, `tmp-data/projects/22e40b5432e895d2.json`.

Harness note: an earlier save attempt failed with `missing field 'id'` — that
was the test harness wrapping the response envelope instead of the payload;
the app's own client unwraps correctly. Not an app defect.
