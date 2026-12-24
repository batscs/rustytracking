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
* **Conversions, journeys, uptime and PageSpeed in one place.** Mark events or pages
  as goals and see which channels, campaigns and Google Ads keywords convert, follow
  the pages visitors took before an event, monitor uptime with webhook/e-mail alerts
  and track Google PageSpeed scores over time.
* **Google Search Console built in.** Search terms, clicks and positions are copied
  nightly into the same SQLite file and joined with your own visits and goals: which
  searches bring visitors who convert, which pages are close to the top 3, which
  rankings are slipping and which visited pages are missing from Google's index.
* **Share and white-label.** Public read-only dashboards per website, with your own
  name and logo instead of rustytracking.
* **No cookies, no stored IPs.** Visitors are identified by a salted hash that
  rotates monthly (like Umami), so sessions cannot be linked across salt periods.

What is included: websites, overview (visitors, visits, views, bounce rate, visit
duration, chart, pages/entry/exit/titles, referrers/channels/UTM, browsers/OS/devices/
screens/languages, countries/regions/cities, world map, weekly heatmap), events with
properties, sessions with per-visitor activity and properties, realtime, filters,
date ranges with comparison, a combined overview of all websites, users with read-only
access to selected websites (invitation by e-mail), optional domain allow-list per website, data
retention, conversion goals with attribution (channel, referrer, UTM, keyword,
landing page), user journeys, public share links, white-label branding, uptime
monitoring with downtime alerts (webhook, e-mail), Google PageSpeed Insights
tracking and Google Search Console data with SEO opportunities.

Deliberately left out: browser-side web-vitals, error tracking, session replays,
heatmaps, funnels, retention reports, boards, links, pixels, teams.
(Umami trackers that send performance or error payloads keep working; those payloads
are accepted and dropped.)

## Screenshots

| | |
|---|---|
| ![Combined overview of all websites with traffic, referrers, world map and uptime](docs/screenshots/global-overview.png) | ![All websites with 7-day sparklines, change and online visitors](docs/screenshots/websites.png) |
| **Overview** – all websites combined | **Websites** – every site at a glance |
| ![Overview filtered to visitors coming from Google](docs/screenshots/overview-google.png) | ![Incidents with downtime chart, categories and notes](docs/screenshots/incidents.png) |
| **Filters** – e.g. only visitors from Google, across all sites | **Incidents** – outages and maintenance with categories |
| ![Realtime view with live activity feed](docs/screenshots/realtime.png) | ![Sessions list with location, browser, OS and device](docs/screenshots/sessions.png) |
| **Realtime** – who is on your site right now | **Sessions** – visitors with location, browser, OS, device |
| ![Custom events chart and activity log](docs/screenshots/events.png) | ![Users with read-only access to selected websites](docs/screenshots/users.png) |
| **Events** – custom events and properties | **Users** – read-only access per website, invitations |
| ![Google Search Console data of one website with opportunities and search terms](docs/screenshots/search.png) | ![Google search across all websites with changes and the biggest opportunities](docs/screenshots/search-overview.png) |
| **Google Search** – search terms, opportunities, index status | **Google Search, all sites** – what changed, what to do first |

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

## Conversions, journeys and monitoring

* **Goals** (Site settings → Goals): a custom event such as `contact-submit` or a page
  such as `/thank-you` (`*` wildcards allowed). The Conversions page shows the conversion
  rate per goal and per channel, referrer, UTM source/medium/campaign, keyword and
  landing page, colored against the site average. For Google Ads keywords, set the
  *Final URL suffix* to `utm_source=google&utm_medium=cpc&utm_campaign={campaignid}&utm_term={keyword}`.
* **Journeys**: a flow graph of the most common paths through a visit, or of the steps
  that led to a given event or page. All dashboard filters (referrer, UTM, country, …)
  apply; click a step to follow only the visits through it.
* **Uptime** (Site settings → Monitoring, off by default per website): checks the URL
  every 30 s to 24 h (platform-wide default under Settings → Monitoring, with optional
  per-website override). Two failed checks in a row open an incident; alerts go to a
  webhook (Slack, Discord, ntfy, n8n, …) and/or e-mail (Settings → Alerts; the SMTP
  server is set once under Settings → Email). Raw checks are kept for
  7 days and rolled up per hour, so a website checked every minute uses about 250 KB
  plus ~200 KB per year.
* **PageSpeed**: Google PageSpeed Insights scores (performance, accessibility, best
  practices, SEO) and load metrics, every 30 s to 7 days, mobile and/or desktop
  (platform-wide default with optional per-website override). Needs
  a free Google API key. Only the scores and metrics are stored (~100 bytes per run);
  runs older than 14 days are thinned to one per day.
* **Google Search** (Settings → Google Search, admin only): connects Google Search
  Console through a service account, so no Google login is stored.
  1. In the Google Cloud console, enable the *Google Search Console API*, create a
     service account (it needs no roles) and download a JSON key for it.
  2. Upload the key in rustytracking. Then add the service account's e-mail address
     as a *Restricted* user to each property in Search Console (Settings → Users and
     permissions). Read access is enough; nothing is ever changed at Google.
  3. Pick the property for each website (a matching one is suggested).

  The first sync copies everything Google still has (about 16 months); after that the
  last days are refreshed about once a day. Older days stay in rustytracking after Google
  drops them. Each website gets a *Google Search* page: clicks, impressions, click rate
  and position with comparison, visitors and conversions that came from Google, search
  terms, pages (with bounce rate and visit time from your own data), countries and
  devices. **Opportunities** are found automatically and ranked by estimated extra clicks
  per month: searches close to page 1 or the top 3, good positions with too few clicks
  (title/description), rankings that are slipping, several pages competing for one search,
  pages that rank but lose visitors, and visited pages missing from Google's index
  (checked weekly for the 50 most visited pages with the URL Inspection API; pages that
  are excluded on purpose, e.g. by `noindex`, are left out). Where a page has enough
  visitors, the estimate also shows conversions at its current conversion rate. The
  *Google Search* page in the main menu shows all websites, what changed, and the
  biggest opportunities across them.
* **Bot filter**: configurable per website (**Strict** by default, **Balanced**, or
  **Off / raw data**) and switchable anytime in the top-right dashboard bar without
  altering stored data. Hides vulnerability/CMS scanners (`/.env`, `/wp-*`, 404-only
  probes), headless/webdriver browsers and (in Strict mode) silent 1-page direct hits
  with no interaction or referrer — retroactively on existing data too.
* **Reports**: a client-ready PDF per website in German or English, shown page by page
  as it will print: cover with contents, visitors over time, origin (every source that
  shows up in the data gets its own row), pages, devices, goals, countries, events,
  Google Search and availability. Optional pages show the development over the last
  twelve months or weeks, visiting times, which sources lead to goals, towns in Germany,
  Austria and Switzerland, how many visits were automated, what the figures mean, a
  checklist with general tips for more visitors, and a
  closing page with your contact (Settings → Branding). Pick the period and the sections;
  a comparison with the period before, last year or custom dates is optional. All sentences follow fixed
  rules, and the colors come from the website's favicon. Your own name and logo can be
  hidden. Visits from the domain the dashboard runs on, from bare IP addresses and from
  localhost are left out, and admins can add further websites. **Download PDF** saves the file directly; it is written in the browser, so the server needs nothing for it.
  Off by default on public share links, and can be turned on per website under Sharing.
* **Incidents**: every outage found by uptime monitoring, plus entries made by hand
  (e.g. a maintenance window, also in the future), with a category and an internal note.
  Categories and their colors are editable (Settings → Incident categories); "expected"
  ones such as planned maintenance or false alarms do not count as unplanned downtime.
  Shared dashboards show the category of an outage, never the note.
* **Overview**: the start page. Visitors, visits and views of all websites together,
  traffic over time (total or per website), top referrers, countries and the uptime state
  at a glance. Click a referrer (or use Filter, e.g. referrer contains `google`) to see
  only those visitors across every website, for example to compare search traffic; the
  filter carries over when you open a website.
* **Phone and app**: the dashboard works on phones (bottom tab bar with overview,
  websites, incidents, Google Search and settings; swipeable page rows) and can be installed as an app ("Add to home screen" on Android, iOS or desktop).
  The installed app uses the branding name and an icon made from the logo.
* **Default ranges**: dashboards open on the last 30 days, the websites list shows the
  last 7 days.
* **Users**: admins see and change everything. Other users only see the websites
  assigned to them (Settings → Users), read-only, including their own overview and
  incidents. The same assignment can be edited per website (Site settings → Users).
  A new user can get an invitation link to set their own password, sent by
  e-mail with one click or copied by hand; or the admin simply sets a password.
* **Sharing**: a public, read-only link per website (no sessions, no settings) that can
  be turned off or replaced at any time. Links live at `/dashboard/<name>`; the name can
  be chosen freely, and each link can hide pages (e.g. conversions or uptime) — hidden
  pages are blocked for the link on the server too. The Google Search page is off for
  links unless turned on, since it lists SEO to-dos. The Sharing page shows when a link
  was last opened by someone who is not logged in. **Branding** (Settings) replaces the name and
  logo everywhere (also as the browser tab icon), including on shared dashboards.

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

Failed logins are limited: after 5 failures for one account from an IP (or 10 across
accounts) within 15 minutes, that IP (or IPv6 `/64`) gets `429 Too Many Requests` until
the window ends; distributed attacks across many IPs are throttled per username without
locking out known admin IPs.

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
GET  /api/realtime/:id                  GET  /api/share/:shareId
GET  /api/websites/:id/conversions     GET  /api/websites/:id/journeys
POST /api/reports/journey             (Umami-compatible journey report)
GET  /api/websites/:id/uptime          GET  /api/websites/:id/pagespeed
GET  /api/overview                     GET  /api/incidents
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
