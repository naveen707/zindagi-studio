// Dashboard API (logged-in users) and renderer API (GitHub Actions, shared key).

import { safeEqual } from "./crypto.js";
import { LANGUAGES, normalizeSettings, POST_STYLES, PRESETS, readiness, TONES } from "./settings.js";
import { planAccount, dispatchRender } from "./scheduler.js";
import { body, fail, json, logEvent, nowIso, randomId } from "./util.js";

// ------------------------------------------------------------------ helpers

function publicAccount(a) {
  const settings = JSON.parse(a.settings || "{}");
  return {
    id: a.id, ig_username: a.ig_username, ig_picture: a.ig_picture, page_name: a.page_name,
    status: a.status, status_note: a.status_note, followers: a.followers, media_count: a.media_count,
    settings, missing: readiness(settings), owner_name: a.owner_name,
  };
}

async function loadAccount(env, user, id) {
  const a = await env.DB.prepare(
    "SELECT a.*, u.name AS owner_name FROM accounts a JOIN users u ON u.id = a.user_id WHERE a.id = ?",
  ).bind(Number(id)).first();
  if (!a || (user.role !== "owner" && a.user_id !== user.id)) fail(404, "Account not found");
  return a;
}

async function loadPost(env, user, id) {
  const p = await env.DB.prepare("SELECT * FROM posts WHERE id = ?").bind(Number(id)).first();
  if (!p) fail(404, "Post not found");
  await loadAccount(env, user, p.account_id);
  return p;
}

function publicPost(p, base) {
  return {
    id: p.id, account_id: p.account_id, slot_at: p.slot_at, slot_label: p.slot_label, kind: p.kind, topic: p.topic,
    status: p.status, content: JSON.parse(p.content || "{}"), caption: p.caption,
    media_url: p.media_key ? `${base}/media/${p.media_key}` : "", permalink: p.permalink,
    likes: p.likes, comments: p.comments, reach: p.reach, views: p.views, error: p.error, updated_at: p.updated_at,
  };
}

const base = (env) => (env.BASE_URL || "").replace(/\/$/, "");

// ------------------------------------------------------------------ dashboard routes

export async function me(env, user) {
  const q = user.role === "owner"
    ? env.DB.prepare("SELECT a.*, u.name AS owner_name FROM accounts a JOIN users u ON u.id = a.user_id ORDER BY a.id")
    : env.DB.prepare("SELECT a.*, u.name AS owner_name FROM accounts a JOIN users u ON u.id = a.user_id WHERE a.user_id = ? ORDER BY a.id").bind(user.id);
  const accounts = (await q.all()).results.map(publicAccount);
  const ids = accounts.map((a) => a.id);
  let today = [];
  if (ids.length) {
    today = (await env.DB.prepare(
      `SELECT account_id, status, COUNT(*) AS n FROM posts WHERE account_id IN (${ids.map(() => "?").join(",")})
       AND slot_at >= ? AND slot_at < ? GROUP BY account_id, status`,
    ).bind(...ids, new Date(Date.now() - 12 * 36e5).toISOString(), new Date(Date.now() + 24 * 36e5).toISOString()).all()).results;
  }
  return json({
    user: { id: user.id, name: user.name, role: user.role },
    accounts: accounts.map((a) => ({ ...a, counts: Object.fromEntries(today.filter((t) => t.account_id === a.id).map((t) => [t.status, t.n])) })),
    options: { languages: LANGUAGES, tones: TONES, styles: POST_STYLES, presets: PRESETS },
    login_ready: Boolean(env.META_APP_ID && env.BASE_URL),
  });
}

export async function getAccount(env, user, id) {
  return json(publicAccount(await loadAccount(env, user, id)));
}

export async function saveSettings(env, user, id, req) {
  const a = await loadAccount(env, user, id);
  const { settings, errors } = normalizeSettings(await body(req));
  if (errors.length) fail(400, errors.join("; "));
  await env.DB.prepare("UPDATE accounts SET settings = ? WHERE id = ?").bind(JSON.stringify(settings), a.id).run();
  // drop future posts that were planned for the old schedule and have not been rendered yet
  await env.DB.prepare("DELETE FROM posts WHERE account_id = ? AND status = 'planned' AND slot_label != 'preview' AND slot_at > ?")
    .bind(a.id, nowIso()).run();
  if (a.status === "active") await planAccount(env, { ...a, settings: JSON.stringify(settings) });
  await logEvent(env, a.id, "Settings updated");
  return json({ ok: true, settings, missing: readiness(settings) });
}

export async function setStatus(env, user, id, req) {
  const a = await loadAccount(env, user, id);
  const { status } = await body(req);
  if (!["active", "paused"].includes(status)) fail(400, "status must be active or paused");
  if (status === "active") {
    const missing = readiness(JSON.parse(a.settings));
    if (missing.length) fail(400, "Fill in: " + missing.join(", "));
  }
  await env.DB.prepare("UPDATE accounts SET status = ?, status_note = '' WHERE id = ?").bind(status, a.id).run();
  if (status === "active") await planAccount(env, { ...a, status });
  else await env.DB.prepare("DELETE FROM posts WHERE account_id = ? AND status = 'planned' AND slot_label != 'preview'").bind(a.id).run();
  await logEvent(env, a.id, status === "active" ? "Automation started" : "Automation paused");
  return json({ ok: true, status });
}

export async function removeAccount(env, user, id) {
  const a = await loadAccount(env, user, id);
  const keys = (await env.DB.prepare("SELECT media_key FROM posts WHERE account_id = ? AND media_key != ''").bind(a.id).all()).results;
  await Promise.all(keys.map((k) => env.MEDIA.delete(k.media_key)));
  await env.DB.prepare("DELETE FROM accounts WHERE id = ?").bind(a.id).run();
  await logEvent(env, null, `Disconnected @${a.ig_username}`);
  return json({ ok: true });
}

export async function listPosts(env, user, id, url) {
  const a = await loadAccount(env, user, id);
  const scope = url.searchParams.get("scope") || "upcoming";
  const rows = scope === "history"
    ? await env.DB.prepare(
      "SELECT * FROM posts WHERE account_id = ? AND status IN ('published','failed','skipped') ORDER BY slot_at DESC LIMIT 60",
    ).bind(a.id).all()
    : await env.DB.prepare(
      "SELECT * FROM posts WHERE account_id = ? AND status NOT IN ('published','failed','skipped') ORDER BY slot_at LIMIT 60",
    ).bind(a.id).all();
  return json(rows.results.map((p) => publicPost(p, base(env))));
}

export async function stats(env, user, id) {
  const a = await loadAccount(env, user, id);
  const days = (await env.DB.prepare("SELECT day, followers, media_count FROM stats WHERE account_id = ? ORDER BY day DESC LIMIT 60").bind(a.id).all()).results.reverse();
  const totals = await env.DB.prepare(
    `SELECT COUNT(*) AS posts, SUM(likes) AS likes, SUM(comments) AS comments, SUM(reach) AS reach, SUM(views) AS views
     FROM posts WHERE account_id = ? AND status = 'published' AND slot_at > ?`,
  ).bind(a.id, new Date(Date.now() - 30 * 864e5).toISOString()).first();
  const top = (await env.DB.prepare(
    "SELECT * FROM posts WHERE account_id = ? AND status = 'published' ORDER BY (likes + comments * 3) DESC LIMIT 5",
  ).bind(a.id).all()).results.map((p) => publicPost(p, base(env)));
  const events = (await env.DB.prepare("SELECT level, message, created_at FROM events WHERE account_id = ? ORDER BY id DESC LIMIT 30").bind(a.id).all()).results;
  return json({ followers: a.followers, days, totals, top, events });
}

export async function previewNow(env, user, id) {
  const a = await loadAccount(env, user, id);
  const s = JSON.parse(a.settings);
  if (!s.slots.length) fail(400, "Add a posting time first");
  const slot = s.slots[Math.floor(Math.random() * s.slots.length)];
  const r = await env.DB.prepare(
    "INSERT INTO posts (account_id, slot_at, slot_label, kind, topic, status) VALUES (?, ?, 'preview', ?, ?, 'planned') RETURNING id",
  ).bind(a.id, `9999-preview-${randomId(6)}`, slot.kind, slot.topic).first();
  await dispatchRender(env, [r.id]);
  return json({ ok: true, id: r.id });
}

export async function postAction(env, user, id, action, req) {
  const p = await loadPost(env, user, id);
  const done = ["published", "queued"].includes(p.status);
  if (action === "approve") {
    if (p.status !== "ready") fail(400, "Only a ready post can be approved");
    await env.DB.prepare("UPDATE posts SET status = 'approved', updated_at = ? WHERE id = ?").bind(nowIso(), p.id).run();
  } else if (action === "skip") {
    if (done) fail(400, "Already sent to Instagram");
    await env.DB.prepare("UPDATE posts SET status = 'skipped', error = 'Skipped by user', updated_at = ? WHERE id = ?").bind(nowIso(), p.id).run();
  } else if (action === "unskip") {
    if (p.status !== "skipped" || p.slot_at < nowIso()) fail(400, "Only a future skipped post can be restored");
    await env.DB.prepare("UPDATE posts SET status = CASE WHEN media_key = '' THEN 'planned' ELSE 'ready' END, error = '', updated_at = ? WHERE id = ?").bind(nowIso(), p.id).run();
  } else if (action === "regenerate" || action === "edit") {
    if (done) fail(400, "Already sent to Instagram");
    const content = JSON.parse(p.content || "{}");
    let caption = p.caption;
    if (action === "edit") {
      const b = await body(req);
      if (Array.isArray(b.texts)) content.texts = b.texts.map((t) => String(t).slice(0, 400)).slice(0, 3);
      if (b.hook !== undefined) content.hook = String(b.hook).slice(0, 200);
      if (b.caption !== undefined) caption = String(b.caption).slice(0, 2200);
      content.locked = true; // keep these texts when re-rendering
      if (b.caption !== undefined && b.texts === undefined && b.hook === undefined) {
        await env.DB.prepare("UPDATE posts SET caption = ?, updated_at = ? WHERE id = ?").bind(caption, nowIso(), p.id).run();
        return json({ ok: true });
      }
    } else {
      delete content.locked;
      delete content.texts;
      delete content.hook;
    }
    await env.DB.prepare("UPDATE posts SET status = 'planned', content = ?, caption = ?, attempts = 0, error = '', updated_at = ? WHERE id = ?")
      .bind(JSON.stringify(content), caption, nowIso(), p.id).run();
    await dispatchRender(env, [p.id]);
  } else {
    fail(404, "Unknown action");
  }
  return json({ ok: true });
}

// ------------------------------------------------------------------ media (public: Instagram downloads from here)

export async function media(env, key) {
  const obj = await env.MEDIA.getWithMetadata(key, { type: "stream" });
  if (!obj.value) return new Response("Not found", { status: 404 });
  return new Response(obj.value, {
    headers: { "content-type": obj.metadata?.type || "application/octet-stream", "cache-control": "public, max-age=3600" },
  });
}

// ------------------------------------------------------------------ renderer API (GitHub Actions)

// The renderer proves who it is with a GitHub Actions OIDC token: signed by GitHub, only issued to
// workflow runs of our own repo's render.yml on main. (RENDER_KEY is accepted too, for local tests.)
export async function requireRenderer(env, req) {
  if (env.RENDER_KEY && safeEqual(req.headers.get("x-render-key"), env.RENDER_KEY)) return;
  const auth = req.headers.get("authorization") || "";
  if (!auth.startsWith("Bearer ")) fail(401, "Renderer not authorised");
  const claims = await verifyGithubOidc(auth.slice(7)).catch(() => null);
  const repo = env.GH_REPO || "";
  const ok = claims
    && claims.iss === "https://token.actions.githubusercontent.com"
    && claims.aud === "zindagi-studio"
    && claims.repository === repo
    && claims.ref === `refs/heads/${env.GH_REF || "main"}`
    && String(claims.workflow_ref || "").startsWith(`${repo}/.github/workflows/render.yml@`)
    && claims.exp * 1000 > Date.now();
  if (!ok) fail(401, "Renderer not authorised");
}

let jwksCache = { at: 0, keys: [] };
const b64url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

async function verifyGithubOidc(jwt) {
  const [h, p, sig] = jwt.split(".");
  const header = JSON.parse(new TextDecoder().decode(b64url(h)));
  if (header.alg !== "RS256") throw new Error("alg");
  if (Date.now() - jwksCache.at > 3600e3 || !jwksCache.keys.some((k) => k.kid === header.kid)) {
    const r = await fetch("https://token.actions.githubusercontent.com/.well-known/jwks");
    jwksCache = { at: Date.now(), keys: (await r.json()).keys || [] };
  }
  const jwk = jwksCache.keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error("kid");
  const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(sig), new TextEncoder().encode(`${h}.${p}`));
  if (!valid) throw new Error("sig");
  return JSON.parse(new TextDecoder().decode(b64url(p)));
}

// GET /api/render/jobs?ids=1,2
export async function renderJobs(env, url) {
  const ids = (url.searchParams.get("ids") || "").split(",").map(Number).filter(Boolean).slice(0, 20);
  if (!ids.length) return json([]);
  const posts = (await env.DB.prepare(`SELECT * FROM posts WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all()).results;
  const out = [];
  for (const p of posts) {
    if (!["planned", "rendering"].includes(p.status)) continue;
    const a = await env.DB.prepare("SELECT id, ig_username, settings FROM accounts WHERE id = ?").bind(p.account_id).first();
    if (!a) continue;
    const stock = (await env.DB.prepare(
      "SELECT id, text, prompt FROM quotes WHERE account_id = ? AND topic = ? AND used_at IS NULL ORDER BY id LIMIT 10",
    ).bind(a.id, p.topic).all()).results;
    const history = (await env.DB.prepare(
      "SELECT norm FROM quotes WHERE account_id = ? ORDER BY id DESC LIMIT 3000",
    ).bind(a.id).all()).results.map((r) => r.norm);
    out.push({
      post: { id: p.id, kind: p.kind, topic: p.topic, slot_label: p.slot_label, content: JSON.parse(p.content || "{}"), caption: p.caption },
      account: { id: a.id, username: a.ig_username, settings: JSON.parse(a.settings) },
      stock, history,
    });
    await env.DB.prepare("UPDATE posts SET status = 'rendering', render_at = ?, updated_at = ? WHERE id = ?").bind(nowIso(), nowIso(), p.id).run();
  }
  return json(out);
}

// PUT /api/render/media/:postId  (raw bytes)
export async function renderMedia(env, postId, req) {
  const p = await env.DB.prepare("SELECT id, media_key FROM posts WHERE id = ?").bind(Number(postId)).first();
  if (!p) fail(404, "Post not found");
  const type = req.headers.get("content-type") || "application/octet-stream";
  if (!/^(image\/jpeg|video\/mp4)$/.test(type)) fail(400, "Only image/jpeg or video/mp4");
  const ext = type === "video/mp4" ? "mp4" : "jpg";
  const key = `${p.id}-${randomId(12)}.${ext}`;
  await env.MEDIA.put(key, req.body, { metadata: { type }, expirationTtl: 14 * 86400 });
  if (p.media_key) await env.MEDIA.delete(p.media_key);
  await env.DB.prepare("UPDATE posts SET media_key = ?, updated_at = ? WHERE id = ?").bind(key, nowIso(), p.id).run();
  return json({ ok: true, key });
}

// POST /api/render/result
export async function renderResult(env, req) {
  const b = await body(req);
  const p = await env.DB.prepare("SELECT * FROM posts WHERE id = ?").bind(Number(b.post_id)).first();
  if (!p) fail(404, "Post not found");
  const a = await env.DB.prepare("SELECT id, settings FROM accounts WHERE id = ?").bind(p.account_id).first();
  const stmts = [];
  for (const q of (b.new_quotes || []).slice(0, 60)) {
    stmts.push(env.DB.prepare("INSERT INTO quotes (account_id, topic, text, prompt, norm, source, used_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(p.account_id, String(q.topic ?? p.topic), String(q.text).slice(0, 600), String(q.prompt || "").slice(0, 800),
        String(q.norm).slice(0, 600), String(q.source || "").slice(0, 60), q.used ? nowIso() : null));
  }
  for (const qid of (b.used_quote_ids || []).slice(0, 10)) {
    stmts.push(env.DB.prepare("UPDATE quotes SET used_at = ? WHERE id = ? AND account_id = ?").bind(nowIso(), Number(qid), p.account_id));
  }
  if (b.ok) {
    const approval = JSON.parse(a?.settings || "{}").approval;
    const preview = p.slot_label === "preview";
    const status = preview || approval ? "ready" : "approved";
    stmts.push(env.DB.prepare(
      "UPDATE posts SET status = ?, content = ?, caption = ?, thumb_ms = ?, error = '', updated_at = ? WHERE id = ?",
    ).bind(status, JSON.stringify(b.content || {}), String(b.caption || "").slice(0, 2200), Number(b.thumb_ms) || 0, nowIso(), p.id));
  } else {
    stmts.push(env.DB.prepare(
      "UPDATE posts SET status = CASE WHEN attempts >= 2 THEN 'failed' ELSE 'planned' END, attempts = attempts + 1, error = ?, updated_at = ? WHERE id = ?",
    ).bind(String(b.error || "render failed").slice(0, 400), nowIso(), p.id));
  }
  if (stmts.length) await env.DB.batch(stmts);
  if (!b.ok) await logEvent(env, p.account_id, `Design failed: ${b.error || "unknown"}`, "error");
  return json({ ok: true });
}
