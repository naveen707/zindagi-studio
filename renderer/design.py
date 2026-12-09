"""Picture side of a post: backgrounds, text layout (Devanagari + Latin) and the 4:5 image."""
import hashlib
import io
import os
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont

HERE = Path(__file__).resolve().parent
FONTS = HERE / "fonts"
LIBRARY = HERE / "backgrounds"
W, H = 1080, 1350
BODY_FONT = "Mukta-ExtraBold.ttf"     # Devanagari + Latin
MARK_FONT = "RozhaOne-Regular.ttf"
MOODS = ["morning", "motivation", "lesson", "family", "shayari", "night"]
NEGATIVE = ("vibrant cinematic digital painting, rich vivid colors, beautiful glowing light, highly detailed, sharp focus, "
            "full-bleed edge-to-edge scene, no frame, no border, main subject in the lower half, "
            "clean uncluttered sky or wall in the upper third, no text, no letters, no words, no watermark")


def font(name, size):
    return ImageFont.truetype(str(FONTS / name), size, layout_engine=ImageFont.Layout.RAQM)


def hex_rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def cover(img, w=W, h=H):
    img = img.convert("RGB")
    s = max(w / img.width, h / img.height)
    img = img.resize((round(img.width * s), round(img.height * s)), Image.LANCZOS)
    l, t = (img.width - w) // 2, (img.height - h) // 2
    return img.crop((l, t, l + w, t + h))


# ------------------------------------------------------------------ backgrounds

def http_get(url, headers=None, timeout=120):
    req = urllib.request.Request(url, headers={"User-Agent": "zindagi-studio/1.0", **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def bg_ai(prompt, seed, attempts=2, wait=15):
    """AI image made for exactly this post (free Pollinations; often busy, so it may return None)."""
    full = urllib.parse.quote(f"{prompt}, {NEGATIVE}")
    q = f"width={W}&height={H + 140}&seed={seed}&nologo=true&model=flux"
    key = os.environ.get("POLLINATIONS_KEY", "").strip()
    tries = [("ai-key", f"https://gen.pollinations.ai/image/{full}?{q}", {"Authorization": f"Bearer {key}"})] if key else []
    tries.append(("ai", f"https://image.pollinations.ai/prompt/{full}?{q}", {}))
    for name, url, headers in tries:
        for i in range(attempts):
            try:
                img = Image.open(io.BytesIO(http_get(url, headers)))
                img.load()
                if img.width < 512:
                    raise ValueError("image too small")
                w, h = img.size  # trim edges and the bottom strip where the free tier stamps its logo
                return cover(img.convert("RGB").crop((int(w * .04), int(h * .03), int(w * .96), int(h * .90)))), name
            except Exception as e:  # noqa: BLE001
                print(f"  {name} attempt {i + 1} failed: {str(e)[:120]}", file=sys.stderr)
                if getattr(e, "code", None) in (401, 402, 403):
                    break
                time.sleep(wait * (i + 1))
    return None, None


def bg_library(mood, key):
    """A ready-made background of the same mood, chosen by the text so it varies."""
    mood = mood if mood in MOODS else "lesson"
    files = sorted((LIBRARY / mood).glob("*.jpg")) or sorted(LIBRARY.glob("*/*.jpg"))
    if not files:
        return None, None
    p = files[int(hashlib.sha1(key.encode()).hexdigest(), 16) % len(files)]
    return cover(Image.open(p)), f"library:{mood}/{p.name}"


def bg_gradient(color):
    r, g, b = hex_rgb(color)
    a = (int(r * .18), int(g * .18), int(b * .18))
    c = (int(r * .45), int(g * .45), int(b * .45))
    grad = Image.linear_gradient("L").resize((W, H))
    return Image.composite(Image.new("RGB", (W, H), c), Image.new("RGB", (W, H), a), grad), "gradient"


def bg_pixabay(prompt, seed):
    """Real stock photo from Pixabay (free key in the PIXABAY_API_KEY secret)."""
    import json
    import random
    key = os.environ.get("PIXABAY_API_KEY", "").strip()
    if not key or not prompt:
        return None, None
    words = [w for w in "".join(c if c.isalpha() or c == " " else " " for c in prompt.lower()).split()
             if len(w) > 3 and w not in {"with", "from", "that", "this", "their", "into", "cinematic", "warm", "emotional",
                                          "setting", "faces", "turned", "away", "silhouettes", "silhouette", "indian", "scene"}]
    for q in (" ".join(words[:4]), " ".join(words[:2]), words[0] if words else ""):
        if not q:
            continue
        try:
            res = json.loads(http_get("https://pixabay.com/api/?" + urllib.parse.urlencode(
                {"key": key, "q": q[:100], "image_type": "photo", "orientation": "vertical", "safesearch": "true",
                 "per_page": 20, "min_width": 800, "order": "popular"}), timeout=30))
            hits = res.get("hits") or []
            if hits:
                ph = random.Random(seed).choice(hits[:10])
                return cover(Image.open(io.BytesIO(http_get(ph["largeImageURL"], timeout=60)))), f"pixabay:{ph['id']}"
        except Exception as e:  # noqa: BLE001
            print(f"  pixabay failed: {str(e)[:100]}", file=sys.stderr)
    return None, None


def background(prompt, mood, key, seed, color, use_ai=False, attempts=2, online=True):
    """No AI images by default (Instagram labels them "AI info"): stock photo, else drawn by code.
    AI sources are used only when BG_ORDER is set to include them on purpose."""
    import art
    order = [x.strip() for x in (os.environ.get("BG_ORDER") or "pixabay,art").split(",") if x.strip()]
    for source in order:
        bg, src = None, None
        if source == "art":
            bg, src = art.art_background(mood, key, W, H), "art"
        elif source == "pixabay" and online:
            bg, src = bg_pixabay(prompt, seed)
        elif source == "ai" and online:
            bg, src = bg_ai(prompt, seed, attempts)
        elif source == "library":
            bg, src = bg_library(mood, key)
        if bg is not None:
            return bg, src
    return art.art_background(mood, key, W, H), "art"


# ------------------------------------------------------------------ text layout

def parse(text):
    """'a *b c* d' -> lines of [(segment, highlighted, space_after)]; '*' may sit mid-word."""
    lines, on = [], False
    for raw in text.split("\n"):
        segs = []
        words = raw.split()
        for wi, w in enumerate(words):
            parts = w.split("*")
            for pi, part in enumerate(parts):
                if pi > 0:
                    on = not on
                if part:
                    segs.append([part, on, False])
            if segs:
                segs[-1][2] = wi < len(words) - 1
        lines.append([tuple(x) for x in segs])
    return [ln for ln in lines if ln]


def line_text(segs):
    return "".join(t + (" " if sp else "") for t, _, sp in segs)


def line_width(d, segs, f):
    return d.textlength(line_text(segs), font=f)


def wrap(d, lines, f, max_w):
    out = []
    for ln in lines:
        cur = []
        for seg in ln:
            if cur and cur[-1][2] and line_width(d, cur + [seg], f) > max_w:
                cur[-1] = (cur[-1][0], cur[-1][1], False)
                out.append(cur)
                cur = []
            cur.append(seg)
        if cur:
            out.append(cur)
    return out


def layout(d, text, max_w, max_h, big=78, small=40):
    lines = parse(text)
    for size in range(big, small - 1, -2):
        f = font(BODY_FONT, size)
        lh = int(size * 1.38)
        if all(line_width(d, ln, f) <= max_w for ln in lines) and lh * len(lines) <= max_h:
            return f, lines, lh
    f = font(BODY_FONT, small)
    return f, wrap(d, lines, f, max_w), int(small * 1.38)


def draw_text_block(base, lines, f, lh, top, hl_color, width=W):
    """Centered lines with a soft shadow; highlighted words in hl_color."""
    shadow = Image.new("RGBA", base.size, (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    fg = Image.new("RGBA", base.size, (0, 0, 0, 0))
    fd = ImageDraw.Draw(fg)
    space = fd.textlength(" ", font=f)
    y = top
    for ln in lines:
        x = (width - line_width(fd, ln, f)) / 2
        for word, hl, sp in ln:
            col = hex_rgb(hl_color) if hl else (255, 255, 255)
            sd.text((x + 3, y + 4), word, font=f, fill=(0, 0, 0, 230), anchor="ls")
            fd.text((x, y), word, font=f, fill=col + (255,), anchor="ls")
            x += fd.textlength(word, font=f) + (space if sp else 0)
        y += lh
    shadow = shadow.filter(ImageFilter.GaussianBlur(6))
    return Image.alpha_composite(Image.alpha_composite(base, shadow), fg)


def compose(bg, text, color, watermark, header=None):
    """The 4:5 feed image: background, dark scrim at the top, text, watermark."""
    img = ImageEnhance.Contrast(ImageEnhance.Color(bg).enhance(1.15)).enhance(1.05).convert("RGBA")
    scrim = Image.new("L", (1, H))
    for y in range(H):
        if y < 760:
            a = 155 - int(60 * (y / 760))
        elif y < 980:
            a = int(95 * (1 - (y - 760) / 220))
        else:
            a = int(95 * ((y - 980) / (H - 980)) ** 2)
        scrim.putpixel((0, y), max(0, a))
    img = Image.alpha_composite(img, Image.merge("RGBA", [Image.new("L", (W, H), 0)] * 3 + [scrim.resize((W, H))]))
    d = ImageDraw.Draw(img)
    top = 150
    if header:
        hf = font(MARK_FONT, 60)
        img = draw_text_block(img, [[(header, True, False)]], hf, 80, 170, color)
        top = 260
    f, lines, lh = layout(d, text, W - 160, 760 - top)
    img = draw_text_block(img, lines, f, lh, top + f.size, color)
    if watermark:
        wf = font(MARK_FONT, 34)
        wd = ImageDraw.Draw(img)
        wd.text((W - 48 + 2, H - 52 + 2), watermark, font=wf, fill=(0, 0, 0, 160), anchor="rs")
        wd.text((W - 48, H - 52), watermark, font=wf, fill=(255, 255, 255, 235), anchor="rs")
    return img.convert("RGB")
