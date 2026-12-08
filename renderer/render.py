#!/usr/bin/env python3
"""Design the posts the Studio asked for (GitHub Actions), and send the files back.

  python renderer/render.py --ids 12,13          # normal run (needs STUDIO_URL, RENDER_KEY, GEMINI_API_KEY)
  python renderer/render.py --offline job.json   # local test: read one job from a file, write out/
"""
import argparse
import json
import os
import random
import sys
import tempfile
import traceback
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import content as C  # noqa: E402
import design as D  # noqa: E402

COVER_MS = 2200


_OIDC = None


def auth_headers():
    """Local tests use RENDER_KEY; on GitHub Actions a short-lived OIDC token proves this is our render.yml."""
    global _OIDC
    if os.environ.get("RENDER_KEY"):
        return {"x-render-key": os.environ["RENDER_KEY"]}
    if _OIDC is None:
        url = os.environ["ACTIONS_ID_TOKEN_REQUEST_URL"] + "&audience=zindagi-studio"
        req = urllib.request.Request(url, headers={"Authorization": "Bearer " + os.environ["ACTIONS_ID_TOKEN_REQUEST_TOKEN"]})
        with urllib.request.urlopen(req, timeout=30) as r:
            _OIDC = json.loads(r.read().decode())["value"]
    return {"authorization": "Bearer " + _OIDC}


def studio(method, path, data=None, ctype="application/json"):
    url = os.environ["STUDIO_URL"].rstrip("/") + path
    body = data if isinstance(data, (bytes, bytearray)) else (json.dumps(data).encode() if data is not None else None)
    req = urllib.request.Request(url, data=body, method=method, headers={
        **auth_headers(), "content-type": ctype, "user-agent": "zindagi-studio-renderer/1.0"})
    with urllib.request.urlopen(req, timeout=180) as r:
        return json.loads(r.read().decode() or "null")


def gather_texts(job, need, offline=False):
    """Texts for this post: edited texts > stock > newly written. Returns (items, new_quotes, used_ids, tags)."""
    s, post = job["account"]["settings"], job["post"]
    lang = s["language"]
    locked = post.get("content", {})
    if locked.get("locked") and locked.get("texts"):
        items = [{"t": t, "p": (locked.get("prompts") or [""] * 3)[i] if i < len(locked.get("prompts") or []) else "",
                  "mood": (locked.get("moods") or [""])[0] if locked.get("moods") else ""} for i, t in enumerate(locked["texts"][:need])]
        return items, [], [], locked.get("tags", [])
    history = set(job.get("history", []))
    items, used_ids, new_quotes, tags = [], [], [], []
    for q in job.get("stock", []):
        if len(items) >= need:
            break
        p = json.loads(q["prompt"]) if q["prompt"].startswith("{") else {"p": q["prompt"]}
        items.append({"t": q["text"], "p": p.get("p", ""), "mood": p.get("mood", "")})
        used_ids.append(q["id"])
    tries = 0
    while len(items) < need and tries < 3 and not offline:
        tries += 1
        posts, ai_tags, src = C.write_batch(s, post["topic"], 8, [i["t"] for i in items] + [q["text"] for q in job.get("stock", [])])
        if posts is None:
            break
        tags = tags or ai_tags
        pool = list(history)
        for x in posts:
            t = C.clean(x.get("t", ""))
            why = C.check_text(t, lang)
            n = C.norm(t)
            if not why and C.similar(n, pool):
                why = "too similar to an earlier post"
            if why:
                print(f"  rejected one text ({why})")
                continue
            pool.append(n)
            mood = x.get("mood") if x.get("mood") in C.MOODS else ""
            prompt = str(x.get("p", ""))[:400]
            use_now = len(items) < need
            if use_now:
                items.append({"t": t, "p": prompt, "mood": mood})
            new_quotes.append({"topic": post["topic"], "text": t, "norm": n, "source": src, "used": use_now,
                               "prompt": json.dumps({"p": prompt, "mood": mood}, ensure_ascii=False)})
    return items, new_quotes, used_ids, tags


def render_job(job, out_dir, offline=False):
    s, post, acc = job["account"]["settings"], job["post"], job["account"]
    lang = s.get("language", "hi")
    color = s.get("brand", {}).get("color") or "#FFC93C"
    watermark = s.get("brand", {}).get("watermark") or ("@" + acc["username"])
    is_reel = post["kind"] == "reel"
    need = 3 if is_reel else 1
    items, new_quotes, used_ids, tags = gather_texts(job, need, offline)
    if len(items) < need:
        raise RuntimeError("Could not write enough new texts (AI busy or key missing)")
    seed = random.randint(1, 10**9)
    bgs = []
    for k, it in enumerate(items):
        mood = it.get("mood") or C.pick_mood(s, post["topic"])
        bg, src = D.background(it.get("p", ""), mood, it["t"], seed + k, color, use_ai=not offline, attempts=2 if k == 0 else 1)
        print(f"  background {k + 1}: {src}")
        bgs.append(bg)
    mood0 = items[0].get("mood") or C.pick_mood(s, post["topic"])
    texts = [it["t"] for it in items]
    if is_reel:
        import reel as R
        locked = post.get("content", {})
        if locked.get("locked") and locked.get("hook"):
            hook = [x for x in str(locked["hook"]).split("\n") if x.strip()]
            end = locked.get("end") or C.LANG[lang]["end"]
        elif offline:
            hook, end = C.LANG[lang]["hook"], C.LANG[lang]["end"]
        else:
            hook, end = C.write_hook(s, post["topic"], texts)
        path = out_dir / "reel.mp4"
        R.make_reel(list(zip(texts, bgs)), path, hook=hook, end=end, follow=f"Follow @{acc['username']}",
                    color=color, mood=C.music_mood(s, post["topic"], mood0), watermark=watermark,
                    hint=C.LANG[lang]["hint"], seed=seed % 100000)
        caption = C.caption_reel(s, acc["username"], hook, texts, tags)
        ctype, thumb = "video/mp4", COVER_MS
        content = {"texts": texts, "hook": "\n".join(hook), "end": end}
    else:
        path = out_dir / "post.jpg"
        D.compose(bgs[0], texts[0], color, watermark).save(path, "JPEG", quality=92, optimize=True)
        caption = C.caption_image(s, acc["username"], texts[0], tags)
        ctype, thumb = "image/jpeg", 0
        content = {"texts": texts}
    content.update({"prompts": [it.get("p", "") for it in items], "moods": [it.get("mood", "") for it in items], "tags": tags})
    if post.get("content", {}).get("locked") and post.get("caption"):
        caption = post["caption"]  # the user edited the caption: keep it
    return {"path": path, "ctype": ctype, "thumb_ms": thumb, "caption": caption, "content": content,
            "new_quotes": new_quotes, "used_quote_ids": used_ids}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ids", default="")
    ap.add_argument("--offline", help="job JSON file for a local test")
    ap.add_argument("--out", default="out")
    a = ap.parse_args()
    sys.stdout.reconfigure(line_buffering=True)

    if a.offline:
        job = json.loads(Path(a.offline).read_text(encoding="utf-8"))
        out = Path(a.out)
        out.mkdir(parents=True, exist_ok=True)
        r = render_job(job, out, offline=True)
        print(json.dumps({k: v for k, v in r.items() if k != "path"}, ensure_ascii=False, indent=1)[:1500])
        print("file:", r["path"])
        return

    jobs = studio("GET", f"/api/render/jobs?ids={a.ids}")
    print(f"{len(jobs)} post(s) to design")
    failed = 0
    for job in jobs:
        pid = job["post"]["id"]
        print(f"post {pid}: account {job['account']['id']}, {job['post']['kind']}")  # public logs: no names
        try:
            with tempfile.TemporaryDirectory() as tmp:
                r = render_job(job, Path(tmp))
                studio("PUT", f"/api/render/media/{pid}", r["path"].read_bytes(), r["ctype"])
            studio("POST", "/api/render/result", {"post_id": pid, "ok": True, "caption": r["caption"], "content": r["content"],
                                                   "thumb_ms": r["thumb_ms"], "new_quotes": r["new_quotes"],
                                                   "used_quote_ids": r["used_quote_ids"]})
            print(f"  done: {len(r['new_quotes'])} new texts")
        except Exception as e:  # noqa: BLE001
            failed += 1
            traceback.print_exc()
            try:
                studio("POST", "/api/render/result", {"post_id": pid, "ok": False, "error": str(e)[:300]})
            except Exception:  # noqa: BLE001
                traceback.print_exc()
    sys.exit(1 if failed and failed == len(jobs) else 0)


if __name__ == "__main__":
    main()
