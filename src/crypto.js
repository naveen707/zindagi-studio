// AES-GCM for tokens at rest, SHA-256 for session hashes, HMAC for Meta's appsecret_proof.

const enc = new TextEncoder();
const dec = new TextDecoder();

const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

let cachedKey = null;
let cachedRaw = null;

async function aesKey(env) {
  if (!env.ENC_KEY) throw new Error("ENC_KEY secret is not set");
  if (cachedKey && cachedRaw === env.ENC_KEY) return cachedKey;
  const raw = unb64(env.ENC_KEY);
  if (raw.length !== 32) throw new Error("ENC_KEY must be 32 bytes, base64");
  cachedKey = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  cachedRaw = env.ENC_KEY;
  return cachedKey;
}

export async function encrypt(env, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(env), enc.encode(text));
  return `v1.${b64(iv)}.${b64(ct)}`;
}

export async function decrypt(env, blob) {
  const [v, iv, ct] = String(blob).split(".");
  if (v !== "v1") throw new Error("unknown token format");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await aesKey(env), unb64(ct));
  return dec.decode(pt);
}

export async function sha256(text) {
  const h = await crypto.subtle.digest("SHA-256", enc.encode(text));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(text));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Constant-time string compare for shared secrets. */
export function safeEqual(a, b) {
  a = String(a || "");
  b = String(b || "");
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0 && a.length > 0;
}
