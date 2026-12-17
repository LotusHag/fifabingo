# FIFA Bingo

Bingo for Pro Clubs nights: put in the group's catchphrases, start a night, and everyone gets their own card by name. A shared leaderboard shows how far everyone is.

- **Site:** https://fifabingo.lotushag.com (served by the Worker from `docs/`; a copy also runs on https://lotushag.github.io/fifabingo/)
- **API:** `/api/*` on the same Worker (`fifabingo-api`, Cloudflare + D1 database `fifabingo`, in `worker/`)

The site is static; quotes, nights and cards live in D1. Every API call needs the password, which is the Worker secret `PASSWORD` (case-insensitive).

## Changing things

```sh
cd worker
npm install
npx wrangler deploy                      # deploy the API
npx wrangler secret put PASSWORD         # change the password
npx wrangler d1 execute fifabingo --remote --command "SELECT * FROM quotes"
```

`npx wrangler deploy` in `worker/` puts both the site and the API live; a push to `main` updates the GitHub Pages copy. The subdomain is claimed in `worker/wrangler.toml`, following the lotushag.com convention.
