#!/usr/bin/env python3
# Rebuilds resources/activitybar-icon.svg as a line-art (outline) icon:
#   - external silhouette of the alpaca traced with cv2.findContours and
#     stroked with currentColor (fill="none") to match VS Code native icons
#   - tech visor drawn as a rounded-rect stroke across the eyes
#   - viewBox 0 0 24 24, head fitted to y=2..22 (stroke-compensated)
# Source raster: brand-source/nueva-imagen-bn.webp (B&W alpaca artwork).
import cv2
import numpy as np
from PIL import Image
import os

ROOT = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(ROOT)
SRC = os.path.join(ROOT, "nueva-imagen-bn.webp")
OUT = os.path.join(REPO, "resources", "activitybar-icon.svg")

# ---------- 1. ink mask ----------
im = np.array(Image.open(SRC).convert("L"))
mask = (im < 128).astype(np.uint8)

# ---------- 2. outer contour ----------
contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
contour = max(contours, key=cv2.contourArea)
peri = cv2.arcLength(contour, True)
approx = cv2.approxPolyDP(contour, 0.0012 * peri, True).reshape(-1, 2)

# one Chaikin corner-cutting pass for smoother curves
if len(approx) > 3:
    closed = np.vstack([approx, approx[:1]])
    smooth = []
    for i in range(len(closed) - 1):
        p, q = closed[i], closed[i + 1]
        smooth.append(0.75 * p + 0.25 * q)
        smooth.append(0.25 * p + 0.75 * q)
    approx = np.array(smooth)

# ink bbox (silhouette extremes)
xs = approx[:, 0]; ys = approx[:, 1]
ix0, ix1, iy0, iy1 = xs.min(), xs.max(), ys.min(), ys.max()

# ---------- 3. map 1024px space -> 24 viewBox ----------
# head must occupy y=2..22 *visually*; stroke-width 1.5 extends ~0.75 each
# side, so the geometric contour is fitted to y=2.75..21.25 (span 18.5).
K = 18.5 / (iy1 - iy0)
CY = 2.75
CX = (24 - (ix1 - ix0) * K) / 2          # center horizontally

def tx(px): return CX + (px - ix0) * K
def ty(py): return CY + (py - iy0) * K

pts = " ".join(f"{tx(x):.2f},{ty(y):.2f}" for x, y in approx)
outline_d = "M" + pts + "Z"

# ---------- 4. visor rounded-rect (eye band measured from row profile) ----------
# HUD visor band across the eyes: y 385..525, lens span x 300..760 in 1024px space
vx0, vy0, vx1, vy1 = 300, 385, 760, 525
vrx = 28 * K                               # corner radius ~0.61
visor = (f'<rect x="{tx(vx0):.2f}" y="{ty(vy0):.2f}" '
         f'width="{(vx1 - vx0) * K:.2f}" height="{(vy1 - vy0) * K:.2f}" rx="{vrx:.2f}"/>')

STYLE = 'fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"'
svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
  <path {STYLE} d="{outline_d}"/>
  <rect {STYLE} x="{tx(vx0):.2f}" y="{ty(vy0):.2f}" width="{(vx1 - vx0) * K:.2f}" height="{(vy1 - vy0) * K:.2f}" rx="{vrx:.2f}"/>
</svg>
'''
open(OUT, "w", encoding="utf-8", newline="\n").write(svg)
print(f"outline points: {len(approx)}")
print(f"contour px x[{ix0},{ix1}] y[{iy0},{iy1}] -> svg y[{ty(iy0):.2f},{ty(iy1):.2f}]")
print(f"visor svg x[{tx(vx0):.2f},{tx(vx1):.2f}] y[{ty(vy0):.2f},{ty(vy1):.2f}]")
print("bytes:", os.path.getsize(OUT))
