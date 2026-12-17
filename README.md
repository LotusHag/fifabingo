# FIFA Bingo

Bingo for Pro Clubs nights: put in the group's catchphrases, start a night, and everyone gets their own card by name. A shared leaderboard shows how far everyone is.

- **Site:** https://lotushag.github.io/fifabingo/ (GitHub Pages, served from `docs/`)
- **API:** https://fifabingo-api.maurits-hag.workers.dev (Cloudflare Worker + D1 database `fifabingo`, in `worker/`)

The site is static; quotes, nights and cards live in D1. Every API call needs the password, which is the Worker secret `PASSWORD` (case-insensitive).

## Changing things

```sh
cd worker
npm install
npx wrangler deploy                      # deploy the API
npx wrangler secret put PASSWORD         # change the password
npx wrangler d1 execute fifabingo --remote --command "SELECT * FROM quotes"
```

The frontend deploys with a push to `main`. If the site moves to another domain, add it to `ALLOWED_ORIGINS` in `worker/wrangler.toml`.
