# Zindagi Studio

Instagram on autopilot for many accounts. Clients log in with Facebook, connect an Instagram professional
account, say what the page is about, which language, how many posts and Reels a day and at what times — and
the Studio writes, designs and publishes every post. Built entirely on free tiers.

```
Browser ──► Cloudflare Worker (website, API, encrypted tokens, scheduler every 10 min)
                 │  D1 database · KV for media files
                 │  dispatches ──► GitHub Actions "Design posts" (Gemini writes, Pillow/ffmpeg design)
                 │                    └─ uploads image / Reel back to the Worker (GitHub OIDC auth)
                 └──► Instagram Graph API: container ➜ publish at the slot time
```

## What it does

* **Login with Facebook**, pick which Instagram accounts to automate (owner sees all, clients see theirs).
* **Settings per account**: about the page, audience, language (Hindi, Hinglish, English, Marathi), tone,
  post type, days, any number of posting times — each a photo post or a 35-second "3 things" Reel with music
  and its own topic — brand colour, watermark, hashtags, call-to-action, words to avoid.
* **Approval mode**: posts are designed a day ahead and wait for *Approve*; or they go out automatically.
* **Edit** texts/caption, **New version**, **Skip**, **Make a preview** any time.
* **Never repeats**: every text written for an account is remembered and near-duplicates are rejected.
* **Insights**: followers per day, likes, comments, views, best posts, activity log.
* Tokens are AES-GCM encrypted in D1; the key exists only as a Worker secret. `xpertwebcoder` is blocked by default
  (`BLOCKED_USERNAMES`).

## One-time setup

1. **Cloudflare** (free, no card): create an account. Then *My Profile → API Tokens → Create Token →
   "Edit Cloudflare Workers"* template, and add **D1: Edit** permission. Note your **Account ID**.
2. **GitHub** repository secrets (*Settings → Secrets and variables → Actions*):
   | name | value |
   |---|---|
   | `CLOUDFLARE_API_TOKEN` | token from step 1 |
   | `CLOUDFLARE_ACCOUNT_ID` | account id from step 1 |
   | `META_APP_SECRET` | Meta app → App settings → Basic → App secret |
   | `GEMINI_API_KEY` | free key from aistudio.google.com/apikey |
   | `STUDIO_GH_TOKEN` | fine-grained token for **this repo only**, permission *Actions: Read and write* |

   Repository **variable** `META_APP_ID` (optional `OWNER_FB_ID`).
3. Run **Actions → Deploy Studio**. It creates the database and storage, deploys, and prints the Studio address
   and the redirect URI.
4. **Meta app** → *Facebook Login for Business → Settings → Valid OAuth Redirect URIs*: add
   `https://zindagi-studio.<your-subdomain>.workers.dev/auth/callback`.
5. While the Meta app is in Development mode, add each client as a **Tester** (*App roles → Roles*); they accept
   the invite at developers.facebook.com. For anyone-can-join, complete Business Verification and App Review.

## Free-tier limits (roughly)

| service | free | Studio use per account per day |
|---|---|---|
| Cloudflare Workers / D1 / KV | 100k requests, 5 GB, 1k KV writes | ~200 requests, 2 KV writes per post |
| GitHub Actions (public repo) | unlimited minutes | ~1 min per post, ~1 min per Reel |
| Gemini API | daily request quota per project | ~1–2 requests per post |
| Instagram | 100 API posts per account | as configured |

## Local development

```bash
npm install
printf 'DEV_LOGIN=1\nENC_KEY=%s\nRENDER_KEY=local\nBASE_URL=http://localhost:8787\nMETA_APP_ID=0\n' "$(openssl rand -base64 32)" > .dev.vars
npx wrangler d1 migrations apply zindagi-studio --local
npx wrangler dev            # open http://localhost:8787 → "Local demo login"
python renderer/render.py --offline job.json   # design one post without the network
```

Code: MIT. Fonts: SIL Open Font License (see `renderer/fonts`).
