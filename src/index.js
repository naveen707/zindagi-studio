// Zindagi Studio — Cloudflare Worker entry: routes, static app, cron.

import * as api from "./api.js";
import * as auth from "./auth.js";
import { runSchedule } from "./scheduler.js";
import { HttpError, json } from "./util.js";

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-frame-options": "DENY",
};

async function route(req, env, ctx) {
  const url = new URL(req.url);
  const path = url.pathname;
  const m = (re) => path.match(re);
  const method = req.method;

  // public
  if (path === "/auth/login" && method === "GET") return auth.login(env);
  if (path === "/auth/callback" && method === "GET") return auth.callback(env, req);
  if (path === "/auth/dev" && method === "GET") return auth.devLogin(env);
  if (path === "/auth/logout" && method === "POST") return auth.logout(env, req);
  if (path === "/health") return json({ ok: true });
  let r;
  if ((r = m(/^\/media\/([\w.-]+)$/)) && (method === "GET" || method === "HEAD")) return api.media(env, r[1]);

  // renderer (GitHub Actions)
  if (path.startsWith("/api/render/")) {
    await api.requireRenderer(env, req);
    if (path === "/api/render/jobs" && method === "GET") return api.renderJobs(env, url);
    if (path === "/api/render/result" && method === "POST") return api.renderResult(env, req);
    if ((r = m(/^\/api\/render\/media\/(\d+)$/)) && method === "PUT") return api.renderMedia(env, r[1], req);
    return json({ error: "Not found" }, 404);
  }

  // logged-in dashboard
  if (path.startsWith("/api/")) {
    if (method !== "GET" && !sameOrigin(req, url)) return json({ error: "Bad origin" }, 403);
    const user = await auth.requireUser(env, req);
    if (path === "/api/me" && method === "GET") return api.me(env, user);
    if ((r = m(/^\/api\/connect\/([\w-]+)$/))) {
      if (method === "GET") return json(await auth.listPending(env, user, r[1]));
      if (method === "POST") {
        const b = await req.json();
        return json(await auth.connectAccount(env, user, r[1], String(b.ig_user_id || "")));
      }
    }
    if ((r = m(/^\/api\/accounts\/(\d+)$/))) {
      if (method === "GET") return api.getAccount(env, user, r[1]);
      if (method === "DELETE") return api.removeAccount(env, user, r[1]);
    }
    if ((r = m(/^\/api\/accounts\/(\d+)\/settings$/)) && method === "PUT") return api.saveSettings(env, user, r[1], req);
    if ((r = m(/^\/api\/accounts\/(\d+)\/status$/)) && method === "POST") return api.setStatus(env, user, r[1], req);
    if ((r = m(/^\/api\/accounts\/(\d+)\/posts$/)) && method === "GET") return api.listPosts(env, user, r[1], url);
    if ((r = m(/^\/api\/accounts\/(\d+)\/stats$/)) && method === "GET") return api.stats(env, user, r[1]);
    if ((r = m(/^\/api\/accounts\/(\d+)\/preview$/)) && method === "POST") return api.previewNow(env, user, r[1]);
    if ((r = m(/^\/api\/posts\/(\d+)\/(approve|skip|unskip|regenerate|edit)$/)) && method === "POST") return api.postAction(env, user, r[1], r[2], req);
    return json({ error: "Not found" }, 404);
  }

  // the dashboard app (static files)
  return env.ASSETS.fetch(req);
}

function sameOrigin(req, url) {
  const origin = req.headers.get("origin");
  return !origin || origin === url.origin;
}

export default {
  async fetch(req, env, ctx) {
    try {
      const res = await route(req, env, ctx);
      const out = new Response(res.body, res);
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!out.headers.has(k)) out.headers.set(k, v);
      return out;
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: "Something went wrong. Please try again." }, 500);
    }
  },

  async scheduled(event, env, ctx) {
    const d = new Date(event.scheduledTime);
    // daily jobs once a day at about 02:30 IST (21:00 UTC)
    const daily = d.getUTCHours() === 21 && d.getUTCMinutes() < 10;
    ctx.waitUntil(runSchedule(env, { daily }));
  },
};
