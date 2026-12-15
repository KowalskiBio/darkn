#!/usr/bin/env python3
"""Render the darkn app icon: dark rounded square, glowing sigmoid dose-response
curve with scatter points. Supersampled 4x. Output: 1024x1024 PNG (in-place)."""
from PIL import Image, ImageDraw, ImageFilter, ImageChops
import math

S = 1024
SS = 4
W = S * SS

BG = (26, 31, 43, 255)
GRID = (42, 48, 64, 255)
TEAL = (32, 224, 190, 255)
CYAN = (96, 200, 255, 255)
GLOW = (32, 224, 190, 80)
WHITE = (245, 248, 252, 255)
HALO = (16, 19, 27, 170)

base = Image.new("RGBA", (W, W), (0, 0, 0, 0))

# squircle mask (everything is clipped to this)
mask = Image.new("L", (W, W), 0)
ImageDraw.Draw(mask).rounded_rectangle(
    [m := int(0.052 * W), m, W - m, W - m], radius=int(0.224 * (W - 2 * m)), fill=255
)

def compose(layer: Image.Image) -> None:
    """Alpha-composite layer onto base, clipped to the squircle."""
    a = ImageChops.multiply(layer.getchannel("A"), mask)
    layer.putalpha(a)
    global base
    base = Image.alpha_composite(base, layer)

# background
bg = Image.new("RGBA", (W, W), (0, 0, 0, 0))
ImageDraw.Draw(bg).rounded_rectangle(
    [m, m, W - m, W - m], radius=int(0.224 * (W - 2 * m)), fill=BG
)
compose(bg)

# gridlines
side = W - 2 * m
grid = Image.new("RGBA", (W, W), (0, 0, 0, 0))
dg = ImageDraw.Draw(grid)
for i in (1, 2, 3, 4):
    y = m + side * i / 5.0
    dg.line([(m, y), (W - m, y)], fill=GRID, width=3 * SS)
compose(grid)

# sigmoid geometry
pad_x, pad_y = 0.16 * side, 0.18 * side
x0, x1 = m + pad_x, W - m - pad_x
y_top, y_bot = m + pad_y, W - m - pad_y
k = 7.0

def sigmoid(t):
    v = 1.0 / (1.0 + math.exp(-k * (t - 0.5)))
    return y_bot - v * (y_bot - y_top)

N = 240
pts = [(x0 + (i / N) * (x1 - x0), sigmoid(i / N)) for i in range(N + 1)]

def lerp(a, b, t):
    return tuple(int(a[c] + (b[c] - a[c]) * t) for c in range(4))

# glow
glow = Image.new("RGBA", (W, W), (0, 0, 0, 0))
ImageDraw.Draw(glow).line(pts, fill=GLOW, width=54 * SS, joint="curve")
glow = glow.filter(ImageFilter.GaussianBlur(10 * SS))
compose(glow)

# gradient curve stroke (segmented, round joints)
curve = Image.new("RGBA", (W, W), (0, 0, 0, 0))
dc = ImageDraw.Draw(curve)
rad = 13 * SS
for i in range(N):
    c = lerp(TEAL, CYAN, i / N)
    dc.line([pts[i], pts[i + 1]], fill=c, width=26 * SS)
    dc.ellipse([pts[i + 1][0] - rad, pts[i + 1][1] - rad,
                pts[i + 1][0] + rad, pts[i + 1][1] + rad], fill=c)
compose(curve)

# scatter dots with dark halos
dot_specs = [(0.06, 0.020), (0.22, -0.025), (0.40, 0.030),
             (0.58, -0.035), (0.76, 0.025), (0.94, -0.015)]
dots = Image.new("RGBA", (W, W), (0, 0, 0, 0))
dd = ImageDraw.Draw(dots)
for t, dy in dot_specs:
    px = x0 + t * (x1 - x0)
    py = sigmoid(t) + dy * side * 0.05
    rr = 15 * SS
    dd.ellipse([px - rr - 4 * SS, py - rr - 4 * SS, px + rr + 4 * SS, py + rr + 4 * SS], fill=HALO)
    dd.ellipse([px - rr, py - rr, px + rr, py + rr], fill=WHITE)
compose(dots)

base = base.resize((S, S), Image.LANCZOS)
base.save("assets-src/icon-1024.png")
print("wrote assets-src/icon-1024.png")
