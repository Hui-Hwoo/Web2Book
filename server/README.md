# Web2Book API

Cloudflare Worker behind the Web2Book extension. It signs users in with Google, gives each new account `INITIAL_CREDITS`, and proxies the two Context.dev calls the extension needs (find links, read an article). Each call is charged against the user's credits, using the credits Context.dev actually billed. Users can ask for more credits from the extension; you get an email and grant them with one command.

The Context.dev key exists only as a Worker secret. It is never in the extension or in git.

## Endpoints

| Method and path | Auth | Purpose |
| - | - | - |
| `POST /v1/auth/google` | none | `{ idToken, nonce }` from Google → `{ token, user }` |
| `GET /v1/me` | session | Email, credits, usage, pending request |
| `POST /v1/links` | session | `{ url, expand?, mainContentOnly? }` → links on the page |
| `POST /v1/article` | session | `{ url, mainContentOnly? }` → page HTML and metadata |
| `POST /v1/credit-requests` | session | `{ message }` → records a request and emails you |

Error codes:
- `401`: not signed in, or the session expired.
- `402 INSUFFICIENT_CREDITS`: the balance is too low.
- `403 FORBIDDEN_OPTION`: the request sent an option outside the allowlist.
- `429`: the per-user rate limit was hit.

Credits are reserved atomically before calling Context.dev, so parallel requests can't overspend. They are refunded if Context.dev fails.

## One-time setup

You need a Google Cloud project, a Cloudflare account, and a domain on Cloudflare (for email).

### 1. Google OAuth client
1. In [Google Cloud Console](https://console.cloud.google.com/apis/credentials), open **OAuth consent screen**. Choose user type *External*, add the app name and your email, and publish it ("In production"). Only the `openid`, `email`, and `profile` scopes are used, so Google doesn't need to verify the app.
2. Go to **Credentials → Create credentials → OAuth client ID** and choose type **Web application**.
3. Under **Authorized redirect URIs**, add:
   `https://ailaapjclfcgadoeaahldipjachploik.chromiumapp.org/`
   This is the pinned ID of the unpacked extension (the `key` in `manifest.json`). After the first Web Store upload, also add `https://<store-extension-id>.chromiumapp.org/`.
4. Copy the client ID into **both** `server/wrangler.toml` (`GOOGLE_CLIENT_ID`) and `src/shared/config.js` (`googleClientId`).

### 2. Cloudflare Worker and database
```bash
cd server
npm install
npx wrangler login
npx wrangler d1 create web2book          # copy database_id into wrangler.toml
npm run db:migrate:remote
npx wrangler secret put CONTEXT_DEV_API_KEY
openssl rand -hex 32 | npx wrangler secret put SESSION_SECRET
```

### 3. Email notifications (Cloudflare Email Routing)
1. In the Cloudflare dashboard, open your domain → **Email → Email Routing** and enable it.
2. Under **Destination addresses**, add your inbox and click the verification link Cloudflare sends.
3. In `wrangler.toml`, set:
   - `ADMIN_EMAIL` and `[[send_email]] destination_address` to that inbox (they must match).
   - `NOTIFY_FROM` to an address on the domain, such as `web2book@yourdomain.com`.

### 4. Deploy
```bash
npm run deploy      # prints https://web2book-api.<subdomain>.workers.dev
```
Put that URL into `src/shared/config.js` (`apiBase`), then reload the extension.

## Day to day

```bash
npm run admin -- requests --remote                  # pending credit requests
npm run admin -- grant someone@gmail.com 300 --remote
npm run admin -- reject 12 --remote
npm run admin -- users --remote
npm run admin -- usage someone@gmail.com --remote
npm run admin -- set someone@gmail.com 0 --remote   # set a balance exactly
```
To change the starting credits for new accounts, edit `INITIAL_CREDITS` in `wrangler.toml` and run `npm run deploy`.

## Development

```bash
npm test    # spins up the Worker locally against a fake Google + fake Context.dev
npm run dev # local Worker; put secrets in .dev.vars (gitignored), add DEV_LOGIN=1 for /v1/auth/dev
```
`POST /v1/auth/dev` signs in as any email without Google. It only works when `DEV_LOGIN=1` **and** the request is to localhost, so it is never reachable on the deployed Worker.
