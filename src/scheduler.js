// Runs every 10 minutes (Cron Trigger): plan -> design -> upload container -> publish -> stats.

import { decrypt } from "./crypto.js";
import {
  accountInfo, containerStatus, createContainer, isAuthError, mediaDetails, mediaReach, publishContainer,
} from "./meta.js";
import { addDays, localDay, logEvent, nowIso, zonedTime } from "./util.js";

const HOUR = 36e5;
const LEAD_AUTO = 3 * HOUR;        // design this long before the slot when no approval is needed
const LEAD_APPROVAL = 26 * HOUR;   // ...and a day ahead when the owner wants to approve first
const CONTAINER_AHEAD = 40 * 60e3; // hand the media to Instagram 40 min before posting time
const LATE_LIMIT = 2 * HOUR;       // give up on a slot this long after its time

const base = (env) => (env.BASE_URL || "").replace(/\/$/, "");

/** Create post rows for the next 2 days of an active account (idempotent). */
export async function planAccount(env, account) {
  if (account.status !== "active") return 0;
  const s = JSON.parse(account.settings || "{}");
  const tz = s.timezone || "Asia/Kolkata";
  const { day } = localDay(tz);
  const now = Date.now();
  const stmts = [];
  for (let k = 0; k <= 2; k++) {
    const d = addDays(day, k);
    const weekday = new Date(d + "T12:00:00Z").getUTCDay();
    if (!(s.days || [0, 1, 2, 3, 4, 5, 6]).includes(weekday)) continue;
    for (const slot of s.slots || []) {
      const at = zonedTime(d, slot.time, tz);
      if (at.getTime() < now + 15 * 60e3 || at.getTime() > now + 50 * HOUR) continue;
      stmts.push(env.DB.prepare(
        "INSERT OR IGNORE INTO posts (account_id, slot_at, slot_label, kind, topic) VALUES (?, ?, ?, ?, ?)",
      ).bind(account.id, at.toISOString(), slot.time, slot.kind, slot.topic || ""));
    }
  }
  if (stmts.length) await env.DB.batch(stmts);
  return stmts.length;
}

/** Ask GitHub Actions to design these posts. */
export async function dispatchRender(env, ids) {
  if (!ids.length) return;
  if (!env.GH_TOKEN || !env.GH_REPO) {
    console.log("GH_TOKEN/GH_REPO not set; render not dispatched", ids);
    return;
  }
  const res = await fetch(`https://api.github.com/repos/${env.GH_REPO}/actions/workflows/render.yml/dispatches`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.GH_TOKEN}`, accept: "application/vnd.github+json",
      "user-agent": "zindagi-studio", "x-github-api-version": "2022-11-28",
    },
    body: JSON.stringify({ ref: env.GH_REF || "main", inputs: { ids: ids.join(","), studio: (env.BASE_URL || "").replace(/\/$/, "") } }),
  });
  if (!res.ok) {
    const t = await res.text();
    await logEvent(env, null, `GitHub dispatch failed (${res.status}): ${t.slice(0, 200)}`, "error");
  }
}

async function tokenFor(env, accountId, cache) {
  if (!cache.has(accountId)) {
    const a = await env.DB.prepare("SELECT * FROM accounts WHERE id = ?").bind(accountId).first();
    cache.set(accountId, a ? { a, token: await decrypt(env, a.token_enc) } : null);
  }
  return cache.get(accountId);
}

async function markAccountError(env, a, e) {
  await env.DB.prepare("UPDATE accounts SET status = 'error', status_note = ? WHERE id = ?")
    .bind("Instagram connection expired. Log in with Facebook again to reconnect.", a.id).run();
  await logEvent(env, a.id, `Token problem: ${e.message}`, "error");
}

export async function runSchedule(env, { daily = false } = {}) {
  const now = Date.now();
  const iso = (t) => new Date(t).toISOString();
  const cache = new Map();

  // 1. plan
  const active = (await env.DB.prepare("SELECT * FROM accounts WHERE status = 'active'").all()).results;
  for (const a of active) await planAccount(env, a);

  // 2. unstick renders that never reported back
  await env.DB.prepare(
    "UPDATE posts SET status = CASE WHEN attempts >= 2 THEN 'failed' ELSE 'planned' END, attempts = attempts + 1, error = 'Design timed out' " +
    "WHERE status = 'rendering' AND render_at < ?",
  ).bind(iso(now - 45 * 60e3)).run();

  // 3. design what is due soon (approval accounts get a day's notice)
  const due = (await env.DB.prepare(
    `SELECT p.id, p.slot_at, a.settings FROM posts p JOIN accounts a ON a.id = p.account_id
     WHERE p.status = 'planned' AND a.status = 'active' AND p.slot_label != 'preview' AND p.slot_at <= ? ORDER BY p.slot_at LIMIT 40`,
  ).bind(iso(now + LEAD_APPROVAL)).all()).results;
  const toRender = due.filter((p) => new Date(p.slot_at).getTime() <= now + (JSON.parse(p.settings).approval ? LEAD_APPROVAL : LEAD_AUTO));
  for (let i = 0; i < toRender.length; i += 15) {
    const ids = toRender.slice(i, i + 15).map((p) => p.id);
    await env.DB.prepare(`UPDATE posts SET status = 'rendering', render_at = ? WHERE id IN (${ids.map(() => "?").join(",")})`)
      .bind(iso(now), ...ids).run();
    await dispatchRender(env, ids);
  }

  // 4. expire what is too late (not approved / never designed)
  const late = (await env.DB.prepare(
    "SELECT id, account_id, status FROM posts WHERE status IN ('planned','ready','approved') AND slot_label != 'preview' AND slot_at < ?",
  ).bind(iso(now - LATE_LIMIT)).all()).results;
  for (const p of late) {
    const why = p.status === "ready" ? "Not approved in time" : "Could not be prepared in time";
    await env.DB.prepare("UPDATE posts SET status = 'skipped', error = ? WHERE id = ?").bind(why, p.id).run();
    await logEvent(env, p.account_id, `Post #${p.id} skipped: ${why}`, "warn");
  }

  // 5. hand approved media to Instagram shortly before the slot
  const ready = (await env.DB.prepare(
    `SELECT p.* FROM posts p JOIN accounts a ON a.id = p.account_id
     WHERE p.status = 'approved' AND a.status = 'active' AND p.slot_label != 'preview' AND p.media_key != '' AND p.slot_at <= ? LIMIT 20`,
  ).bind(iso(now + CONTAINER_AHEAD)).all()).results;
  for (const p of ready) {
    const t = await tokenFor(env, p.account_id, cache);
    if (!t) continue;
    try {
      const cid = await createContainer(env, t.a.ig_user_id, t.token, {
        kind: p.kind, mediaUrl: `${base(env)}/media/${p.media_key}`, caption: p.caption, thumbMs: p.thumb_ms,
      });
      await env.DB.prepare("UPDATE posts SET status = 'queued', container_id = ?, updated_at = ? WHERE id = ?").bind(cid, nowIso(), p.id).run();
    } catch (e) {
      if (isAuthError(e)) await markAccountError(env, t.a, e);
      await env.DB.prepare("UPDATE posts SET attempts = attempts + 1, error = ?, status = CASE WHEN attempts >= 3 THEN 'failed' ELSE status END WHERE id = ?")
        .bind(`Instagram upload: ${e.message}`.slice(0, 400), p.id).run();
    }
  }

  // 6. publish containers whose time has come
  const queued = (await env.DB.prepare(
    "SELECT * FROM posts WHERE status = 'queued' AND slot_at <= ? LIMIT 20",
  ).bind(iso(now)).all()).results;
  for (const p of queued) {
    const t = await tokenFor(env, p.account_id, cache);
    if (!t || t.a.status !== "active") continue;
    try {
      const st = await containerStatus(env, p.container_id, t.token);
      if (st.code === "IN_PROGRESS") continue;
      if (st.code !== "FINISHED") {
        // EXPIRED / ERROR: start over once with a fresh container
        await env.DB.prepare("UPDATE posts SET status = CASE WHEN attempts >= 2 THEN 'failed' ELSE 'approved' END, attempts = attempts + 1, container_id = '', error = ? WHERE id = ?")
          .bind(`Instagram processing: ${st.code} ${st.detail}`.slice(0, 400), p.id).run();
        continue;
      }
      const mediaId = await publishContainer(env, t.a.ig_user_id, t.token, p.container_id);
      let permalink = "";
      try {
        permalink = (await mediaDetails(env, mediaId, t.token)).permalink || "";
      } catch { /* not important */ }
      await env.DB.prepare("UPDATE posts SET status = 'published', ig_media_id = ?, permalink = ?, error = '', updated_at = ? WHERE id = ?")
        .bind(mediaId, permalink, nowIso(), p.id).run();
      await logEvent(env, p.account_id, `Published ${p.kind} for ${p.slot_label}`);
    } catch (e) {
      if (isAuthError(e)) await markAccountError(env, t.a, e);
      await env.DB.prepare("UPDATE posts SET attempts = attempts + 1, error = ?, status = CASE WHEN attempts >= 3 THEN 'failed' ELSE status END WHERE id = ?")
        .bind(`Publish: ${e.message}`.slice(0, 400), p.id).run();
    }
  }

  // 7. once a day: followers, post stats, token health, clean-up
  if (daily) await dailyJobs(env, cache);
}

async function dailyJobs(env, cache) {
  const accounts = (await env.DB.prepare("SELECT * FROM accounts WHERE status IN ('active','paused')").all()).results;
  const today = new Date().toISOString().slice(0, 10);
  for (const a of accounts) {
    const t = await tokenFor(env, a.id, cache);
    try {
      const info = await accountInfo(env, a.ig_user_id, t.token);
      await env.DB.batch([
        env.DB.prepare("UPDATE accounts SET followers = ?, media_count = ?, ig_picture = ?, ig_username = ?, token_checked = ? WHERE id = ?")
          .bind(info.followers_count || 0, info.media_count || 0, info.profile_picture_url || a.ig_picture, info.username || a.ig_username, nowIso(), a.id),
        env.DB.prepare("INSERT OR REPLACE INTO stats (account_id, day, followers, media_count) VALUES (?, ?, ?, ?)")
          .bind(a.id, today, info.followers_count || 0, info.media_count || 0),
      ]);
      const recent = (await env.DB.prepare(
        "SELECT id, ig_media_id, kind FROM posts WHERE account_id = ? AND status = 'published' AND slot_at > ? AND ig_media_id != ''",
      ).bind(a.id, new Date(Date.now() - 10 * 864e5).toISOString()).all()).results;
      for (const p of recent) {
        const d = await mediaDetails(env, p.ig_media_id, t.token).catch(() => null);
        const r = await mediaReach(env, p.ig_media_id, t.token, p.kind === "reel");
        if (d || r) {
          await env.DB.prepare("UPDATE posts SET likes = ?, comments = ?, reach = ?, views = ?, permalink = COALESCE(NULLIF(?, ''), permalink) WHERE id = ?")
            .bind(d?.like_count || 0, d?.comments_count || 0, r?.reach || 0, r?.views || 0, d?.permalink || "", p.id).run();
        }
      }
    } catch (e) {
      if (isAuthError(e)) await markAccountError(env, a, e);
      else await logEvent(env, a.id, `Daily check failed: ${e.message}`, "warn");
    }
  }
  // media already copied by Instagram is not needed any more
  const old = (await env.DB.prepare(
    "SELECT id, media_key FROM posts WHERE media_key != '' AND status IN ('published','skipped','failed') AND updated_at < ?",
  ).bind(new Date(Date.now() - 2 * 864e5).toISOString()).all()).results;
  for (const p of old) {
    await env.MEDIA.delete(p.media_key);
    await env.DB.prepare("UPDATE posts SET media_key = '' WHERE id = ?").bind(p.id).run();
  }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(nowIso()),
    env.DB.prepare("DELETE FROM pending_links WHERE expires_at < ?").bind(nowIso()),
    env.DB.prepare("DELETE FROM events WHERE created_at < datetime('now', '-30 days')"),
    env.DB.prepare("DELETE FROM posts WHERE slot_label = 'preview' AND updated_at < datetime('now', '-3 days')"),
  ]);
}
