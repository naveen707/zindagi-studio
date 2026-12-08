// Facebook Login + Instagram Graph API (content publishing).

import { hmacHex } from "./crypto.js";

export const SCOPES = [
  "instagram_basic",
  "instagram_content_publish",
  "instagram_manage_insights",
  "pages_show_list",
  "pages_read_engagement",
  "business_management",
];

const version = (env) => env.GRAPH_VERSION || "v27.0";
const graphBase = (env) => `https://graph.facebook.com/${version(env)}`;

export class GraphError extends Error {
  constructor(message, code, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function call(env, method, path, token, params = {}) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) p.set(k, String(v));
  if (token) {
    p.set("access_token", token);
    if (env.META_APP_SECRET) p.set("appsecret_proof", await hmacHex(env.META_APP_SECRET, token));
  }
  const url = `${graphBase(env)}/${path.replace(/^\//, "")}`;
  const res = method === "GET"
    ? await fetch(`${url}?${p}`)
    : await fetch(url, { method, body: p });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    const e = data.error || {};
    throw new GraphError(e.message || `Graph API ${res.status}`, e.code, res.status);
  }
  return data;
}

export const graphGet = (env, path, token, params) => call(env, "GET", path, token, params);
export const graphPost = (env, path, token, params) => call(env, "POST", path, token, params);

export function loginUrl(env, redirectUri, state) {
  const p = new URLSearchParams({
    client_id: env.META_APP_ID,
    redirect_uri: redirectUri,
    state,
    response_type: "code",
    scope: SCOPES.join(","),
  });
  return `https://www.facebook.com/${version(env)}/dialog/oauth?${p}`;
}

/** code -> long-lived user token */
export async function exchangeCode(env, code, redirectUri) {
  const short = await graphGet(env, "oauth/access_token", null, {
    client_id: env.META_APP_ID, client_secret: env.META_APP_SECRET, redirect_uri: redirectUri, code,
  });
  const long = await graphGet(env, "oauth/access_token", null, {
    grant_type: "fb_exchange_token", client_id: env.META_APP_ID, client_secret: env.META_APP_SECRET,
    fb_exchange_token: short.access_token,
  });
  return long.access_token;
}

/** Facebook pages of the user that have an Instagram professional account attached. */
export async function linkedInstagramAccounts(env, userToken) {
  const out = [];
  let after;
  for (let i = 0; i < 5; i++) {
    const page = await graphGet(env, "me/accounts", userToken, {
      fields: "id,name,access_token,instagram_business_account{id,username,profile_picture_url,followers_count,media_count}",
      limit: 50, after,
    });
    for (const p of page.data || []) {
      const ig = p.instagram_business_account;
      if (ig?.id) {
        out.push({
          page_id: p.id, page_name: p.name, page_token: p.access_token,
          ig_user_id: ig.id, ig_username: ig.username || "", ig_picture: ig.profile_picture_url || "",
          followers: ig.followers_count || 0, media_count: ig.media_count || 0,
        });
      }
    }
    after = page.paging?.cursors?.after;
    if (!page.paging?.next) break;
  }
  return out;
}

export async function accountInfo(env, igUserId, token) {
  return graphGet(env, igUserId, token, { fields: "username,profile_picture_url,followers_count,media_count" });
}

/** Create the media container; Instagram downloads the file from mediaUrl. */
export async function createContainer(env, igUserId, token, { kind, mediaUrl, caption, thumbMs }) {
  const params = kind === "reel"
    ? { media_type: "REELS", video_url: mediaUrl, caption, share_to_feed: "true", thumb_offset: thumbMs || 2000 }
    : { image_url: mediaUrl, caption };
  const r = await graphPost(env, `${igUserId}/media`, token, params);
  return r.id;
}

export async function containerStatus(env, containerId, token) {
  const r = await graphGet(env, containerId, token, { fields: "status_code,status" });
  return { code: r.status_code, detail: r.status || "" };
}

export async function publishContainer(env, igUserId, token, containerId) {
  const r = await graphPost(env, `${igUserId}/media_publish`, token, { creation_id: containerId });
  return r.id;
}

export async function mediaDetails(env, mediaId, token) {
  return graphGet(env, mediaId, token, { fields: "permalink,like_count,comments_count,media_product_type" });
}

export async function mediaReach(env, mediaId, token, isReel) {
  try {
    const r = await graphGet(env, `${mediaId}/insights`, token, { metric: isReel ? "reach,views" : "reach,views" });
    const v = Object.fromEntries((r.data || []).map((m) => [m.name, m.values?.[0]?.value ?? m.total_value?.value ?? 0]));
    return { reach: v.reach || 0, views: v.views || 0 };
  } catch {
    return null; // insights need instagram_manage_insights and a little time after posting
  }
}

/** Token is invalid / revoked (user changed password, removed the app, ...) */
export const isAuthError = (e) => e instanceof GraphError && (e.code === 190 || e.code === 102 || e.status === 401);
