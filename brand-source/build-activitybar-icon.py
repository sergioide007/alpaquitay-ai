#!/usr/bin/env python3
# Rebuilds resources/activitybar-icon.svg: alpaca silhouette (top, scaled down)
# + "AI" wordmark (bottom) as vector paths. Everything stays fill=currentColor
# so VS Code activity-bar masking keeps it monochrome/theme-tinted.
import re, os
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

ROOT = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(ROOT)
SVG_PATH = os.path.join(REPO, "resources", "activitybar-icon.svg")
FONT = os.path.join(ROOT, "Inter-Bold.ttf")

# ---- canvas ----
W, H = 1200, 1500

# ---- alpaca: original path coords ~ x[153,1197] y[55,1166] ----
# scale 0.72 -> ~752x800, centered horizontally, top margin 90
S = 0.72
TX = 600 - S * 675      # center original x=675 -> 600
TY = 90 - S * 55        # top of alpaca -> y=90

# ---- "AI" wordmark via fontTools glyph outlines ----
f = TTFont(FONT)
gs, cm, upm = f.getGlyphSet(), f.getBestCmap(), f["head"].unitsPerEm
SIZE = 400
SC = SIZE / upm
TR = 0.14                       # em tracking
BASELINE = 1300                 # svg y of text baseline
X0 = None                       # computed after measuring advance

def glyph_d(ch, x, y):
    g = cm[ord(ch)]
    pen = SVGPathPen(gs)
    gs[g].draw(TransformPen(pen, (SC, 0, 0, -SC, x, y)))
    return pen.getCommands()

def advance(ch):
    return f["hmtx"][cm[ord(ch)]][0] * SC + TR * SIZE

text = "AI"
width = sum(advance(c) for c in text) - TR * SIZE
x = (W - width) / 2
d_parts = []
cx = x
for ch in text:
    d_parts.append(glyph_d(ch, cx, BASELINE))
    cx += advance(ch)
ai_d = " ".join(d_parts)

# ---- read existing alpaca path ----
old = open(SVG_PATH, encoding="utf-8").read()
alpaca_d = re.search(r'<path\b[^>]*?\bd="([^"]+)"', old).group(1)

svg = f'''<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 {W} {H}" fill="currentColor">
  <filter id="bold" x="-15%" y="-15%" width="130%" height="130%">
    <feMorphology in="SourceGraphic" operator="dilate" radius="35" result="d"/>
    <feComposite in="d" in2="SourceAlpha" operator="in"/>
  </filter>
  <filter id="bold-ai" x="-15%" y="-15%" width="130%" height="130%">
    <feMorphology in="SourceGraphic" operator="dilate" radius="14" result="d"/>
    <feComposite in="d" in2="SourceAlpha" operator="in"/>
  </filter>
  <g transform="translate({TX:.1f} {TY:.1f}) scale({S})">
    <path filter="url(#bold)" fill-rule="evenodd" d="{alpaca_d}"/>
  </g>
  <path filter="url(#bold-ai)" fill-rule="evenodd" d="{ai_d}"/>
</svg>
'''
open(SVG_PATH, "w", encoding="utf-8", newline="\n").write(svg)
print(f"activitybar-icon.svg rebuilt: alpaca scale={S} at ({TX:.0f},{TY:.0f}), 'AI' size={SIZE} baseline={BASELINE} width={width:.0f}")
