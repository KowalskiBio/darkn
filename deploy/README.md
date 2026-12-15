# Server deployment (Linux VM, user-level)

This directory contains everything needed to run darkn as a web service on a
Linux VM without root access, mirroring the deployment this repo is actually
served from (Ubuntu 24.04, systemd user units, nginx + certbot fronting).

## Components

- **`darkn.service`** — systemd *user* unit for the Rust API server
  (`darkn-server`, axum) listening on `127.0.0.1:8420`, serving the built
  frontend from `DARKN_DIST_DIR`, projects from `DARKN_DATA_DIR`, and R from
  `DARKN_R_SCRIPT`. `PATH` includes the R install location (micromamba env).
- **`nginx-vhost.conf`** — plain-HTTP reverse-proxy vhost for the app's
  hostname. `certbot --nginx` rewrites it in place to add TLS + redirect.
- **`deploy-server.sh`** — idempotent deploy: `git pull`, `npm ci` +
  `npm run build`, `cargo build -p darkn-server --release`, copy binary +
  `dist/` + `r/` into the runtime dir, (re)start the unit, health-check.
- **`activate-https.sh`** — one-time, needs `sudo`: installs the vhost into
  nginx, enables it, and runs `certbot --nginx -d <host> --redirect`.

## Requirements on the VM

- cargo (rustup), node ≥ 20, and **R ≥ 4.4** with `jsonlite`, `lme4`,
  `emmeans`, `survival`. Rootless R works well via
  [micromamba](https://mamba.readthedocs.io/):
  `micromamba create -y -n darkn -c conda-forge r-base r-jsonlite r-lme4 r-emmeans`
  and `install.packages("survival")` from CRAN inside the env if the distro
  split doesn't bundle it.
- The server crate builds **without any GUI/webkit libraries** — it is a pure
  Rust workspace member (`crates/darkn-server`), so a headless VM needs nothing
  beyond the Rust toolchain.

## Layout on the host

```
~/darkn-src/          this repository
~/darkn/              runtime: darkn-server, frontend-dist/, r/, data/
~/.config/systemd/user/darkn.service
~/<hostname>.nginx    vhost source file (copied into nginx by activate-https.sh)
```

## Sequence

```bash
git clone https://github.com/<you>/darkn ~/darkn-src
~/darkn-src/deploy/deploy-server.sh        # build + install + start
~/darkn-src/deploy/activate-https.sh       # once, with sudo, for TLS
```

Every later feature ships with one command: `~/darkn-deploy.sh` (pull → build →
restart → health check).
