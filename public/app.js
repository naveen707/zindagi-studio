// AiPostSocial dashboard: a tiny hash-routed app, no framework.

const $app = document.getElementById("app");
const $nav = document.getElementById("topnav");
const $modal = document.getElementById("modal");
let ME = null;

// ------------------------------------------------------------------ helpers

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || "GET",
    headers: opts.body ? { "content-type": "application/json" } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: "same-origin",
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    ME = null;
    location.hash = "#/login";
    throw new Error(data.error || "Please log in");
  }
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

function toast(msg, bad = false) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.className = "show" + (bad ? " bad" : "");
  clearTimeout(t._h);
  t._h = setTimeout(() => (t.className = ""), 3200);
}

const fmtTime = (iso, tz) => {
  if (!iso || iso.startsWith("9999")) return "Preview";
  const d = new Date(iso);
  const opts = { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: tz || undefined };
  return d.toLocaleString("en-IN", opts);
};
const ago = (s) => {
  const d = new Date(s.includes("T") ? s : s.replace(" ", "T") + "Z");
  return d.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};
const STATUS_LABEL = {
  planned: "Scheduled", rendering: "Designing…", ready: "Ready — needs approval", approved: "Ready", queued: "Sending to Instagram",
  published: "Published", skipped: "Skipped", failed: "Failed", active: "Running", paused: "Paused", setup: "Setup needed", error: "Needs reconnect",
};
const chip = (s) => `<span class="chip ${esc(s)}">${esc(STATUS_LABEL[s] || s)}</span>`;
const avatar = (a, big) => a.ig_picture
  ? `<img class="avatar${big ? " big" : ""}" src="${esc(a.ig_picture)}" alt="" referrerpolicy="no-referrer">`
  : `<div class="avatar${big ? " big" : ""}">${esc((a.ig_username || "?")[0].toUpperCase())}</div>`;
const num = (n) => (n || 0).toLocaleString("en-IN");

function nav() {
  $nav.innerHTML = ME
    ? `<span>${esc(ME.user.name)}${ME.user.role === "owner" ? " · Owner" : ""}</span><button class="btn small ghost" id="logout">Log out</button>`
    : "";
  document.getElementById("logout")?.addEventListener("click", async () => {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    ME = null;
    nav();
    location.hash = "#/login";
  });
}

async function loadMe() {
  try {
    ME = await api("/api/me");
  } catch {
    ME = null;
  }
  nav();
  return ME;
}

// ------------------------------------------------------------------ views

function viewLogin(params) {
  const err = params.get("error");
  $app.innerHTML = `
  <section class="hero">
    <div>
      <h1>Your Instagram,<br><em>on autopilot.</em></h1>
      <p>Tell us what your page is about. AiPostSocial writes the posts, designs images and Reels with music, and publishes them at your times — every day.</p>
      ${err ? `<p class="notice bad">${esc(err)}</p>` : ""}
      <div class="row" style="margin-top:26px">
        <a class="btn fb" href="/auth/login">Continue with Facebook</a>
        ${location.hostname === "localhost" ? `<a class="btn ghost" href="/auth/dev">Local demo login</a>` : ""}
      </div>
      <p class="small muted">We only ask Meta for permission to publish to the Instagram accounts you choose. Your login is never stored.</p>
      <div class="steps">
        <div class="step"><b>1</b><div><strong>Connect</strong> — log in with Facebook and pick your Instagram professional account.</div></div>
        <div class="step"><b>2</b><div><strong>Describe</strong> — topic, language, Reels or posts, how many a day and at what time.</div></div>
        <div class="step"><b>3</b><div><strong>Relax</strong> — approve posts first, or let them go out automatically.</div></div>
      </div>
    </div>
    <div class="phone"><div class="screen"><span class="tag">Reel · 35s</span><div>ज़िंदगी की<br><span>3 बातें</span><br>जो देर से समझ आती हैं</div></div></div>
  </section>`;
}

async function viewHome() {
  if (!ME) return (location.hash = "#/login");
  const accs = ME.accounts;
  $app.innerHTML = `
  <div class="row between" style="margin-bottom:22px">
    <div><h1>Your accounts</h1><p class="muted" style="margin:6px 0 0">${accs.length ? "Click an account to see its posts and settings." : "Connect your first Instagram account to start."}</p></div>
    <a class="btn primary" href="/auth/login">+ Connect Instagram</a>
  </div>
  ${ME.login_ready ? "" : `<p class="notice">Facebook login is not configured yet (META_APP_ID / BASE_URL).</p>`}
  <div class="grid">
    ${accs.map((a) => `
      <a class="card pad acc" href="#/a/${a.id}">
        <div class="row">${avatar(a)}<div><h3>@${esc(a.ig_username)}</h3><div class="small muted">${esc(a.page_name)}${ME.user.role === "owner" && a.owner_name ? " · " + esc(a.owner_name) : ""}</div></div></div>
        <div class="row between">${chip(a.status)}<span class="small muted">${a.settings.slots.length} posts/day · ${a.settings.slots.filter((s) => s.kind === "reel").length} Reels</span></div>
        <div class="stats"><div><b>${num(a.followers)}</b>followers</div><div><b>${a.counts.published || 0}</b>published today</div><div><b>${(a.counts.ready || 0)}</b>to approve</div></div>
        ${a.status === "error" ? `<div class="notice bad small">${esc(a.status_note)}</div>` : a.missing.length ? `<div class="notice small">To start: add ${esc(a.missing.join(", "))}</div>` : ""}
      </a>`).join("")}
    <a class="card add" href="/auth/login"><div><div style="font-size:34px">+</div>Connect another account</div></a>
  </div>`;
}

async function viewConnect(link) {
  $app.innerHTML = `<div class="loading">Finding your Instagram accounts…</div>`;
  let list;
  try {
    list = await api(`/api/connect/${encodeURIComponent(link)}`);
  } catch (e) {
    $app.innerHTML = `<div class="card pad empty"><h3>${esc(e.message)}</h3><a class="btn primary" href="/auth/login">Log in again</a></div>`;
    return;
  }
  $app.innerHTML = `
  <h1>Which account should we automate?</h1>
  <p class="muted">These are the Instagram professional accounts linked to your Facebook pages.</p>
  ${list.length ? `<div class="grid">${list.map((a) => `
    <div class="card pad acc">
      <div class="row">${avatar(a)}<div><h3>@${esc(a.ig_username)}</h3><div class="small muted">${esc(a.page_name)} · ${num(a.followers)} followers</div></div></div>
      ${a.blocked ? `<p class="notice small">This account is blocked from automation.</p>`
        : `<button class="btn ${a.connected ? "" : "primary"}" data-ig="${esc(a.ig_user_id)}">${a.connected ? "Reconnect" : "Connect"}</button>`}
    </div>`).join("")}</div>`
    : `<div class="card pad empty"><h3>No Instagram professional account found</h3>
       <p>Your Instagram must be a Business or Creator account linked to a Facebook Page, and you must allow access to it in the Facebook window.</p>
       <a class="btn primary" href="/auth/login">Try again</a></div>`}`;
  $app.querySelectorAll("button[data-ig]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      const r = await api(`/api/connect/${encodeURIComponent(link)}`, { method: "POST", body: { ig_user_id: b.dataset.ig } });
      await loadMe();
      toast("Connected! Now tell us what to post.");
      location.hash = `#/a/${r.id}/settings`;
    } catch (e) {
      toast(e.message, true);
      b.disabled = false;
    }
  }));
}

async function viewAccount(id, tab) {
  if (!ME) return (location.hash = "#/login");
  let a;
  try {
    a = await api(`/api/accounts/${id}`);
  } catch (e) {
    $app.innerHTML = `<div class="card pad empty"><h3>${esc(e.message)}</h3><a class="btn" href="#/">Back</a></div>`;
    return;
  }
  const running = a.status === "active";
  $app.innerHTML = `
  <div class="acc-head">
    <div class="row">${avatar(a, true)}<div><h1>@${esc(a.ig_username)}</h1><div class="row small muted" style="margin-top:4px">${chip(a.status)} ${esc(a.page_name)} · ${num(a.followers)} followers</div></div></div>
    <div class="row">
      <button class="btn" id="preview">Make a preview</button>
      ${a.status === "error" ? `<a class="btn primary" href="/auth/login">Reconnect</a>`
        : `<button class="btn ${running ? "" : "primary"}" id="toggle">${running ? "Pause" : "Start automation"}</button>`}
    </div>
  </div>
  ${a.status === "error" ? `<p class="notice bad">${esc(a.status_note)}</p>` : ""}
  ${!running && a.missing.length ? `<p class="notice">Before starting, fill in: ${esc(a.missing.join(", "))}.</p>` : ""}
  <nav class="tabs">
    ${[["upcoming", "Upcoming"], ["history", "Published"], ["settings", "Settings"], ["insights", "Insights"]]
      .map(([k, l]) => `<a href="#/a/${a.id}/${k}" class="${tab === k ? "on" : ""}">${l}</a>`).join("")}
  </nav>
  <section id="tab"></section>`;
  document.getElementById("toggle")?.addEventListener("click", async (ev) => {
    ev.target.disabled = true;
    try {
      await api(`/api/accounts/${a.id}/status`, { method: "POST", body: { status: running ? "paused" : "active" } });
      toast(running ? "Paused" : "Automation started — posts are being planned");
      await loadMe();
      route();
    } catch (e) {
      toast(e.message, true);
      ev.target.disabled = false;
    }
  });
  document.getElementById("preview").addEventListener("click", async (ev) => {
    ev.target.disabled = true;
    try {
      await api(`/api/accounts/${a.id}/preview`, { method: "POST" });
      toast("Designing a preview… it appears under Upcoming in 2–4 minutes.");
      location.hash = `#/a/${a.id}/upcoming`;
    } catch (e) {
      toast(e.message, true);
    }
    ev.target.disabled = false;
  });
  const el = document.getElementById("tab");
  if (tab === "settings") return tabSettings(el, a);
  if (tab === "insights") return tabInsights(el, a);
  return tabPosts(el, a, tab === "history" ? "history" : "upcoming");
}

async function tabPosts(el, a, scope) {
  el.innerHTML = `<div class="loading">Loading posts…</div>`;
  const posts = await api(`/api/accounts/${a.id}/posts?scope=${scope}`);
  const tz = a.settings.timezone;
  if (!posts.length) {
    el.innerHTML = `<div class="card pad empty"><h3>${scope === "history" ? "Nothing published yet" : "No upcoming posts"}</h3>
      <p>${scope === "history" ? "Published posts will show up here with likes and reach." : a.status === "active" ? "Posts are planned up to 2 days ahead and designed a few hours before their time." : "Start the automation, or make a preview to see what posts will look like."}</p></div>`;
    return;
  }
  el.innerHTML = `<div class="posts">${posts.map((p) => {
    const media = p.media_url
      ? (p.kind === "reel" ? `<video src="${esc(p.media_url)}#t=2.2" controls preload="metadata" playsinline></video>` : `<img src="${esc(p.media_url)}" alt="" loading="lazy">`)
      : p.status === "rendering" ? `<div class="spinner" aria-label="Designing"></div>` : `<div>${p.status === "published" ? "Posted on Instagram" : "Designed shortly before its time"}</div>`;
    const canEdit = ["planned", "ready", "approved", "failed"].includes(p.status) && p.media_url;
    return `<article class="card post" data-id="${p.id}">
      <div class="media ${p.kind}">${media}<span class="kind">${p.kind === "reel" ? "Reel" : "Post"}</span></div>
      <div class="body">
        <div class="row between"><span class="when">${esc(fmtTime(p.slot_at, tz))}</span>${chip(p.status)}</div>
        ${p.topic ? `<div class="small muted">${esc(p.topic)}</div>` : ""}
        ${p.caption ? `<div class="cap">${esc(p.caption)}</div>` : ""}
        ${p.error ? `<div class="err">${esc(p.error)}</div>` : ""}
        ${p.status === "published" ? `<div class="metrics"><span>♥ ${num(p.likes)}</span><span>💬 ${num(p.comments)}</span><span>👁 ${num(p.views || p.reach)}</span></div>` : ""}
        <div class="actions">
          ${p.status === "ready" && p.slot_label !== "preview" ? `<button class="btn small primary" data-act="approve">Approve</button>` : ""}
          ${canEdit ? `<button class="btn small" data-act="edit">Edit</button>` : ""}
          ${["planned", "ready", "approved", "failed"].includes(p.status) && p.status !== "rendering" ? `<button class="btn small" data-act="regenerate">New version</button>` : ""}
          ${["planned", "ready", "approved"].includes(p.status) && p.slot_label !== "preview" ? `<button class="btn small ghost danger" data-act="skip">Skip</button>` : ""}
          ${p.status === "skipped" && scope === "upcoming" ? `<button class="btn small" data-act="unskip">Restore</button>` : ""}
          ${p.permalink ? `<a class="btn small" href="${esc(p.permalink)}" target="_blank" rel="noopener">Open on Instagram</a>` : ""}
        </div>
      </div></article>`;
  }).join("")}</div>`;
  el.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", async () => {
    const id = b.closest(".post").dataset.id;
    const post = posts.find((x) => String(x.id) === id);
    if (b.dataset.act === "edit") return editPost(post, () => tabPosts(el, a, scope));
    b.disabled = true;
    try {
      await api(`/api/posts/${id}/${b.dataset.act}`, { method: "POST", body: {} });
      toast({ approve: "Approved — it will go out on time", skip: "Skipped", unskip: "Restored", regenerate: "Making a new version (2–4 min)…" }[b.dataset.act]);
      tabPosts(el, a, scope);
    } catch (e) {
      toast(e.message, true);
      b.disabled = false;
    }
  }));
  if (posts.some((p) => p.status === "rendering")) setTimeout(() => location.hash.includes(`/a/${a.id}`) && tabPosts(el, a, scope), 30000);
}

function editPost(p, done) {
  const texts = p.content.texts || [];
  $modal.innerHTML = `<form class="pad" method="dialog">
    <h2>Edit ${p.kind === "reel" ? "Reel" : "post"}</h2>
    <p class="small muted">Put *stars* around the words to highlight. Changing the text designs the ${p.kind === "reel" ? "Reel" : "image"} again.</p>
    ${p.kind === "reel" ? `<label>Opening lines (first 3 seconds)<textarea name="hook" rows="3">${esc(p.content.hook || "")}</textarea></label>` : ""}
    ${texts.map((t, i) => `<label>${p.kind === "reel" ? `Part ${i + 1}` : "Text"}<textarea name="t${i}" rows="4">${esc(t)}</textarea></label>`).join("")}
    <label>Caption<textarea name="caption" rows="6">${esc(p.caption)}</textarea></label>
    <div class="row between"><button class="btn ghost" value="cancel">Cancel</button>
      <div class="row"><button class="btn" value="caption">Save caption only</button><button class="btn primary" value="all">Save & redesign</button></div></div>
  </form>`;
  $modal.showModal();
  $modal.querySelector("form").addEventListener("submit", async (ev) => {
    const how = ev.submitter?.value;
    if (how === "cancel") return;
    const f = new FormData(ev.target);
    const body = { caption: f.get("caption") };
    if (how === "all") {
      body.texts = texts.map((_, i) => f.get(`t${i}`));
      if (p.kind === "reel") body.hook = f.get("hook");
    }
    try {
      await api(`/api/posts/${p.id}/edit`, { method: "POST", body });
      toast(how === "all" ? "Saved — redesigning (2–4 min)…" : "Caption saved");
      done();
    } catch (e) {
      toast(e.message, true);
    }
  }, { once: true });
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const ZONES = ["Asia/Kolkata", "Asia/Dubai", "Asia/Karachi", "Asia/Dhaka", "Asia/Kathmandu", "Asia/Singapore", "Europe/London", "America/New_York", "America/Los_Angeles", "Australia/Sydney"];

function tabSettings(el, a) {
  const s = a.settings;
  const o = ME.options;
  const sel = (name, map, val) => `<select name="${name}">${Object.entries(map).map(([k, l]) => `<option value="${esc(k)}" ${k === val ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
  const slotRow = (sl) => `<div class="slot">
    <input type="time" name="time" value="${esc(sl.time)}" required>
    <select name="kind"><option value="image" ${sl.kind === "image" ? "selected" : ""}>Photo post</option><option value="reel" ${sl.kind === "reel" ? "selected" : ""}>Reel (35 s)</option></select>
    <input type="text" name="topic" value="${esc(sl.topic)}" placeholder="Topic for this time, e.g. good morning + devotion" maxlength="120">
    <button type="button" class="btn small ghost danger" data-del title="Remove">✕</button></div>`;
  el.innerHTML = `<form class="form" id="sf">
    <div class="card pad section">
      <h3>Quick start</h3><p>Fill everything from a template, then adjust.</p>
      <div class="row">${Object.entries(o.presets).map(([k, p]) => `<button type="button" class="btn small" data-preset="${esc(k)}">${esc(p.label)}</button>`).join("")}</div>
    </div>
    <div class="card pad section">
      <h3>About the page</h3><p>The AI writes every post from this, so be specific.</p>
      <div class="fields">
        <label class="full">What is the page about?<textarea name="about" maxlength="600" placeholder="e.g. Hindi quotes about life, family and devotion for people who love shayari">${esc(s.about)}</textarea></label>
        <label>Who follows it?<input type="text" name="audience" value="${esc(s.audience)}" maxlength="200" placeholder="e.g. Hindi-speaking adults, 18–45"></label>
        <label>Language${sel("language", o.languages, s.language)}</label>
        <label>Tone<select name="tone">${o.tones.map((t) => `<option ${t === s.tone ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>
        <label>Post type${sel("style", o.styles, s.style)}</label>
        <label class="full">Never post about <span class="hint">Optional: topics or words to avoid</span><input type="text" name="avoid" value="${esc(s.avoid)}" maxlength="300"></label>
      </div>
    </div>
    <div class="card pad section">
      <h3>When to post</h3><p>Each time can be a photo post or a 35-second Reel with music, with its own topic.</p>
      <div class="fields" style="margin-bottom:14px">
        <label>Time zone<select name="timezone">${[...new Set([s.timezone, ...ZONES])].map((z) => `<option ${z === s.timezone ? "selected" : ""}>${esc(z)}</option>`).join("")}</select></label>
        <div><div style="font-weight:600;margin-bottom:6px">Days</div><div class="days">${DAYS.map((d, i) => `<label><input type="checkbox" name="day" value="${i}" ${s.days.includes(i) ? "checked" : ""}><span>${d}</span></label>`).join("")}</div></div>
      </div>
      <div class="slots" id="slots">${s.slots.map(slotRow).join("")}</div>
      <button type="button" class="btn small" id="addslot" style="margin-top:10px">+ Add a time</button>
    </div>
    <div class="card pad section">
      <h3>Look & caption</h3><p>Brand colour highlights the key words. The watermark appears on every post.</p>
      <div class="fields">
        <label>Watermark<input type="text" name="watermark" value="${esc(s.brand.watermark)}" maxlength="40" placeholder="@${esc(a.ig_username)}"></label>
        <label>Highlight colour<span class="color"><input type="color" name="color" value="${esc(s.brand.color)}"><span class="small muted">${esc(s.brand.color)}</span></span></label>
        <label class="full">Your hashtags <span class="hint">Added to every caption, plus a few the AI picks</span><input type="text" name="hashtags" value="${esc(s.brand.hashtags)}" maxlength="400" placeholder="#yourbrand #city"></label>
        <label class="full">Call to action <span class="hint">Optional; a friendly default is used otherwise</span><input type="text" name="cta" value="${esc(s.brand.cta)}" maxlength="200" placeholder="Follow for daily quotes 🙏"></label>
      </div>
    </div>
    <div class="card pad section">
      <h3>Approval</h3>
      <label class="toggle"><input type="checkbox" name="approval" ${s.approval ? "checked" : ""}> Show me each post first — publish only after I approve</label>
      <p class="small muted" style="margin:8px 0 0">With approval on, posts are designed a day ahead. Posts not approved in time are skipped.</p>
    </div>
    <div class="savebar"><button type="button" class="btn ghost danger" id="remove">Disconnect account</button><button class="btn primary" type="submit">Save settings</button></div>
  </form>`;
  const slots = el.querySelector("#slots");
  const wireDel = () => slots.querySelectorAll("[data-del]").forEach((b) => (b.onclick = () => b.closest(".slot").remove()));
  wireDel();
  el.querySelector("#addslot").onclick = () => {
    slots.insertAdjacentHTML("beforeend", slotRow({ time: "12:00", kind: "image", topic: "" }));
    wireDel();
  };
  el.querySelectorAll("[data-preset]").forEach((b) => (b.onclick = () => {
    const p = o.presets[b.dataset.preset].settings;
    const merged = { ...s, ...p, brand: { ...s.brand, ...(p.brand || {}) }, about: p.about || s.about, audience: p.audience || s.audience };
    tabSettings(el, { ...a, settings: merged });
    toast("Template applied — review and save");
  }));
  el.querySelector("input[type=color]").oninput = (e) => (e.target.nextElementSibling.textContent = e.target.value);
  el.querySelector("#remove").onclick = async () => {
    if (!confirm(`Disconnect @${a.ig_username}? Its planned posts will be deleted. Nothing is removed from Instagram.`)) return;
    try {
      await api(`/api/accounts/${a.id}`, { method: "DELETE" });
      await loadMe();
      toast("Disconnected");
      location.hash = "#/";
    } catch (e) {
      toast(e.message, true);
    }
  };
  el.querySelector("#sf").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const f = new FormData(ev.target);
    const body = {
      about: f.get("about"), audience: f.get("audience"), language: f.get("language"), tone: f.get("tone"), style: f.get("style"),
      avoid: f.get("avoid"), timezone: f.get("timezone"), approval: f.get("approval") === "on",
      days: f.getAll("day").map(Number),
      slots: [...slots.querySelectorAll(".slot")].map((r) => ({
        time: r.querySelector("[name=time]").value, kind: r.querySelector("[name=kind]").value, topic: r.querySelector("[name=topic]").value,
      })),
      brand: { watermark: f.get("watermark"), color: f.get("color"), hashtags: f.get("hashtags"), cta: f.get("cta") },
    };
    const btn = ev.submitter;
    btn.disabled = true;
    try {
      const r = await api(`/api/accounts/${a.id}/settings`, { method: "PUT", body });
      await loadMe();
      toast(r.missing.length ? "Saved. Still needed: " + r.missing.join(", ") : a.status === "active" ? "Saved — new schedule is live" : "Saved. Press “Start automation” when ready.");
      viewAccount(a.id, "settings");
    } catch (e) {
      toast(e.message, true);
    }
    btn.disabled = false;
  });
}

async function tabInsights(el, a) {
  el.innerHTML = `<div class="loading">Loading…</div>`;
  const d = await api(`/api/accounts/${a.id}/stats`);
  const t = d.totals || {};
  const pts = d.days.map((x) => x.followers);
  let chart = `<p class="muted small">Follower history appears after the first daily check.</p>`;
  if (pts.length > 1) {
    const min = Math.min(...pts), max = Math.max(...pts), span = Math.max(1, max - min);
    const path = pts.map((v, i) => `${(i / (pts.length - 1)) * 600},${150 - ((v - min) / span) * 130}`).join(" L");
    chart = `<svg class="chart" viewBox="0 0 600 160" preserveAspectRatio="none" role="img" aria-label="Followers over time">
      <path d="M${path}" fill="none" stroke="var(--accent)" stroke-width="3" vector-effect="non-scaling-stroke"/></svg>
      <div class="row between small muted"><span>${esc(d.days[0].day)}: ${num(pts[0])}</span><span>${esc(d.days.at(-1).day)}: ${num(pts.at(-1))}</span></div>`;
  }
  el.innerHTML = `<div class="stack">
    <div class="kpis">
      <div class="card kpi"><b>${num(d.followers)}</b><span>followers</span></div>
      <div class="card kpi"><b>${num(t.posts)}</b><span>posts in 30 days</span></div>
      <div class="card kpi"><b>${num(t.likes)}</b><span>likes</span></div>
      <div class="card kpi"><b>${num(t.comments)}</b><span>comments</span></div>
      <div class="card kpi"><b>${num(t.views || t.reach)}</b><span>views</span></div>
    </div>
    <div class="card pad"><h3>Followers</h3>${chart}</div>
    <div class="card pad"><h3>Best posts</h3>${d.top.length ? `<ul class="events">${d.top.map((p) => `<li><time>${esc(fmtTime(p.slot_at, a.settings.timezone))}</time><span>${esc((p.content.texts || [""])[0].replace(/\*/g, "").slice(0, 90))} — ♥ ${num(p.likes)} · 💬 ${num(p.comments)}${p.permalink ? ` · <a href="${esc(p.permalink)}" target="_blank" rel="noopener">open</a>` : ""}</span></li>`).join("")}</ul>` : `<p class="muted small">No published posts yet.</p>`}</div>
    <div class="card pad"><h3>Activity</h3><ul class="events">${d.events.map((e) => `<li class="${esc(e.level)}"><time>${esc(ago(e.created_at))}</time><span>${esc(e.message)}</span></li>`).join("") || "<li>No activity yet.</li>"}</ul></div>
  </div>`;
}

// ------------------------------------------------------------------ router

async function route() {
  const [path, query] = (location.hash.slice(1) || "/").split("?");
  const params = new URLSearchParams(query || "");
  const parts = path.split("/").filter(Boolean);
  if (ME === null && parts[0] !== "login") await loadMe();
  if (parts[0] === "login" || !ME) {
    if (ME && parts[0] === "login") return (location.hash = "#/");
    nav();
    return viewLogin(params);
  }
  if (parts[0] === "connect" && parts[1]) return viewConnect(parts[1]);
  if (parts[0] === "a" && parts[1]) return viewAccount(parts[1], parts[2] || "upcoming");
  return viewHome();
}

window.addEventListener("hashchange", route);
route();
