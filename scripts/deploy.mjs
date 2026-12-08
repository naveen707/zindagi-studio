// Deploys the Studio to Cloudflare from GitHub Actions, creating everything it needs on the first run.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";

const WORKER = "app";                 // https://app.<subdomain>.workers.dev
const SUBDOMAIN = "aipostsocial";      // wanted workers.dev subdomain
const OLD_WORKERS = ["zindagi-studio"]; // earlier names, removed after a successful deploy
const NAME = "zindagi-studio";         // database name (kept so data stays)
const KV_TITLE = "zindagi-studio-media";
const env = process.env;
const need = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "META_APP_ID", "META_APP_SECRET", "STUDIO_GH_TOKEN", "GH_REPO"];
const missing = need.filter((k) => !env[k]);
if (missing.length) {
  console.error(`Missing repository secrets/variables: ${missing.join(", ")}`);
  process.exit(1);
}

const wr = (args, opts = {}) => execFileSync("npx", ["wrangler", ...args], { encoding: "utf8", env: { ...env, CI: "true" }, ...opts });

async function cf(method, path, body) {
  const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}${path}`, {
    method, headers: { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok && j.success !== false, status: r.status, result: j.result, errors: j.errors };
}

// 1. workers.dev address (a new Cloudflare account has none yet)
let sub = await cf("GET", "/workers/subdomain");
if (!sub.ok || sub.result?.subdomain !== SUBDOMAIN) {
  const want = await cf("PUT", "/workers/subdomain", { subdomain: SUBDOMAIN });
  if (want.ok) sub = want;
  else console.log(`Could not use subdomain "${SUBDOMAIN}" (${JSON.stringify(want.errors)}); keeping the current one.`);
}
if (!sub.result?.subdomain) {
  sub = await cf("PUT", "/workers/subdomain", { subdomain: `${SUBDOMAIN}-${randomBytes(3).toString("hex")}` });
  if (!sub.ok) throw new Error(`Could not create a workers.dev subdomain: ${JSON.stringify(sub.errors)}`);
}
const BASE_URL = `https://${WORKER}.${sub.result.subdomain}.workers.dev`;
console.log("AiPostSocial address:", BASE_URL);

// 2. database
let dbs = JSON.parse(wr(["d1", "list", "--json"]));
let db = dbs.find((d) => d.name === NAME);
if (!db) {
  wr(["d1", "create", NAME], { stdio: "inherit" });
  dbs = JSON.parse(wr(["d1", "list", "--json"]));
  db = dbs.find((d) => d.name === NAME);
}

// 3. media storage
const kvList = async () => (await cf("GET", "/storage/kv/namespaces?per_page=100")).result || [];
let kv = (await kvList()).find((n) => n.title === KV_TITLE);
if (!kv) {
  const r = await cf("POST", "/storage/kv/namespaces", { title: KV_TITLE });
  if (!r.ok) throw new Error(`Could not create KV: ${JSON.stringify(r.errors)}`);
  kv = r.result;
}

// 4. config with the real ids (CI copy only; the committed file keeps placeholders)
let toml = readFileSync("wrangler.toml", "utf8");
toml = toml.replace(/database_id = ".*"/, `database_id = "${db.uuid}"`).replace(/(\[\[kv_namespaces\]\][^\[]*?id = )".*"/, `$1"${kv.id}"`);
writeFileSync("wrangler.toml", toml);

// 5. tables
wr(["d1", "migrations", "apply", NAME, "--remote"], { stdio: "inherit" });

// 6. deploy
const vars = { BASE_URL, META_APP_ID: env.META_APP_ID, GH_REPO: env.GH_REPO };
if (env.OWNER_FB_ID) vars.OWNER_FB_ID = env.OWNER_FB_ID;
wr(["deploy", ...Object.entries(vars).flatMap(([k, v]) => ["--var", `${k}:${v}`])], { stdio: "inherit" });

// 6b. remove the Worker under its old name (otherwise its scheduler would also run)
for (const old of OLD_WORKERS) {
  const r = await cf("DELETE", `/workers/scripts/${old}?force=true`);
  if (r.ok) console.log(`Removed old Worker "${old}"`);
}

// 7. secrets (the token encryption key is created once and never leaves Cloudflare)
let have = [];
try {
  have = JSON.parse(wr(["secret", "list", "--format", "json"])).map((s) => s.name);
} catch { /* first deploy */ }
const secrets = { META_APP_SECRET: env.META_APP_SECRET, GH_TOKEN: env.STUDIO_GH_TOKEN };
if (!have.includes("ENC_KEY")) secrets.ENC_KEY = randomBytes(32).toString("base64");
writeFileSync("/tmp/secrets.json", JSON.stringify(secrets));
try {
  wr(["secret", "bulk", "/tmp/secrets.json"], { stdio: "inherit" });
} finally {
  rmSync("/tmp/secrets.json", { force: true });
}

console.log("\n==============================================");
console.log("AiPostSocial is live:   ", BASE_URL);
console.log("Meta → Facebook Login → Valid OAuth Redirect URI:");
console.log("                        ", `${BASE_URL}/auth/callback`);
console.log("==============================================");
