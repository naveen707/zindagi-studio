// Login with Facebook, sessions, and connecting Instagram accounts.

import { decrypt, encrypt, sha256 } from "./crypto.js";
import { exchangeCode, graphGet, linkedInstagramAccounts, loginUrl } from "./meta.js";
import { DEFAULTS } from "./settings.js";
import { cookie, cookies, fail, json, logEvent, randomId } from "./util.js";

const SESSION_DAYS = 30;
const isLocal = (env) => env.DEV_LOGIN === "1";
const redirectUri = (env) => `${env.BASE_URL.replace(/\/$/, "")}/auth/callback`;

export function blockedUsernames(env) {
  return new Set(String(env.BLOCKED_USERNAMES ?? "xpertwebcoder").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean));
}

async function newSession(env, userId) {
  const token = randomId(32);
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .bind(await sha256(token), userId, expires).run();
  return cookie("zs", token, { maxAge: SESSION_DAYS * 86400, secure: !isLocal(env) });
}

export async function currentUser(env, req) {
  const token = cookies(req).zs;
  if (!token) return null;
  const row = await env.DB.prepare(
    "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?",
  ).bind(await sha256(token), new Date().toISOString()).first();
  return row || null;
}

export async function requireUser(env, req) {
  const u = await currentUser(env, req);
  if (!u) fail(401, "Please log in");
  return u;
}

async function upsertUser(env, fbId, name) {
  const existing = await env.DB.prepare("SELECT * FROM users WHERE fb_user_id = ?").bind(fbId).first();
  if (existing) {
    if (name && name !== existing.name) await env.DB.prepare("UPDATE users SET name = ? WHERE id = ?").bind(name, existing.id).run();
    return existing;
  }
  // The owner is OWNER_FB_ID if set, otherwise the very first person to log in.
  const count = (await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first()).n;
  const role = (env.OWNER_FB_ID ? env.OWNER_FB_ID === fbId : count === 0) ? "owner" : "client";
  const r = await env.DB.prepare("INSERT INTO users (fb_user_id, name, role) VALUES (?, ?, ?) RETURNING *").bind(fbId, name || "", role).first();
  await logEvent(env, null, `New ${role} signed in: ${name}`);
  return r;
}

async function stashPages(env, userId, pages) {
  const id = randomId(16);
  await env.DB.prepare("INSERT INTO pending_links (id, user_id, data_enc, expires_at) VALUES (?, ?, ?, ?)")
    .bind(id, userId, await encrypt(env, JSON.stringify(pages)), new Date(Date.now() + 30 * 60e3).toISOString()).run();
  return id;
}

// GET /auth/login
export async function login(env) {
  if (!env.META_APP_ID || !env.BASE_URL) fail(500, "META_APP_ID and BASE_URL must be configured");
  const state = randomId(16);
  return new Response(null, {
    status: 302,
    headers: { location: loginUrl(env, redirectUri(env), state), "set-cookie": cookie("zs_state", state, { maxAge: 600, secure: !isLocal(env) }) },
  });
}

// GET /auth/callback?code=&state=
export async function callback(env, req) {
  const url = new URL(req.url);
  const back = (hash) => new Response(null, { status: 302, headers: { location: `/#${hash}` } });
  if (url.searchParams.get("error")) return back("/login?error=" + encodeURIComponent(url.searchParams.get("error_description") || "Login cancelled"));
  const state = url.searchParams.get("state");
  if (!state || state !== cookies(req).zs_state) return back("/login?error=" + encodeURIComponent("Login expired, please try again"));

  const userToken = await exchangeCode(env, url.searchParams.get("code"), redirectUri(env));
  const me = await graphGet(env, "me", userToken, { fields: "id,name" });
  const user = await upsertUser(env, me.id, me.name);
  const pages = await linkedInstagramAccounts(env, userToken);
  const link = await stashPages(env, user.id, pages);
  const headers = new Headers({ location: `/#/connect/${link}` });
  headers.append("set-cookie", await newSession(env, user.id));
  headers.append("set-cookie", cookie("zs_state", "", { maxAge: 0, secure: !isLocal(env) }));
  return new Response(null, { status: 302, headers });
}

// POST /auth/logout
export async function logout(env, req) {
  const token = cookies(req).zs;
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
  return json({ ok: true }, 200, { "set-cookie": cookie("zs", "", { maxAge: 0, secure: !isLocal(env) }) });
}

// GET /api/connect/:link -> list of Instagram accounts found at login (no tokens)
export async function listPending(env, user, linkId) {
  const row = await env.DB.prepare("SELECT * FROM pending_links WHERE id = ? AND user_id = ? AND expires_at > ?")
    .bind(linkId, user.id, new Date().toISOString()).first();
  if (!row) fail(404, "This list expired. Log in with Facebook again.");
  const pages = JSON.parse(await decrypt(env, row.data_enc));
  const blocked = blockedUsernames(env);
  const taken = new Map((await env.DB.prepare("SELECT ig_user_id, user_id FROM accounts").all()).results.map((r) => [r.ig_user_id, r.user_id]));
  return pages.map((p) => ({
    ig_user_id: p.ig_user_id, ig_username: p.ig_username, ig_picture: p.ig_picture, page_name: p.page_name,
    followers: p.followers,
    blocked: blocked.has(p.ig_username.toLowerCase()),
    connected: taken.has(p.ig_user_id),
  }));
}

// POST /api/connect/:link {ig_user_id}
export async function connectAccount(env, user, linkId, igUserId) {
  const row = await env.DB.prepare("SELECT * FROM pending_links WHERE id = ? AND user_id = ? AND expires_at > ?")
    .bind(linkId, user.id, new Date().toISOString()).first();
  if (!row) fail(404, "This list expired. Log in with Facebook again.");
  const p = JSON.parse(await decrypt(env, row.data_enc)).find((x) => x.ig_user_id === igUserId);
  if (!p) fail(404, "Account not found in this login");
  if (blockedUsernames(env).has(p.ig_username.toLowerCase())) fail(403, `@${p.ig_username} is blocked from automation`);
  const existing = await env.DB.prepare("SELECT id, user_id FROM accounts WHERE ig_user_id = ?").bind(igUserId).first();
  if (existing && existing.user_id !== user.id && user.role !== "owner") fail(409, "This account is already connected by someone else");
  const tokenEnc = await encrypt(env, p.page_token);
  let id;
  if (existing) {
    await env.DB.prepare(
      "UPDATE accounts SET token_enc = ?, page_id = ?, page_name = ?, ig_username = ?, ig_picture = ?, followers = ?, media_count = ?, " +
      "status = CASE WHEN status = 'error' THEN 'paused' ELSE status END, status_note = '' WHERE id = ?",
    ).bind(tokenEnc, p.page_id, p.page_name, p.ig_username, p.ig_picture, p.followers, p.media_count, existing.id).run();
    id = existing.id;
  } else {
    const r = await env.DB.prepare(
      "INSERT INTO accounts (user_id, ig_user_id, ig_username, ig_picture, page_id, page_name, token_enc, followers, media_count, settings) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    ).bind(user.id, p.ig_user_id, p.ig_username, p.ig_picture, p.page_id, p.page_name, tokenEnc, p.followers, p.media_count,
      JSON.stringify({ ...DEFAULTS, brand: { ...DEFAULTS.brand, watermark: p.ig_username } })).first();
    id = r.id;
  }
  await logEvent(env, id, `Connected @${p.ig_username}`);
  return { id };
}

// Local development only (DEV_LOGIN=1): log in as a fake owner and add a demo account.
export async function devLogin(env) {
  if (!isLocal(env)) fail(404, "Not found");
  const user = await upsertUser(env, "dev-owner", "Dev Owner");
  const has = await env.DB.prepare("SELECT id FROM accounts WHERE user_id = ?").bind(user.id).first();
  if (!has) {
    await env.DB.prepare(
      "INSERT INTO accounts (user_id, ig_user_id, ig_username, page_id, page_name, token_enc, followers, media_count, settings) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(user.id, "1784000000000001", "demo.page", "1000", "Demo Page", await encrypt(env, "dev-token"), 1200, 118,
      JSON.stringify({ ...DEFAULTS, brand: { ...DEFAULTS.brand, watermark: "demo.page" } })).run();
  }
  return new Response(null, { status: 302, headers: { location: "/#/", "set-cookie": await newSession(env, user.id) } });
}
