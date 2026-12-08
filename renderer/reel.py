#!/usr/bin/env python3
""""3 बातें" Instagram Reel (~35 s, 1080x1920, 30 fps, H.264 + AAC), fully automatic.

  0–3 s    HOOK: big curiosity line ("ये 3 बातें…") so viewers stop scrolling
  3–30 s   बात 1 · बात 2 · बात 3: three quotes of the slot's category, each on its own background,
           lines rising in one by one, a cross-fade between them
  30–35 s  END: "कौनसी बात सबसे सच्ची लगी? कमेंट करें 1, 2 या 3" + follow

Sound: a copyright-free instrumental synthesised here at 80 BPM (one bar = 3 s): pad + melody + soft
beat, a riser into the first quote, a whoosh at every change and a bell on every line, all from the
same timeline as the picture, so they never drift.
"""
import subprocess
import sys
import wave
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter

sys.path.insert(0, str(Path(__file__).resolve().parent))
import design as A  # noqa: E402

W, H = 1080, 1920
FPS, SR = 30, 48000
BPM = 80
BEAT = 60 / BPM            # 0.75 s
BAR = 4 * BEAT             # 3 s
HOOK = BAR                 # 0–3 s
QUOTE = 3 * BAR            # 9 s per quote
END = 5.0
XF = 0.45                  # cross-fade between sections

MOODS = {  # chord tones (Hz) per bar, melody scale, optional drone
    "morning":    {"chords": [[146.8, 220.0, 293.7, 370.0], [130.8, 196.0, 261.6, 329.6], [164.8, 246.9, 329.6, 415.3], [146.8, 220.0, 293.7, 370.0]], "scale": [587.3, 659.3, 740.0, 880.0, 987.8, 1174.7], "drone": 73.4},
    "night":      {"chords": [[130.8, 196.0, 261.6, 329.6], [110.0, 164.8, 220.0, 261.6], [116.5, 174.6, 233.1, 293.7], [130.8, 196.0, 261.6, 329.6]], "scale": [523.3, 587.3, 659.3, 784.0, 880.0, 1046.5], "drone": 65.4},
    "motivation": {"chords": [[130.8, 261.6, 329.6, 392.0], [196.0, 293.7, 392.0, 493.9], [220.0, 261.6, 329.6, 440.0], [174.6, 261.6, 349.2, 440.0]], "scale": [523.3, 587.3, 659.3, 784.0, 880.0, 1046.5], "drone": 0},
    "lesson":     {"chords": [[110.0, 220.0, 261.6, 329.6], [174.6, 261.6, 349.2, 440.0], [130.8, 261.6, 329.6, 392.0], [196.0, 246.9, 293.7, 392.0]], "scale": [440.0, 523.3, 587.3, 659.3, 784.0, 880.0], "drone": 0},
    "family":     {"chords": [[196.0, 246.9, 293.7, 392.0], [130.8, 261.6, 329.6, 392.0], [146.8, 293.7, 370.0, 440.0], [196.0, 246.9, 293.7, 392.0]], "scale": [587.3, 659.3, 784.0, 880.0, 987.8, 1174.7], "drone": 0},
    "shayari":    {"chords": [[146.8, 220.0, 293.7, 349.2], [116.5, 233.1, 293.7, 349.2], [130.8, 196.0, 261.6, 329.6], [110.0, 220.0, 277.2, 329.6]], "scale": [587.3, 698.5, 784.0, 880.0, 1046.5, 1174.7], "drone": 0},
}


# ------------------------------------------------------------------ timeline

def build_timeline(n_lines):
    """Section starts and the exact time each text line appears (lines land on beats)."""
    sections = [("hook", 0.0, HOOK)]
    t = HOOK
    for k in range(len(n_lines)):
        sections.append((f"q{k}", t, t + QUOTE))
        t += QUOTE
    sections.append(("end", t, t + END))
    line_times = {}
    line_times["hook"] = [0.15 + i * BEAT for i in range(3)]
    for k, n in enumerate(n_lines):
        start = HOOK + k * QUOTE
        line_times[f"q{k}"] = [start + BEAT * (1 + 2 * i) for i in range(n + 1)]  # +1: the "बात k" pill
    end0 = sections[-1][1]
    line_times["end"] = [end0 + 0.3, end0 + 0.3 + BEAT, end0 + 0.3 + 2 * BEAT, end0 + 0.3 + 3 * BEAT]
    return sections, line_times, t + END


# ------------------------------------------------------------------ sound

def tone(t, f, harmonics=((1, 1.0),)):
    return sum(a * np.sin(2 * np.pi * f * m * t) for m, a in harmonics)


def synth(mood_name, sections, line_times, dur, path, seed=7):
    n = int(SR * dur)
    t = np.arange(n) / SR
    mood = MOODS.get(mood_name, MOODS["lesson"])
    rng = np.random.default_rng(seed)
    out = np.zeros(n)
    bars = int(np.ceil(dur / BAR))
    # pad: one chord per bar, soft attack, chorus
    for b in range(bars):
        chord = mood["chords"][b % 4]
        s0, s1 = int(b * BAR * SR), min(n, int((b + 1) * BAR * SR + 1.0 * SR))
        tt = t[s0:s1] - b * BAR
        env = np.minimum(1, tt / 0.6) * np.exp(-np.maximum(0, tt - BAR) * 3)
        for f in chord:
            for det in (-0.5, 0.5):
                out[s0:s1] += 0.032 * env * np.sin(2 * np.pi * (f + det) * tt)
    if mood["drone"]:
        d = mood["drone"]
        out += 0.04 * (np.sin(2 * np.pi * d * t) + 0.5 * np.sin(2 * np.pi * d * 1.5 * t) + 0.3 * np.sin(2 * np.pi * d * 2 * t))
    q0, q1 = HOOK, sections[-1][1]  # groove + melody only under the quotes
    # soft beat: low thump on beats 1 and 3, shaker on 8ths
    b = q0
    while b < q1 - 0.01:
        k = int(round((b - q0) / BEAT))
        s0 = int(b * SR)
        tt = t[s0:min(n, s0 + int(0.4 * SR))] - b
        if k % 4 in (0, 2):
            f = 70 * np.exp(-tt * 18) + 45
            out[s0:s0 + len(tt)] += 0.22 * np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-tt * 9)
        for half in (0, BEAT / 2):
            h0 = int((b + half) * SR)
            hl = min(n - h0, int(0.06 * SR))
            if hl > 0:
                out[h0:h0 + hl] += 0.018 * rng.standard_normal(hl) * np.exp(-np.arange(hl) / SR * 60)
        b += BEAT
    # flute-like melody: a seeded pentatonic phrase, one note per beat, resting on some beats
    sc = mood["scale"]
    b, prev = q0, 2
    while b < q1 - BEAT:
        if rng.random() < 0.72:
            prev = int(np.clip(prev + rng.choice([-2, -1, 1, 2, 0]), 0, len(sc) - 1))
            f = sc[prev]
            s0, s1 = int(b * SR), min(n, int((b + BEAT * 1.6) * SR))
            tt = t[s0:s1] - b
            vib = 1 + 0.006 * np.sin(2 * np.pi * 5.2 * tt) * np.minimum(1, tt / 0.25)
            env = np.minimum(1, tt / 0.07) * np.exp(-tt * 1.6)
            out[s0:s1] += 0.045 * env * (np.sin(2 * np.pi * f * vib * tt) + 0.25 * np.sin(4 * np.pi * f * vib * tt))
        b += BEAT
    # bells on every line
    for key, times in line_times.items():
        for i, lt in enumerate(times):
            f = sc[(i + 2) % len(sc)]
            s0 = int(lt * SR)
            tt = t[s0:min(n, s0 + int(2.5 * SR))] - lt
            out[s0:s0 + len(tt)] += 0.09 * tone(tt, f, ((1, 1), (2.76, 0.35), (5.4, 0.15))) * np.exp(-tt * 3) * np.minimum(1, tt / 0.004)
    # riser into the first quote, whoosh at every section change
    for name, s, e in sections[1:]:
        w0, w1 = int((s - 0.6) * SR), int((s + 0.35) * SR)
        tt = np.arange(w1 - w0) / SR
        noise = rng.standard_normal(w1 - w0)
        noise = np.convolve(noise, np.ones(8) / 8, mode="same")
        env = np.sin(np.pi * np.clip(tt / 0.95, 0, 1)) ** 2
        out[w0:w1] += (0.10 if name == "q0" else 0.06) * noise * env
    # room reverb
    for dl, g in ((0.113, 0.28), (0.171, 0.22), (0.233, 0.15)):
        k = int(dl * SR)
        for _ in range(3):
            out[k:] += g * out[:-k]
            g *= 0.5
    out *= np.minimum(1, t / 0.3) * np.minimum(1, (dur - t) / 2.0)
    out /= max(1e-9, np.max(np.abs(out))) / 0.6
    pcm = (np.clip(out, -1, 1) * 32767).astype(np.int16)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(np.repeat(pcm[:, None], 2, axis=1).tobytes())


# ------------------------------------------------------------------ picture helpers

def cover_to(img, w, h):
    img = img.convert("RGB")
    s = max(w / img.width, h / img.height)
    img = img.resize((round(img.width * s), round(img.height * s)), Image.LANCZOS)
    l, t = (img.width - w) // 2, (img.height - h) // 2
    return img.crop((l, t, l + w, t + h))


def line_tile(segs, f, hl_color):
    lh = int(f.size * 1.5)
    tile = Image.new("RGBA", (W, lh + 20), (0, 0, 0, 0))
    return A.draw_text_block(tile, [segs], f, lh, int(f.size * 1.05), hl_color)


def pill_tile(label, color, size=40):
    f = A.font(A.BODY_FONT, size)
    d = ImageDraw.Draw(Image.new("RGBA", (10, 10)))
    tw = d.textlength(label, font=f)
    tile = Image.new("RGBA", (W, size * 2), (0, 0, 0, 0))
    td = ImageDraw.Draw(tile)
    x0, x1 = W / 2 - tw / 2 - 34, W / 2 + tw / 2 + 34
    td.rounded_rectangle((x0, 6, x1, 6 + size * 1.6), radius=size, fill=A.hex_rgb(color) + (240,))
    td.text((W / 2, 6 + size * 0.8), label, font=f, fill=(25, 15, 8, 255), anchor="mm")
    return tile


def band(y0, y1, strength=140):
    y = np.arange(H, dtype=np.float32)
    mid, half = (y0 + y1) / 2, (y1 - y0) / 2 + 150
    a = strength * np.clip(1 - (np.abs(y - mid) - (half - 230)) / 230, 0, 1)
    a += np.where(y > 1600, 120 * ((y - 1600) / (H - 1600)) ** 2, 0)
    alpha = Image.fromarray(np.repeat(np.clip(a, 0, 255).astype(np.uint8)[:, None], W, axis=1), "L")
    s = Image.new("RGBA", (W, H), (0, 0, 0, 255))
    s.putalpha(alpha)
    return s


def fit_lines(d, text, max_size=86, min_size=62):
    given = A.parse(text)
    for size in range(max_size, min_size - 1, -2):
        f = A.font(A.BODY_FONT, size)
        if all(A.line_width(d, ln, f) <= W - 130 for ln in given):
            return f, given, int(size * 1.42)
    f = A.font(A.BODY_FONT, min_size + 4)
    out = []
    for ln in given:
        cur = []
        for seg in ln:
            if cur and cur[-1][2] and A.line_width(d, cur + [seg], f) > W - 130:
                cur[-1] = (cur[-1][0], cur[-1][1], False)
                out.append(cur)
                cur = []
            cur.append(seg)
        out.append(cur)
    return f, out, int((min_size + 4) * 1.42)


class Section:
    """One part of the reel: a zooming background, a darkening band and text tiles that fade in."""

    def __init__(self, bg, start, end, tiles, times, band_img, zoom=0.08, dim=0.0):
        self.big = cover_to(bg, int(W * 1.12), int(H * 1.12))
        if dim:
            self.big = ImageEnhance.Brightness(self.big.filter(ImageFilter.GaussianBlur(6))).enhance(1 - dim)
        self.start, self.end, self.tiles, self.times, self.band, self.zoom = start, end, tiles, times, band_img, zoom

    def frame(self, t):
        u = (t - self.start) / max(0.001, self.end - self.start)
        z = 1.0 + self.zoom * u
        bw, bh = self.big.size
        cw, ch = W * 1.0 / z, H * 1.0 / z
        cx, cy = bw / 2, bh / 2 - 25 * u
        img = self.big.crop((int(cx - cw / 2), int(cy - ch / 2), int(cx + cw / 2), int(cy + ch / 2))).resize((W, H), Image.BILINEAR).convert("RGBA")
        img = Image.alpha_composite(img, self.band)
        for (tile, ty), t0 in zip(self.tiles, self.times):
            p = (t - t0) / 0.45
            if p <= 0:
                continue
            e = 1 - (1 - min(1.0, p)) ** 3
            layer = tile
            if p < 1:
                layer = tile.copy()
                layer.putalpha(tile.getchannel("A").point(lambda v, k=e: int(v * k)))
            img.alpha_composite(layer, (0, int(ty + 30 * (1 - e))))
        return img


# ------------------------------------------------------------------ the reel

def make_reel(items, out_path, *, hook, end, follow, color, mood="lesson", watermark="", hint="", seed=7):
    """items: [(text, background PIL image), ...] (normally 3).
    hook: 2-3 short lines shown first; end: 1-3 lines (question asking for comments); follow: pill text.
    Returns the cover frame time in ms."""
    d = ImageDraw.Draw(Image.new("RGBA", (W, H)))
    hl = color

    layouts = [fit_lines(d, text) for text, _ in items]
    sections, line_times, dur = build_timeline([len(ls) for _, ls, _ in layouts])
    secs = []

    # HOOK
    hook_lines = [ln for x in hook for ln in A.parse(x)][:3]
    hf = A.font(A.BODY_FONT, 100)
    while hf.size > 60 and any(A.line_width(d, ln, hf) > W - 120 for ln in hook_lines):
        hf = A.font(A.BODY_FONT, hf.size - 6)
    step = int(hf.size * 1.4)
    y0 = 860 - step * len(hook_lines) // 2
    tiles = [(line_tile(ln, hf, hl), y0 + i * step) for i, ln in enumerate(hook_lines)]
    times = line_times["hook"][:len(hook_lines)]
    if hint:
        tiles.append((line_tile(A.parse(hint)[0], A.font(A.BODY_FONT, 44), hl), y0 + len(hook_lines) * step + 40))
        times = times + [times[-1] + 0.6]
    secs.append(Section(items[0][1], 0, HOOK + XF, tiles, times, band(y0 - 60, y0 + step * len(hook_lines) + 140, 175), zoom=0.14))

    # QUOTES
    for k, ((text, bg), (f, lines, lh)) in enumerate(zip(items, layouts)):
        _, s, e = sections[1 + k]
        block = 110 + lh * len(lines)
        y0 = max(340, 860 - block // 2)
        tiles = [(pill_tile(f"{k + 1} / {len(items)}", hl), y0)]
        y = y0 + 110
        for ln in lines:
            tiles.append((line_tile(ln, f, hl), y))
            y += lh
        wm = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        if watermark:
            wd = ImageDraw.Draw(wm)
            wf = A.font(A.MARK_FONT, 40)
            wd.text((W / 2 + 2, y + 72), watermark, font=wf, fill=(0, 0, 0, 150), anchor="ms")
            wd.text((W / 2, y + 70), watermark, font=wf, fill=(255, 255, 255, 230), anchor="ms")
        bnd = Image.alpha_composite(band(y0, y + 70), wm)
        secs.append(Section(bg, s, e + XF, tiles, line_times[f"q{k}"], bnd))

    # END
    _, s, e = sections[-1]
    ef = A.font(A.BODY_FONT, 70)
    end_lines = [ln for x in end for ln in A.parse(x)][:3]
    while ef.size > 46 and any(A.line_width(d, ln, ef) > W - 120 for ln in end_lines):
        ef = A.font(A.BODY_FONT, ef.size - 4)
    tiles = [(line_tile(ln, ef, hl), 560 + i * int(ef.size * 1.45)) for i, ln in enumerate(end_lines)]
    y_end = 560 + len(end_lines) * int(ef.size * 1.45)
    tiles.append((pill_tile(follow, hl, 42), y_end + 80))
    etimes = line_times["end"][:len(end_lines)] + [line_times["end"][-1]]
    secs.append(Section(items[-1][1], s, e, tiles, etimes, band(540, y_end + 200, 150), zoom=0.04, dim=0.35))

    out_path = Path(out_path)
    wav = out_path.with_suffix(".wav")
    synth(mood, sections, line_times, dur, wav, seed)

    ff = subprocess.Popen([
        "ffmpeg", "-y", "-loglevel", "error",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
        "-i", str(wav),
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p", "-profile:v", "high",
        "-c:a", "aac", "-b:a", "128k", "-ar", str(SR),
        "-movflags", "+faststart", "-shortest", str(out_path),
    ], stdin=subprocess.PIPE)
    for fi in range(int(dur * FPS)):
        t = fi / FPS
        live = [sc for sc in secs if sc.start - 0.001 <= t < sc.end]
        cur = live[-1]
        img = cur.frame(t)
        if len(live) > 1 and t < cur.start + XF:  # cross-fade from the previous section
            img = Image.blend(live[-2].frame(t), img, (t - cur.start) / XF)
        ff.stdin.write(img.convert("RGB").tobytes())
    ff.stdin.close()
    if ff.wait() != 0:
        raise SystemExit("ffmpeg failed to encode the reel")
    wav.unlink(missing_ok=True)
    return 2200  # cover: the hook, fully on screen — the most clickable frame in the profile grid
