# tessera

Lab-internal scientific graphing & statistics desktop app.

- **Frontend:** React 18 + TypeScript + Vite (`src/`)
- **Backend:** Tauri 2 / Rust (`src-tauri/`)
- **Statistics:** computed by a long-lived R process (`r/tessera.R`), driven over
  newline-delimited JSON-RPC on stdio.

## Development

```bash
npm install
npm run tauri dev     # desktop app (do not run in headless CI)
npm run build         # tsc + vite build
cd src-tauri && cargo check
```

## R runner

Requires R with `jsonlite`. Smoke test:

```bash
./r/smoke_test.sh
```

Logs are written to the platform app-log directory (`tessera.log`).