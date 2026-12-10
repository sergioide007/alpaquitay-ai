# Alpaquitay AI — brand asset build (Windows / PIL edition)
# Source: "Alpaca ingeniero con holograma SDD.png" (1254x1254)
# Reproduces the outputs of build2.py without cairo: PNGs via PIL,
# SVG wrappers via fontTools path extraction + embedded raster.
import os, io, base64, math
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageChops
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

ROOT = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(ROOT)
SRC = r"C:\Users\Alex\Downloads\Alpaca ingeniero con holograma SDD.png"
F = lambda n: os.path.join(ROOT, n)

NAVY_TOP = (2, 26, 94); NAVY_BOT = (0, 7, 40)
CYAN = "#00DAFE"; GOLD1 = "#FFD98A"; GOLD2 = "#F2A03D"
CREAM = "#F4F1EA"; INK = "#06133F"; MUTED = "#A9B8E0"
GOLD_RGB_TOP = (255, 217, 138); GOLD_RGB_BOT = (242, 160, 61)

# ---------- master ----------
src = Image.open(SRC).convert("RGB")
M = src.resize((1200, 1200), Image.LANCZOS)
M.save(F("master_1200.png"), optimize=True)

def rs(im, s, sharp=True):
    r = im.resize((s, s), Image.LANCZOS)
    if sharp and s <= 256:
        r = r.filter(ImageFilter.UnsharpMask(radius=0.6, percent=60, threshold=2))
    return r

def rmask(size, rad):
    m = Image.new("L", (size * 4, size * 4), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, size * 4 - 1, size * 4 - 1), rad * 4, fill=255)
    return m.resize((size, size), Image.LANCZOS)

def b64(im):
    b = io.BytesIO(); im.save(b, "PNG", optimize=True)
    return base64.b64encode(b.getvalue()).decode()

def gradbg(s):
    g = Image.new("RGB", (1, s))
    for y in range(s):
        t = y / (s - 1)
        g.putpixel((0, y), tuple(int(NAVY_TOP[i] * (1 - t) + NAVY_BOT[i] * t) for i in range(3)))
    return g.resize((s, s)).convert("RGBA")

# subject crop: center ~70% square (used for small favicon sizes / maskable)
SUBJ = (180, 180, 1020, 1020)  # 840px of the 1200 master

def face(size):
    c = M.crop(SUBJ).convert("RGBA").resize((size, size), Image.LANCZOS)
    if size <= 256:
        c = c.filter(ImageFilter.UnsharpMask(radius=0.5, percent=70, threshold=2))
    c.putalpha(rmask(size, int(size * .24)))
    return c

# ---------- raster outputs ----------
OUT = {
    "resources/icon.png": rs(M, 512),
    "icons/android-chrome-192x192.png": rs(M, 192),
    "icons/android-chrome-512x512.png": rs(M, 512),
}
for s in (16, 32, 48, 96):
    OUT[f"icons/favicon-{s}x{s}.png"] = face(s)

# apple touch icon: navy gradient + contained mark
ap = gradbg(180)
ap.alpha_composite(rs(M, 170).convert("RGBA"), (5, 5))
OUT["icons/apple-touch-icon.png"] = ap.convert("RGB")

# maskable: navy + subject inside the 80% safe zone
mk = gradbg(512)
fm = M.crop(SUBJ).convert("RGB").resize((372, 372), Image.LANCZOS)
fmask = Image.new("L", (372, 372), 0)
ImageDraw.Draw(fmask).rectangle((34, 34, 337, 337), fill=255)
fmask = fmask.filter(ImageFilter.GaussianBlur(22))
mk.paste(fm, (70, 80), fmask)
OUT["icons/maskable-512x512.png"] = mk.convert("RGB")

# favicon.ico (16/32/48)
ico = [face(s) for s in (48, 32, 16)]
ico[0].save(os.path.join(REPO, "favicon.ico"), format="ICO",
            sizes=[(48, 48), (32, 32), (16, 16)], append_images=ico[1:])

# ---------- text helpers (PIL) ----------
def pfont(name, size):
    return ImageFont.truetype(F(name), size)

def tracked_width(draw, text, font, tracking):
    return sum(draw.textlength(ch, font=font) for ch in text) + tracking * (len(text) - 1)

def draw_tracked(draw, xy, text, font, fill, tracking=0):
    x, y = xy
    for ch in text:
        draw.text((x, y), ch, font=font, fill=fill)
        x += draw.textlength(ch, font=font) + tracking
    return x

def gold_text(img, xy, text, font, tracking, y2=None):
    """Draw text filled with the brand gold vertical gradient."""
    bbox = img.getbbox()
    x, y = xy
    chars = []
    cx = x
    for ch in text:
        w = img_draw.textlength(ch, font=font)
        chars.append((ch, cx, w)); cx += w + tracking
    total_w = cx - tracking - x
    ascent, descent = font.getmetrics()
    h = ascent + descent
    mask = Image.new("L", (max(1, int(total_w) + 8), h + 8), 0)
    md = ImageDraw.Draw(mask)
    for ch, ox, w in chars:
        md.text((ox - x + 4, 4), ch, font=font, fill=255)
    grad = Image.new("RGB", mask.size)
    gd = ImageDraw.Draw(grad)
    for yy in range(mask.size[1]):
        t = yy / max(1, mask.size[1] - 1)
        c = tuple(int(GOLD_RGB_TOP[i] * (1 - t) + GOLD_RGB_BOT[i] * t) for i in range(3))
        gd.line([(0, yy), (mask.size[0], yy)], fill=c)
    img.paste(grad, (int(x) - 4, int(y) - 4), mask)

# ---------- logo lockups (PNG, transparent) ----------
def lockup_png(name_size, mark_frac=0.0, dark=True):
    mark = rs(M, 512).convert("RGBA")
    name_font = pfont("Inter-Bold.ttf", name_size)
    ai_font = pfont("Inter-Bold.ttf", int(name_size * 0.52))
    tmp = Image.new("RGBA", (10, 10))
    td = ImageDraw.Draw(tmp)
    tr_name = -name_size * 0.025
    tr_ai = name_size * 0.12
    w_name = tracked_width(td, "Alpaquitay", name_font, tr_name)
    w_ai = tracked_width(td, "AI", ai_font, tr_ai)
    gap = int(name_size * 0.28)
    mark_size = int(name_size * 1.9)
    W = int(16 + mark_size + gap + w_name + int(name_size * 0.18) + w_ai + 16)
    H = mark_size + int(name_size * 0.55)
    cv = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(cv)
    cv.alpha_composite(mark.resize((mark_size, mark_size), Image.LANCZOS), (16, (H - mark_size) // 2))
    text_col = CREAM if dark else INK
    ty = (H - name_size) // 2 - int(name_size * 0.05)
    x = 16 + mark_size + gap
    draw_tracked(d, (x, ty), "Alpaquitay", name_font, text_col, tr_name)
    x += w_name + int(name_size * 0.18)
    # gold gradient for "AI"
    ai_x, ai_y = x, ty - int(name_size * 0.02)
    global img_draw
    img_draw = d
    gold_text(cv, (ai_x, ai_y), "AI", ai_font, tr_ai)
    return cv

img_draw = None  # set inside lockup_png before gold_text

# logo.png: large lockup (ink text, for light backgrounds)
OUT["icons/alpaquitay-logo.png"] = lockup_png(300, dark=False)
# logo-dark.png: cream text (for dark backgrounds); logo-light.png: ink text
OUT["icons/alpaquitay-logo-dark.png"] = lockup_png(190, dark=True)
OUT["icons/alpaquitay-logo-light.png"] = lockup_png(190, dark=False)

# ---------- social card 1200x630 ----------
S = 2  # render at 2x then downscale for crispness
W0, H0 = 1200 * S, 630 * S
soc = Image.new("RGBA", (W0, H0))
# vertical navy gradient
for y in range(H0):
    t = y / (H0 - 1)
    c = tuple(int(NAVY_TOP[i] * (1 - t) + NAVY_BOT[i] * t) for i in range(3)) + (255,)
    ImageDraw.Draw(soc).line([(0, y), (W0, y)], fill=c)
# radial glow
glow = Image.new("L", (W0, H0), 0)
gd = ImageDraw.Draw(glow)
gd.ellipse((int(985 * S - 330 * S), int(215 * S - 330 * S), int(985 * S + 330 * S), int(215 * S + 330 * S)), fill=255)
glow = glow.filter(ImageFilter.GaussianBlur(120 * S))
glow_col = Image.new("RGBA", (W0, H0), (10, 91, 255, 107))
soc = Image.alpha_composite(soc, Image.composite(glow_col, Image.new("RGBA", (W0, H0), (0, 0, 0, 0)), glow))
# mark tile right
tile = rs(M, 380 * S, sharp=False).convert("RGBA")
soc.alpha_composite(tile, (int(795 * S), int(30 * S)))
d = ImageDraw.Draw(soc)

def stext(x, y, text, ttf, size, fill, track_em=0.0, anchor="la"):
    f = pfont(ttf, size * S)
    tr = size * S * track_em
    draw_tracked(d, (x * S, y * S), text, f, fill, tr)

stext(80, 118, "Alpaquitay", "Inter-Bold.ttf", 84, CREAM, -0.025)
# measure name width for "AI" placement
f84 = pfont("Inter-Bold.ttf", 84 * S)
tmp = Image.new("RGBA", (10, 10)); td = ImageDraw.Draw(tmp)
w1 = tracked_width(td, "Alpaquitay", f84, 84 * S * -0.025)
f38 = pfont("Inter-Bold.ttf", 38 * S)
gold_text(soc, (int((80 + (w1 / S) + 20) * S), int((199 - 6) * S)), "AI", f38, 38 * S * 0.12)
stext(80, 254, "AI software development", "Inter-SemiBold.ttf", 46, CREAM, -0.015)
stext(80, 310, "with proof built in.", "Inter-SemiBold.ttf", 46, CREAM, -0.015)
stext(82, 360, "Spec-driven · Reviewable diffs · Verified before done", "Inter-Medium.ttf", 23, MUTED)

# chips row
yc = 470
def chip(x, label, on=False):
    f = pfont("Inter-SemiBold.ttf", 19 * S)
    tr = 19 * S * 0.06
    tw = tracked_width(ImageDraw.Draw(Image.new("RGBA", (10, 10))), label, f, tr)
    cw, ch = 184 * S, 48 * S
    X, Y = x * S, yc * S
    if on:
        g = Image.new("RGB", (cw, ch))
        for yy in range(ch):
            t = yy / (ch - 1)
            c = tuple(int(GOLD_RGB_TOP[i] * (1 - t) + GOLD_RGB_BOT[i] * t) for i in range(3))
            ImageDraw.Draw(g).line([(0, yy), (cw, yy)], fill=c)
        rd = Image.new("L", (cw * 2, ch * 2), 0)
        ImageDraw.Draw(rd).rounded_rectangle((0, 0, cw * 2 - 1, ch * 2 - 1), 24 * S * 2, fill=255)
        rd = rd.resize((cw, ch), Image.LANCZOS)
        g = g.convert("RGBA"); g.putalpha(rd)
        soc.alpha_composite(g, (X, Y))
        col = "#05122E"
    else:
        rd = Image.new("L", (cw * 2, ch * 2), 0)
        ImageDraw.Draw(rd).rounded_rectangle((0, 0, cw * 2 - 1, ch * 2 - 1), 24 * S * 2, fill=255)
        rd = rd.resize((cw, ch), Image.LANCZOS)
        body = Image.new("RGBA", (cw, ch), (6, 26, 74, 255)); body.putalpha(rd)
        soc.alpha_composite(body, (X, Y))
        # stroke
        st = Image.new("RGBA", (cw, ch), (0, 0, 0, 0))
        sd = ImageDraw.Draw(st)
        sd.rounded_rectangle((S, S, cw - S, ch - S), 24 * S, outline=(27, 111, 214, 255), width=2 * S)
        soc.alpha_composite(st, (X, Y))
        col = "#E6F4FF"
    # centered label
    lx = X + (cw - tw) / 2
    ly = Y + (ch - (f.getmetrics()[0] + f.getmetrics()[1])) / 2 - f.getmetrics()[0] * 0.15
    md = ImageDraw.Draw(soc)
    cx = lx
    for ch_ in label:
        md.text((cx, ly), ch_, font=f, fill=col)
        cx += md.textlength(ch_, font=f) + tr

def arrow(x):
    y = (yc + 24) * S
    ImageDraw.Draw(soc).line([(x * S, y), ((x + 34) * S, y)], fill=CYAN, width=2 * S)
    ImageDraw.Draw(soc).polygon([(x * S + 27 * S, y - 7 * S), (x * S + 35 * S, y), (x * S + 27 * S, y + 7 * S)], fill=CYAN)

chip(80, "SPEC"); arrow(268); chip(312, "BUILD"); arrow(500); chip(544, "REVIEW"); arrow(732); chip(776, "VERIFY", True)
stext(82, 556, "For VS Code  ·  Privacy-first  ·  Open source", "Inter-Medium.ttf", 20, "#7F8FBF")

soc_png = soc.resize((1200, 630), Image.LANCZOS).convert("RGB")
OUT["icons/alpaquitay-social.png"] = soc_png

# ---------- write rasters ----------
for rel, im in OUT.items():
    p = os.path.join(REPO, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    im.save(p, optimize=True)
    print("wrote", rel, im.size)

# ---------- SVG wrappers (raster-embedded, same pattern as build2) ----------
mark_b = b64(rs(M, 256))
fav_b = b64(face(128))
lock_b = b64(rs(M, 176))

ICONS = os.path.join(REPO, "icons")
open(os.path.join(ICONS, "alpaquitay-mark.svg"), "w").write(
    f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 512 512" role="img"><title>Alpaquitay AI</title><image width="512" height="512" href="data:image/png;base64,{mark_b}"/></svg>')
open(os.path.join(ICONS, "favicon.svg"), "w").write(
    f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 128 128"><image width="128" height="128" href="data:image/png;base64,{fav_b}"/></svg>')

# ---------- logo lockup SVGs (text as paths via fontTools) ----------
_font = {}
def font(n):
    if n not in _font:
        _font[n] = TTFont(F(n))
    return _font[n]

def text_path(txt, name, size, x=0, y=0, tr=0.0):
    f = font(name); gs = f.getGlyphSet(); cm = f.getBestCmap()
    upm = f["head"].unitsPerEm; sc = size / upm; cx = 0; d = []
    for ch in txt:
        g = cm[ord(ch)]; p = SVGPathPen(gs)
        gs[g].draw(TransformPen(p, (sc, 0, 0, -sc, x + cx * sc, y)))
        d.append(p.getCommands()); cx += f["hmtx"][g][0] + tr * upm
    return " ".join(d), cx * sc

def tw(txt, name, size, tr=0.0):
    return text_path(txt, name, size, 0, 0, tr)[1]

GOLDDEF = (f'<linearGradient id="gold" x1="0" y1="0" x2="1" y2="1">'
           f'<stop offset="0" stop-color="{GOLD1}"/><stop offset="1" stop-color="{GOLD2}"/></linearGradient>')

def lockup_svg(dark):
    col = CREAM if dark else INK
    x0 = 160; ty = 92
    d1, w1 = text_path("Alpaquitay", "Inter-Bold.ttf", 60, x0, ty, -0.025)
    d2, w2 = text_path("AI", "Inter-Bold.ttf", 30, x0 + w1 + 14, ty - 1, 0.12)
    W = int(x0 + w1 + 14 + w2 + 12)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 {W} 144" role="img"><title>Alpaquitay AI</title><defs>{GOLDDEF}</defs>'
            f'<image x="8" y="8" width="128" height="128" href="data:image/png;base64,{lock_b}"/>'
            f'<path fill="{col}" d="{d1}"/><path fill="url(#gold)" d="{d2}"/></svg>'), W

l1, _ = lockup_svg(True); l2, _ = lockup_svg(False)
open(os.path.join(ICONS, "alpaquitay-logo.svg"), "w").write(l1)
open(os.path.join(ICONS, "alpaquitay-logo-light.svg"), "w").write(l2)

# ---------- brand preview sheet 1300x520 ----------
sh = Image.new("RGB", (1300, 520), (236, 238, 244))
sd = ImageDraw.Draw(sh)
sh.paste(OUT["resources/icon.png"].resize((300, 300), Image.LANCZOS), (20, 20))
x = 350
for s in (96, 48, 32, 16):
    t = Image.open(os.path.join(REPO, f"icons/favicon-{s}x{s}.png"))
    sh.paste(t, (x, 20), t); x += s + 24
big = Image.open(os.path.join(REPO, "icons/favicon-16x16.png")).resize((128, 128), Image.NEAREST)
sh.paste(big, (350, 150), big)
mkim = OUT["icons/maskable-512x512.png"].convert("RGBA").resize((200, 200), Image.LANCZOS)
mm = Image.new("L", (200, 200), 0); ImageDraw.Draw(mm).ellipse((0, 0, 199, 199), fill=255)
sh.paste(mkim, (520, 150), mm)
a = OUT["icons/apple-touch-icon.png"]
sh.paste(a, (740, 150))
soc_im = soc_png.resize((480, 252), Image.LANCZOS)
sh.paste(soc_im, (800, 20))
for i, (im, bgc) in enumerate([(OUT["icons/alpaquitay-logo-dark.png"], (1, 5, 20)),
                               (OUT["icons/alpaquitay-logo-light.png"], (255, 255, 255))]):
    l = im
    bg = Image.new("RGBA", (l.width + 30, 84), bgc + (255,))
    bg.alpha_composite(l, (15, (84 - l.height) // 2))
    sh.paste(bg.convert("RGB"), (20 + i * 400, 380))
sh.save(os.path.join(REPO, "brand-preview.png"), optimize=True)
print("wrote brand-preview.png", sh.size)
print("done")
