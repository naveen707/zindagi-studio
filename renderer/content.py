"""Words side of a post: language rules, AI writing (Google Gemini, free tier), checks, captions."""
import difflib
import json
import os
import random
import re
import sys
import time
import urllib.error
import urllib.request

MOODS = ["morning", "motivation", "lesson", "family", "shayari", "night", "tech"]

LANG = {
    "hi": {
        "name": "Hindi in Devanagari script (everyday Hindi; Urdu-origin words are fine)", "script": "deva", "max_line": 36,
        "hint": "अंत तक ज़रूर देखें", "hook": ["ये *3 बातें*", "ज़रूर पढ़ें"],
        "end": ["कौनसी बात सबसे", "*सच्ची* लगी?", "कमेंट करें *1, 2 या 3*"],
        "cta": "पसंद आए तो अपनों के साथ शेयर करें और @{u} को फ़ॉलो करें 🙏",
        "reel_cta": "कौनसी बात सबसे सच्ची लगी? कमेंट में 1, 2 या 3 लिखिए 👇",
    },
    "mr": {
        "name": "Marathi in Devanagari script", "script": "deva", "max_line": 36,
        "hint": "शेवटपर्यंत नक्की पहा", "hook": ["या *3 गोष्टी*", "नक्की वाचा"],
        "end": ["कोणती गोष्ट", "*सर्वात खरी* वाटली?", "कमेंट करा *1, 2 किंवा 3*"],
        "cta": "आवडलं तर शेअर करा आणि @{u} ला फॉलो करा 🙏",
        "reel_cta": "कोणती गोष्ट सर्वात खरी वाटली? कमेंटमध्ये 1, 2 किंवा 3 लिहा 👇",
    },
    "en": {
        "name": "simple, natural English", "script": "latin", "max_line": 40,
        "hint": "Watch till the end", "hook": ["*3 things*", "worth remembering"],
        "end": ["Which one", "hit you the *hardest*?", "Comment *1, 2 or 3*"],
        "cta": "Share this with someone who needs it and follow @{u} ✨",
        "reel_cta": "Which one hit you the hardest? Comment 1, 2 or 3 👇",
    },
    "hinglish": {
        "name": "Hinglish: Hindi written in English (Latin) letters, the way people text in India", "script": "latin", "max_line": 40,
        "hint": "End tak zaroor dekhna", "hook": ["Ye *3 baatein*", "zaroor padhna"],
        "end": ["Kaunsi baat", "sabse *sachchi* lagi?", "Comment karo *1, 2 ya 3*"],
        "cta": "Pasand aaye to share karo aur @{u} ko follow karo 🙏",
        "reel_cta": "Kaunsi baat sabse sachchi lagi? Comment mein 1, 2 ya 3 likho 👇",
    },
}

STYLE_RULE = {
    "quote": "a short, original quote or shayari (2–4 short lines) that touches the heart",
    "tip": "one practical, specific tip or fact (2–4 short lines), easy to act on",
    "question": "a short, relatable thought that ends with a question inviting comments (2–4 short lines)",
}


# ------------------------------------------------------------------ checks

def norm(text):
    t = text.lower().replace("़", "")
    return "".join(ch for ch in t if ch.isalnum() and ch not in "।॥")


def clean(t):
    t = str(t).strip().strip('"').replace("\\n", "\n").replace("\r", "")
    t = re.sub(r"[ \t]+", " ", t)
    lines = [ln.strip() for ln in t.split("\n") if ln.strip()]
    t = "\n".join(lines).replace("**", "*")
    lines = t.split("\n")
    while len(lines) > 2 and len(lines[-1].split()) <= 2 and "*" not in lines[-1] \
            and len((lines[-2] + " " + lines[-1]).replace("*", "")) <= 40:
        lines[-2:] = [lines[-2] + " " + lines[-1]]
    return "\n".join(lines)


def script_ok(text, script):
    letters = [ch for ch in text if ch.isalpha()]
    if not letters:
        return False
    if script == "deva":
        return not re.search(r"[A-Za-z]", text) and sum("ऀ" <= c <= "ॿ" for c in letters) / len(letters) >= .97
    return not re.search(r"[ऀ-ॿ]", text) and sum(c.isascii() for c in letters) / len(letters) >= .97


def check_text(t, lang, max_lines=4):
    cfg = LANG[lang]
    if re.search(r"[@#]|https?:|www\.", t):
        return "link/hashtag"
    if not script_ok(t.replace("*", ""), cfg["script"]):
        return "wrong script"
    lines = t.split("\n")
    if not 1 <= len(lines) <= max_lines:
        return f"{len(lines)} lines"
    if any(len(ln.replace("*", "")) > cfg["max_line"] for ln in lines):
        return "line too long"
    plain = t.replace("*", "").replace("\n", " ")
    if not 15 <= len(plain) <= 200:
        return f"length {len(plain)}"
    if t.count("*") not in (2, 4) or any(ln.count("*") % 2 for ln in lines):
        return "highlight"
    if any(len(s) > 24 or not s.strip() for s in re.findall(r"\*([^*]*)\*", t)):
        return "bad highlight"
    return None


def similar(n, pool):
    for old in pool:
        if n == old:
            return True
        if abs(len(n) - len(old)) < 25:
            sm = difflib.SequenceMatcher(None, n, old, autojunk=False)
            if sm.real_quick_ratio() >= .72 and sm.quick_ratio() >= .72 and sm.ratio() >= .72:
                return True
    return False


# ------------------------------------------------------------------ Gemini

def _post(url, body, headers, timeout=100):
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json", **headers})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode())


_MODELS = None


def gemini_models(key):
    global _MODELS
    if _MODELS is not None:
        return _MODELS
    wanted = [m.strip() for m in (os.environ.get("GEMINI_MODEL") or "gemini-flash-lite-latest,gemini-flash-latest").split(",") if m.strip()]
    try:
        req = urllib.request.Request("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200", headers={"x-goog-api-key": key})
        with urllib.request.urlopen(req, timeout=60) as r:
            listed = json.loads(r.read().decode())["models"]
        names = [m["name"].split("/", 1)[1] for m in listed
                 if "generateContent" in m.get("supportedGenerationMethods", [])
                 and "flash" in m["name"] and not re.search(r"image|tts|audio|live|thinking|robotics|computer", m["name"])]
        names.sort(key=lambda n: ("lite" not in n, [-int(x) for x in re.findall(r"\d+", n)]))
        wanted += [n for n in names if n not in wanted][:3]
    except Exception as e:  # noqa: BLE001
        print(f"  gemini model list failed: {str(e)[:120]}", file=sys.stderr)
    _MODELS = wanted
    return wanted


def ask(prompt):
    """JSON answer from Gemini, or None."""
    key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not key:
        print("  GEMINI_API_KEY is not set", file=sys.stderr)
        return None
    for m in gemini_models(key):
        for attempt in range(2):
            try:
                r = _post(f"https://generativelanguage.googleapis.com/v1beta/models/{m}:generateContent",
                          {"contents": [{"parts": [{"text": prompt}]}],
                           "generationConfig": {"temperature": 0.9, "responseMimeType": "application/json"}},
                          {"x-goog-api-key": key})
                raw = "".join(p.get("text", "") for p in r["candidates"][0]["content"]["parts"])
                mt = re.search(r"\{.*\}|\[.*\]", raw, re.S)
                return json.loads(mt.group(0)), f"gemini:{m}"
            except urllib.error.HTTPError as e:
                print(f"  gemini {m}: HTTP {e.code}", file=sys.stderr)
                if e.code not in (429, 500, 503):
                    break
                time.sleep(20)
            except Exception as e:  # noqa: BLE001
                print(f"  gemini {m}: {str(e)[:120]}", file=sys.stderr)
                break
    return None


def brief(s, topic):
    lang = LANG[s["language"]]
    parts = [
        f"Instagram page: {s.get('about') or 'general'}",
        f"Audience: {s['audience']}" if s.get("audience") else "",
        f"Topic for this post: {topic or 'anything that fits the page'}",
        f"Tone: {s.get('tone', 'emotional')}",
        f"Language: {lang['name']}",
        f"Never write about: {s['avoid']}" if s.get("avoid") else "",
    ]
    return "\n".join(p for p in parts if p)


def write_batch(s, topic, n, examples):
    """Ask for n new texts. Returns (list of {t,p,mood}, hashtags, source) or (None, [], None)."""
    lang = LANG[s["language"]]
    ex = "\n".join(json.dumps({"t": e}, ensure_ascii=False) for e in examples[:4])
    prompt = f"""You write posts for an Instagram page.

{brief(s, topic)}

Write {n} brand-new, original posts. Each post is {STYLE_RULE.get(s.get('style'), STYLE_RULE['quote'])}.
Rules:
- Language: {lang['name']} only. No emojis, hashtags, @names, links or people's names.
- 2 to 4 short lines separated by "\\n"; every line under {lang['max_line'] - 6} characters. Break lines by meaning.
- Put the 1–3 most powerful words between *stars*, like *this* — exactly one place.
- Each post says something different; complete, natural, grammatically correct. Original wording — never copy famous lines, songs or books.
- Respectful and positive: no insults to any religion, caste, gender or person; no politics; nothing vulgar.
- "p": an English scene description (12–30 words) for an AI background image that matches the post: cinematic, warm, emotional,
  Indian setting where it fits; no text, letters, logos or famous people; faces turned away or silhouettes.
- "mood": one of {", ".join(MOODS)} (closest feeling of the post).
Also give "hashtags": 10 relevant, popular hashtags (without spaces) for this topic and language.
{("Earlier posts (for style only, do not repeat):" + chr(10) + ex) if ex else ""}

Reply with JSON only: {{"posts": [{{"t": "...", "p": "...", "mood": "..."}}], "hashtags": ["#..."]}}"""
    got = ask(prompt)
    if not got:
        return None, [], None
    data, src = got
    posts = data.get("posts") if isinstance(data, dict) else data
    tags = data.get("hashtags", []) if isinstance(data, dict) else []
    return [x for x in (posts or []) if isinstance(x, dict)], [t for t in tags if isinstance(t, str)], src


def write_hook(s, topic, texts):
    """Hook (2-3 lines) + end question for a 3-part reel. Falls back to fixed lines per language."""
    lang = LANG[s["language"]]
    joined = "\n---\n".join(t.replace("*", "") for t in texts)
    prompt = f"""Three short posts will be shown one after another in an Instagram Reel.

{brief(s, topic)}

The posts:
{joined}

Write:
- "hook": 2 or 3 very short lines (each under 22 characters) shown in the first 3 seconds, that make people stop scrolling
  and wait for all 3 (curiosity, e.g. that the last one is the best). Mention the number 3. Put 1–2 key words in *stars*.
- "end": 2 or 3 short lines (each under 26 characters): a question asking which one (1, 2 or 3) they liked most, to comment. 1–2 words in *stars*.
Language: {lang['name']} only, no emojis or hashtags.
Reply with JSON only: {{"hook": ["..."], "end": ["..."]}}"""
    got = ask(prompt)
    hook, end = lang["hook"], lang["end"]
    if got and isinstance(got[0], dict):
        h = [clean(x) for x in got[0].get("hook", []) if isinstance(x, str)][:3]
        e = [clean(x) for x in got[0].get("end", []) if isinstance(x, str)][:3]
        ok = lambda xs, mx: 2 <= len(xs) <= 3 and all(script_ok(x.replace("*", ""), lang["script"]) and len(x.replace("*", "")) <= mx
                                                      and x.count("*") % 2 == 0 and not re.search(r"[@#]", x) for x in xs)
        if ok(h, 26):
            hook = h
        if ok(e, 30):
            end = e
    return hook, end


# ------------------------------------------------------------------ captions

def hashtags(s, ai_tags, extra=()):
    seen, out = set(), []
    for t in (s.get("brand", {}).get("hashtags", "") or "").replace(",", " ").split() + list(ai_tags) + list(extra):
        t = "#" + re.sub(r"[^\wऀ-ॿ]", "", t.lstrip("#"))
        if len(t) > 2 and t.lower() not in seen:
            seen.add(t.lower())
            out.append(t)
    return " ".join(out[:15])


def caption_image(s, username, text, ai_tags):
    lang = LANG[s["language"]]
    cta = s.get("brand", {}).get("cta") or lang["cta"].format(u=username)
    plain = text.replace("*", "").replace("\n", " ")
    return f"{plain}\n\n{cta}\n\n{hashtags(s, ai_tags)}".strip()


def caption_reel(s, username, hook, texts, ai_tags):
    lang = LANG[s["language"]]
    cta = s.get("brand", {}).get("cta") or lang["cta"].format(u=username)
    head = " ".join(x.replace("*", "") for x in hook)
    body = "\n\n".join(f"{i + 1}. " + t.replace("*", "").replace("\n", " ") for i, t in enumerate(texts))
    return f"{head}\n\n{body}\n\n{lang['reel_cta']}\n{cta}\n\n{hashtags(s, ai_tags, ['#reels'])}".strip()


def pick_mood(s, topic, text=""):
    """Background library mood when the AI did not say."""
    t = f"{topic} {s.get('tone', '')} {s.get('about', '')}".lower()
    for words, mood in ((("tech", "design", "saas", "software", "startup", "ui", "ux", "ai tool", "developer", "product"), "tech"),
                        (("morning", "subah", "सुबह", "प्रभात"), "morning"), (("night", "raat", "रात्रि", "रात"), "night"),
                        (("family", "parent", "mother", "father", "maa", "माँ", "परिवार"), "family"),
                        (("sad", "shayari", "dard", "दर्द", "शायरी", "romantic"), "shayari"),
                        (("motivat", "success", "hausla", "हौसला"), "motivation")):
        if any(re.search(r"(?<![a-z])" + re.escape(w) + (r"(?![a-z])" if len(w) <= 3 else ""), t) if w.isascii() else w in t for w in words):
            return mood
    return {"professional": "tech", "devotional": "morning", "motivational": "motivation", "emotional": "shayari"}.get(s.get("tone"), "lesson")


def music_mood(s, topic, mood):
    m = mood if mood in MOODS else pick_mood(s, topic)
    return "motivation" if m == "tech" else m
