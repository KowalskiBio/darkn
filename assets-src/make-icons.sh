#!/bin/bash
# Build the full darkn icon set from assets-src/icon-1024.png:
#  - Tauri desktop icons (overwrite defaults in place; tauri.conf.json needs no changes)
#  - Web favicons into public/ (favicon.png 32, apple-touch-icon 180, favicon.svg-like use of 32)
set -euo pipefail
cd "$(dirname "$0")/.."
SRC="assets-src/icon-1024.png"
[ -f "$SRC" ] || { echo "source $SRC missing"; exit 1; }

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' exit

# macOS iconset (all sizes required by iconutil)
ISET="$TMP/icon.iconset"; mkdir -p "$ISET"
sips -z 16 16     "$SRC" --out "$ISET/icon_16x16.png"      >/dev/null
sips -z 32 32     "$SRC" --out "$ISET/icon_16x16@2x.png"   >/dev/null
sips -z 32 32     "$SRC" --out "$ISET/icon_32x32.png"      >/dev/null
sips -z 64 64     "$SRC" --out "$ISET/icon_32x32@2x.png"   >/dev/null
sips -z 128 128   "$SRC" --out "$ISET/icon_128x128.png"    >/dev/null
sips -z 256 256   "$SRC" --out "$ISET/icon_128x128@2x.png" >/dev/null
sips -z 256 256   "$SRC" --out "$ISET/icon_256x256.png"    >/dev/null
sips -z 512 512   "$SRC" --out "$ISET/icon_512x512.png"    >/dev/null
sips -z 512 512   "$SRC" --out "$ISET/icon_512x512@2x.png" >/dev/null
iconutil -c icns "$ISET" -o src-tauri/icons/icon.icns

# Plain PNGs for Tauri conf
sips -z 32 32    "$SRC" --out src-tauri/icons/32x32.png      >/dev/null
sips -z 128 128  "$SRC" --out src-tauri/icons/128x128.png    >/dev/null
sips -z 256 256  "$SRC" --out src-tauri/icons/128x128@2x.png >/dev/null
cp "$SRC" src-tauri/icons/icon.png

# Windows .ico via Pillow (multi-resolution)
if python3 -c "import PIL" 2>/dev/null; then
  python3 - <<'EOF'
from PIL import Image
src = Image.open("assets-src/icon-1024.png").convert("RGBA")
sizes = [(16,16),(24,24),(32,32),(48,48),(64,64),(128,128),(256,256)]
src.save("src-tauri/icons/icon.ico", format="ICO", sizes=sizes)
EOF
else
  echo "Pillow not available — keeping existing icon.ico (Windows-only artifact)" >&2
fi

# Store logos (Windows store sizes, best-effort)
for s in 30 44 71 89 107 150 142 284 310; do
  sips -z $s $s "$SRC" --out "src-tauri/icons/Square${s}x${s}Logo.png" >/dev/null
done
sips -z 50 50 "$SRC" --out src-tauri/icons/StoreLogo.png >/dev/null

# Web favicons
mkdir -p public
sips -z 32 32   "$SRC" --out public/favicon.png           >/dev/null
sips -z 180 180 "$SRC" --out public/apple-touch-icon.png  >/dev/null
sips -z 192 192 "$SRC" --out public/icon-192.png          >/dev/null
sips -z 512 512 "$SRC" --out public/icon-512.png          >/dev/null

echo "icon set rebuilt:"
ls -la src-tauri/icons/icon.icns src-tauri/icons/icon.ico public/ | tail -8
