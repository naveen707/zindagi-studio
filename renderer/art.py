"""Backgrounds drawn by code (no AI, no stock photo): soft gradient sky, a glowing sun/moon,
bokeh lights, light rays, film grain and a vignette, in a palette that fits the mood.
Every picture is different (seeded by the text) and carries no AI provenance data at all."""
import hashlib
import random

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

PALETTES = {
    # top, bottom, glow, bokeh colours
    "morning":    ["#1f1433", "#e07a3f", "#ffd27a", ["#ffcf7d", "#ff9e6b", "#fff1c9"]],
    "motivation": ["#08131f", "#1d4f7a", "#ffb703", ["#ffd166", "#8ecae6", "#ffffff"]],
    "lesson":     ["#131317", "#3b3546", "#d4a373", ["#e9c46a", "#f4a261", "#ffffff"]],
    "family":     ["#2a1520", "#a5574e", "#ffd6a5", ["#ffcdb2", "#ffb4a2", "#fff3e0"]],
    "shayari":    ["#070b1f", "#283b6b", "#a9c1ff", ["#9db4ff", "#c8b6ff", "#e0e7ff"]],
    "night":      ["#02030a", "#111c38", "#f1f3f8", ["#cfd8ff", "#ffffff", "#9fb3ff"]],
    "tech":       ["#050a18", "#0f2a4d", "#5ab0ff", ["#5ab0ff", "#7cf3ff", "#b18cff"]],
}


def _rgb(h):
    h = h.lstrip("#")
    return np.array([int(h[i:i + 2], 16) for i in (0, 2, 4)], dtype=np.float32)


def art_background(mood, key, w=1080, h=1350, tint=None):
    top, bottom, glow, bokeh = PALETTES.get(mood, PALETTES["lesson"])
    if tint:  # brand colour for the glow and some lights
        glow, bokeh = tint, [tint] + bokeh[:2]
    seed = int(hashlib.sha1(f"{mood}|{key}".encode()).hexdigest()[:12], 16)
    rnd = random.Random(seed)
    rng = np.random.default_rng(seed)

    # 1. sky: vertical gradient with a gentle S-curve and a little horizontal drift
    y = np.linspace(0, 1, h, dtype=np.float32)[:, None]
    x = np.linspace(0, 1, w, dtype=np.float32)[None, :]
    t = np.clip(y ** rnd.uniform(1.1, 1.8) + (x - 0.5) * rnd.uniform(-0.12, 0.12), 0, 1)
    t = t * t * (3 - 2 * t)
    img = _rgb(top) * (1 - t[..., None]) + _rgb(bottom) * t[..., None]

    # 2. glow: a big soft sun/moon, usually in the lower half (text sits on top)
    gx, gy = rnd.uniform(0.25, 0.75) * w, rnd.uniform(0.62, 0.9) * h
    r = rnd.uniform(0.35, 0.6) * w
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    d = np.sqrt((xx - gx) ** 2 + (yy - gy) ** 2) / r
    halo = np.exp(-d ** 2 * 1.6) * rnd.uniform(0.55, 0.8)
    core = np.exp(-(d * 4.2) ** 2) * 0.9
    g = _rgb(glow)
    img = img + (g - img) * halo[..., None] * 0.85
    img = img + (255 - img) * core[..., None] * 0.6

    # 3. light rays from the glow
    ang = np.arctan2(yy - gy, xx - gx)
    rays = sum(np.cos(ang * k + rnd.uniform(0, 6.28)) for k in (7, 11, 17)) / 3
    rays = np.clip(rays, 0, 1) ** 3 * np.exp(-d * 0.9) * rnd.uniform(0.10, 0.2)
    img = img + (g - img) * rays[..., None]

    base = Image.fromarray(np.clip(img, 0, 255).astype(np.uint8), "RGB")

    # 4. bokeh: out-of-focus lights in two depths
    for layer, (count, rmin, rmax, blur, alpha) in enumerate(((45, 8, 26, 3, 120), (14, 30, 80, 10, 70))):
        lay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        dr = ImageDraw.Draw(lay)
        for _ in range(count):
            cx = rnd.gauss(gx, w * 0.35)
            cy = rnd.uniform(0.35, 1.0) * h if layer == 0 else rnd.uniform(0.2, 1.0) * h
            rr = rnd.uniform(rmin, rmax)
            c = tuple(int(v) for v in _rgb(rnd.choice(bokeh)))
            a = int(alpha * rnd.uniform(0.4, 1.0))
            dr.ellipse((cx - rr, cy - rr, cx + rr, cy + rr), fill=c + (a,), outline=c + (min(255, a + 60),), width=2)
        base = Image.alpha_composite(base.convert("RGBA"), lay.filter(ImageFilter.GaussianBlur(blur))).convert("RGB")

    # 5. grain + vignette
    arr = np.asarray(base).astype(np.float32)
    arr += rng.normal(0, 6, (h, w, 1)).astype(np.float32)
    v = np.sqrt(((xx / w) - 0.5) ** 2 + ((yy / h) - 0.55) ** 2)
    arr *= (1 - np.clip(v - 0.3, 0, 1) * 0.9)[..., None]
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB")


