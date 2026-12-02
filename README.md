# rustytracking — lightweight, self-hosted Umami alternative in Rust

Lightweight, privacy-friendly, self-hosted web analytics in Rust — a drop-in
replacement for the core of [Umami](https://umami.is). A cookie-free, GDPR-friendly
Google Analytics alternative that runs as one small Docker container with SQLite,
using a few MB of RAM instead of hundreds.

![Website overview: visitors, views, bounce rate, chart, pages, referrers, browsers, countries, world map](docs/screenshots/overview.png)

* **Umami-compatible tracking.** Same `script.js`, same `POST /api/send` protocol,
  same `data-*` attributes, `umami.track()` and `umami.identify()`. Point your
  existing snippet at rustytracking and keep your website IDs.
* **Small footprint.** One ~10 MB static binary with the dashboard embedded.
  ~8 MB RAM idle, ~50 MB under sustained load. No Node.js, no Postgres, no Redis.
* **Stats live on disk.** Everything is stored in one SQLite file (WAL mode).
  Only a bounded page cache is kept in memory; dashboards read from disk.
* **Scales on ingest.** Requests are validated in parallel and handed to a single
  writer thread that commits events in large batches. A local benchmark reached
  ~8,000 events/s (limited by the load generator) with ~125 bytes of disk per event.
* **No cookies, no stored IPs.** Visitors are identified by a salted hash that
  rotates monthly (like Umami), so sessions cannot be linked across salt periods.

What is included: websites, overview (visitors, visits, views, bounce rate, visit
duration, chart, pages/entry/exit/titles, referrers/channels/UTM, browsers/OS/devices/
screens/languages, countries/regions/cities, world map, weekly heatmap), events with
properties, sessions with per-visitor activity and properties, realtime, filters,
date ranges with comparison, users, optional domain allow-list per website, data
retention.

Deliberately left out: performance/web-vitals, error tracking, session replays,
heatmaps, goals, funnels, journeys, retention reports, boards, links, pixels, teams.
(Umami trackers that send performance or error payloads keep working; those payloads
are accepted and dropped.)

## Screenshots

| | |
|---|---|
| ![All websites with 24h sparklines and online visitors](docs/screenshots/websites.png) | ![Realtime view with live activity feed](docs/screenshots/realtime.png) |
| **Websites** – every site at a glance | **Realtime** – who is on your site right now |
| ![Sessions list with location, browser, OS and device](docs/screenshots/sessions.png) | ![Custom events chart and activity log](docs/screenshots/events.png) |
| **Sessions** – visitors with location, browser, OS, device | **Events** – custom events and properties |

*Screenshots show generated demo data.*

## Quick start (Docker)

```bash
docker run -d --name rustytracking -p 3000:3000 \
  -e APP_SECRET="$(openssl rand -hex 32)" \
  -e DEFAULT_ADMIN_PASSWORD="choose-a-password" \
  -v rustytracking-data:/app/data \
  ghcr.io/batscs/rustytracking:latest
```

Open `http://localhost:3000`, log in as `admin` (password from
`DEFAULT_ADMIN_PASSWORD`, default `umami` like Umami — change it right away),
add a website and copy the tracking code:

```html
<script defer src="https://stats.example.com/script.js" data-website-id="YOUR-WEBSITE-ID"></script>
```

See `docker-compose.yml` for a compose setup. The image is built for `linux/amd64`
and `linux/arm64` by `.github/workflows/docker.yml` and pushed to GHCR on every push
to `main` and on `v*` tags.

## Migrating from Umami

rustytracking can replace the container behind `umami.example.com` without touching
any tracked website. Website IDs, the tracker URL and the `/api/send` protocol stay
the same.

### 1. Import your history (optional)

Create a plain SQL dump of the Umami PostgreSQL database (Umami v2 or v3):

```bash
mkdir umami-import
docker compose exec -T db pg_dump -U umami umami | gzip > umami-import/umami.sql.gz
```

Mount the folder at `/app/import` (or set `UMAMI_IMPORT_PATH` to a file or folder):

```yaml
    volumes:
      - rustytracking-data:/app/data
      - ./umami-import:/app/import:ro
```

On start, rustytracking imports users (logins keep working, the hashes are
compatible), websites (same IDs), sessions, page views, custom events, event data and
session data in the background while it already accepts traffic. Progress is shown in
**Settings → Websites** and in the logs. Each dump file is imported once; an
interrupted import resumes where it stopped. Performance, link and pixel events are
skipped. Plain dumps (`.sql` or `.sql.gz`) are supported, custom-format dumps (`-Fc`)
are not.

### 2. Keep visitors in the same sessions

Set `APP_SECRET` to the value your Umami used (Umami falls back to `DATABASE_URL`
when `APP_SECRET` is unset). rustytracking derives session and visit IDs exactly like
Umami, so returning visitors continue their sessions instead of being counted twice.

### 3. Switch traffic over

Point `umami.example.com` (DNS or reverse proxy) at rustytracking. Websites that were
not in the dump can be picked up with **discover mode**:

* Turn on **Settings → Websites → Discover website IDs** (or start with
  `DISCOVER_WEBSITES=true`).
* Every unknown website ID that sends events shows up under *Discovered websites*
  with its hostname and visitor count. Its data is stored from the first request.
* **Approve** turns it into a normal website (you choose the name); **Dismiss**
  deletes what was collected and ignores that ID from then on.
* Turn discovery off when you are done. Unapproved websites stop collecting then,
  and at most 50 can be pending at once, so the public endpoint cannot be abused to
  create websites.

You can also add a website by hand and paste an existing Umami website ID into the
optional *Website ID* field.

## Restricting a website to its domains

A website ID is public — it sits in your page source. Anyone could send fake events
with it. In **Settings → Websites → (website) → Allowed domains** you can restrict
collection to hostnames such as `example.com` (also matches `www.example.com`) or
`*.example.com` (apex and all subdomains). Events are then rejected unless both the
reported page hostname and the browser's `Origin` header match.

This stops other websites from embedding your ID. It cannot stop someone who forges
requests with a script (they can set any header), which no analytics tool can fully
prevent.

## Configuration

All settings are environment variables. Names match Umami where an equivalent exists.

| Variable | Default | Description |
| --- | --- | --- |
| `APP_SECRET` | generated, stored in `DATA_DIR/.app_secret` | Signs login tokens and salts visitor hashes. Keep it stable. |
| `PORT` | `3000` | HTTP port. |
| `HOSTNAME` | `0.0.0.0` | Listen address (IP). |
| `DATA_DIR` | `./data` (`/app/data` in Docker) | Where the database lives. |
| `DATABASE_PATH` | `DATA_DIR/rustytracking.db` | SQLite file. |
| `DEFAULT_ADMIN_PASSWORD` | `umami` | Password of the `admin` user created on first start. |
| `TRACKER_SCRIPT_NAME` | `script.js` | Comma-separated names to serve the tracker under (helps against ad blockers). |
| `COLLECT_API_ENDPOINT` | `/api/send` | Additional collection path, baked into the served tracker. |
| `COLLECT_API_HOST` | – | Absolute host baked into the tracker, if the collector runs elsewhere. |
| `GEOLITE_DB_PATH` | `/app/geo/GeoLite2-City.mmdb` in Docker | MaxMind database for country/region/city. |
| `SKIP_LOCATION_HEADERS` | off | Ignore Cloudflare/Vercel/CloudFront location headers. |
| `CLIENT_IP_HEADER` | – | Header that carries the real client IP (checked first). |
| `IGNORE_IP` | – | Comma-separated IPs/CIDRs to ignore, e.g. your office. |
| `DISABLE_BOT_CHECK` | off | Accept bot user agents. |
| `SALT_ROTATION` | monthly | `daily`, `weekly`, `monthly` or a fixed string (no rotation). |
| `ENABLE_CLIENT_SALT` | off | Mix the tracker's `data-salt` into session hashes. |
| `REMOVE_TRAILING_SLASH` | off | Store `/about/` as `/about`. |
| `DATA_RETENTION_DAYS` | – | Delete events older than N days (checked every 6 h). |
| `SQLITE_CACHE_MB` | `16` | Page cache of the writer connection (readers get a quarter each). |
| `READ_CONNECTIONS` | `4` | Concurrent dashboard queries. |
| `UMAMI_IMPORT_PATH` | `/app/import` if it exists | `pg_dump` file or folder to import from Umami once. |
| `DISCOVER_WEBSITES` | off | Initial state of discover mode (the dashboard setting wins once changed). |
| `RUST_LOG` | `info` | Log level. |

Put rustytracking behind a reverse proxy (Caddy, Traefik, nginx) for TLS. The real
client IP is read from `CF-Connecting-IP`, `X-Real-IP`, `X-Forwarded-For` and friends.

## Privacy

* No cookies or local storage on tracked sites.
* IP addresses are never stored. They are only used in memory to resolve the
  country/region/city and to compute the visitor hash.
* The visitor hash is `uuid5(sha512(website + ip + user agent + salt + APP_SECRET))`
  with a salt that rotates monthly by default (`SALT_ROTATION=daily` for stricter
  setups), the same scheme Umami uses.
* Browsers with Do Not Track can be respected with `data-do-not-track="true"`.

Whether this is sufficient for GDPR in your use case is your call (consent
requirements also depend on national ePrivacy law), but the data model is the same as
Umami's.

## API

The read API follows Umami's (`Authorization: Bearer <token>` from
`POST /api/auth/login`):

```
POST /api/send                         POST /api/batch
POST /api/auth/login                   GET  /api/auth/verify
GET  /api/websites                     POST /api/websites
GET|POST|DELETE /api/websites/:id      POST /api/websites/:id/reset
GET  /api/websites/:id/stats           GET  /api/websites/:id/pageviews
GET  /api/websites/:id/metrics?type=…  GET  /api/websites/:id/active
GET  /api/websites/:id/events          GET  /api/websites/:id/events/series
GET  /api/websites/:id/sessions        GET  /api/websites/:id/sessions/:sessionId
GET  /api/websites/:id/sessions/:sessionId/activity|properties
GET  /api/websites/:id/sessions/stats|weekly
GET  /api/websites/:id/event-data/properties|values|:eventId
GET  /api/realtime/:id
```

Query parameters: `startAt`/`endAt` (ms) or `period` (`24h`, `7d`, `30d`, …),
`unit`, `timezone`, `compare=prev|yoy` and filters (`path`, `referrer`, `browser`,
`country`, … with optional `neq.`, `c.`, `dnc.`, `re.` operator prefixes).

## Development

```bash
# dashboard
cd web && npm install && npm run build && cd ..
# server (serves web/dist embedded in the binary)
cargo run
# or, for UI work with hot reload (proxies /api to :3000)
cd web && npm run dev
```

## License

MIT. Parts are derived from Umami (MIT) — see [LICENSE](LICENSE).
