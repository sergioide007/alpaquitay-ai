#!/usr/bin/env python3
# Rebuilds resources/activitybar-icon.svg as a clean line-art icon:
#   - outer head contour only (ears + smooth top, no neck/inner details)
#   - neck cropped: path closes with a rounded chin curve
#   - visor = single filled rounded rect (rx=2) protruding past the head
#   - viewBox 0 0 24 24, head fitted y=2..22 (stroke-compensated), widened ~10%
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
H, W = mask.shape

# ---------- 2. locate neck cut (where silhouette narrows below the head) ----------
row_info = []
for y in range(H):
    xs = np.where(mask[y] > 0)[0]
    if len(xs):
        row_info.append((y, xs.min(), xs.max(), xs.max() - xs.min()))
max_w = max(r[3] for r in row_info)
head_rows = [r for r in row_info if r[3] > 0.60 * max_w]
ycut = min(max(r[0] for r in head_rows), 790)   # bottom of the wide head zone
print(f"ink rows y[{row_info[0][0]},{row_info[-1][0]}] max_w={max_w} -> ycut={ycut}")

# ---------- 3. outer contour, strongly simplified + smoothed ----------
contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
contour = max(contours, key=cv2.contourArea)
peri = cv2.arcLength(contour, True)
approx = cv2.approxPolyDP(contour, 0.0035 * peri, True).reshape(-1, 2).astype(float)

def chaikin(pts):
    closed = np.vstack([pts, pts[:1]])
    out = []
    for i in range(len(closed) - 1):
        p, q = closed[i], closed[i + 1]
        out.append(0.75 * p + 0.25 * q)
        out.append(0.25 * p + 0.75 * q)
    return np.array(out)

for _ in range(3):
    approx = chaikin(approx)

# ---------- 4. split contour at ycut: keep top arc, drop neck ----------
# contour is a cyclic ordered boundary; find contiguous arc of pts below ycut
below = approx[:, 1] > ycut
# find a run of `below` (the neck arc) — rotate so arc is at the end
n = len(approx)
# locate start of below-run
idx = np.where(below)[0]
if len(idx):
    # ensure we cut the LONGEST contiguous run of below-points
    runs = np.split(idx, np.where(np.diff(idx) != 1)[0] + 1)
    run = max(runs, key=len)
    keep = np.concatenate([approx[run[-1] + 1:], approx[:run[0]]]) if run[-1] + 1 < n else approx[:run[0]]
    # endpoints of kept arc nearest the cut
    p_left = keep[0]; p_right = keep[-1]
else:
    keep = approx
    p_left, p_right = keep[0], keep[-1]

# ensure kept arc goes left->right over the top: order by x of endpoints
if p_left[0] > p_right[0]:
    keep = keep[::-1]
    p_left, p_right = p_right, p_left

# ---------- 4b. smooth the fur tuft between the ears ----------
# Replace the bumpy top-center arc with one gentle quadratic dome so the
# silhouette reads as 2-3 smooth curves at 24px instead of fur spikes.
head_cx_px = (keep[:, 0].min() + keep[:, 0].max()) / 2
tuft_zone = (keep[:, 1] < 320) & (np.abs(keep[:, 0] - head_cx_px) < 120)
tidx = np.where(tuft_zone)[0]
tuft = None
if len(tidx):
    runs = np.split(tidx, np.where(np.diff(tidx) != 1)[0] + 1)
    run = max(runs, key=len)
    if len(run) >= 3:
        tuft = (run[0], run[-1])

# ---------- 5. chin closing curve (quadratic) ----------
cx_mid = (p_left[0] + p_right[0]) / 2
chin_y = ycut + 35                                   # shallow chin drop
# control point pulls the bottom into a smooth U
qcx, qcy = cx_mid, chin_y

def qbez(p0, p1, p2, t):
    return ((1 - t) ** 2 * p0 + 2 * (1 - t) * t * p1 + t ** 2 * p2)

chin_pts = [qbez(p_right, np.array([qcx, qcy]), p_left, t / 12.0) for t in range(1, 12)]
head_pts = np.vstack([keep, np.array(chin_pts)])

# ---------- 6. metrics for fitting ----------
allx = np.concatenate([head_pts[:, 0], [qcx]])
ally = np.concatenate([head_pts[:, 1], [qcy]])
ix0, ix1, iy0, iy1 = allx.min(), allx.max(), ally.min(), ally.max()
print(f"head px x[{ix0:.0f},{ix1:.0f}] y[{iy0:.0f},{iy1:.0f}]")

# ---------- 7. visor geometry (px space) ----------
# eye band rows ~ y 400..525; measure head half-width there, visor = 1.12x + protrude
band = [r for r in row_info if 400 <= r[0] <= 530]
bx0 = min(r[1] for r in band); bx1 = max(r[2] for r in band)
head_cx = (bx0 + bx1) / 2
half = (bx1 - bx0) / 2 * 1.02                  # visor protrudes slightly past profile
vy0, vy1 = 395, 515
vrx = 30                                       # px corner radius -> rx~0.65 in 24u

# ---------- 8. map px -> 24 viewBox ----------
# widen horizontally ~8%, fit height to y 2.75..21.25 (stroke-compensated)
K_Y = 18.5 / (iy1 - iy0)
K_X = K_Y * 1.08
CX = (24 - (ix1 - ix0) * K_X) / 2
CY = 2.75

def tx(px): return CX + (px - ix0) * K_X
def ty(py): return CY + (py - iy0) * K_Y

# outline path: polyline + optional tuft dome + quadratic chin close
def pt(x, y): return f"{tx(x):.2f},{ty(y):.2f}"

cmds = [f"M{pt(*keep[0])}"]
seg_end = len(keep) - 1
if tuft:
    s, e = tuft
    for x, y in keep[1:s + 1]:
        cmds.append(f"L{pt(x, y)}")
    p0, p2 = keep[s], keep[e]
    mid = (p0 + p2) / 2
    ctrl = np.array([mid[0], (p0[1] + p2[1]) / 2 - 8])
    cmds.append(f"Q{pt(*ctrl)} {pt(*p2)}")
    for x, y in keep[e + 1:]:
        cmds.append(f"L{pt(x, y)}")
else:
    for x, y in keep[1:]:
        cmds.append(f"L{pt(x, y)}")
cmds.append(f"Q{tx(qcx):.2f},{ty(qcy):.2f} {pt(*p_left)}Z")
outline_d = " ".join(cmds)

# visor as single FILLED rounded rect, rx=2 in viewBox units -> px equiv
RX_PX = 2 / K_Y
vx0, vx1 = head_cx - half, head_cx + half
STYLE = 'fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"'

svg = f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
  <path {STYLE} d="{outline_d}"/>
  <rect fill="currentColor" x="{tx(vx0):.2f}" y="{ty(vy0):.2f}" width="{(vx1-vx0)*K_X:.2f}" height="{(vy1-vy0)*K_Y:.2f}" rx="2"/>
</svg>
'''
open(OUT, "w", encoding="utf-8", newline="\n").write(svg)
print(f"kept pts {len(keep)} + {len(chin_pts)} chin; visor x[{tx(vx0):.2f},{tx(vx1):.2f}] y[{ty(vy0):.2f},{ty(vy1):.2f}]")
print("bytes:", os.path.getsize(OUT))
