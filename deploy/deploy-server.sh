#!/bin/bash
export PATH="/home/kowalski/.cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/games:/usr/local/games:/snap/bin"
# darkn deploy: pull latest, build server + frontend, restart user service. Safe: user-level only.
set -e
cd ~/darkn-src
git pull --ff-only
npm ci --no-audit --no-fund 2>/dev/null || npm install --no-audit --no-fund
npm run build
cd src-tauri
cargo build -p darkn-server --release
cp target/release/darkn-server ~/darkn/darkn-server
rm -rf ~/darkn/frontend-dist ~/darkn/r
cp -r ../dist ~/darkn/frontend-dist
cp -r ../r ~/darkn/r
mkdir -p ~/darkn/data
systemctl --user daemon-reload
systemctl --user enable --now darkn.service 2>/dev/null || systemctl --user restart darkn.service
sleep 1
curl -sf http://127.0.0.1:8420/api/ping && echo " <- darkn is up"
