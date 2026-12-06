# UW Seattle Housing Alerts (`uw-housing-alerts`)

A full-stack University of Washington (Seattle) off-campus housing monitor and daily email digest alert app built on **Cloudflare Workers**, **Cloudflare D1**, **Cloudflare Queues**, **Hono**, **React 19**, **Vite**, and **Tailwind CSS v4**.

## Key Features

- **9 Direct UW Seattle Housing Sources** (no third-party aggregator scraping):
  - **UW Rents** (`uwrents_wp`) — multi-bedroom houses & apartments via WordPress REST API
  - **U-District Housing**, **Cornell & Associates**, and **Arboreal Management / aPodments** (`appfolio_ssr`) — AppFolio SSR listings with micro-studio detection
  - **Theory U-District** & **Trailside Student Living** (`entrata_wp`) — by-the-bed student housing floor plans
  - **The M Seattle** & **Muriel's Landing** (`jonah_jsonld`) — direct building floor plans via JSON-LD
  - **Tripalink Seattle** (`tripalink_next`) — co-living & studio listings
- **UW-Aware Normalization, Deduplication & Matching**:
  - Cross-source canonical deduplication with source authority ranking and anomaly/blast protection
  - Campus micro-zone awareness (`west_campus`, `u_district_ave`, `u_village`, etc.) and distance/walk-time estimates to UW Red Square
  - Whole-unit vs. per-bed pricing normalization, MFTE/furnished/pet/laundry/parking filters, and `exact` / `likely` match tiers
- **Passwordless Auth & RFC 8058 One-Click Unsubscribe**:
  - Single-use magic-link sign-in, `HttpOnly` `__Host-uw_session` cookies, double-submit CSRF tokens, strict same-origin API enforcement, and one-click `List-Unsubscribe` support
- **Built-In Staged Testing Controls & Outbox Archive**:
  - Test-lab controls to run an **Initial Alert** (e.g., first 3 matches while holding back the rest), **Simulate New Listings** incrementally with zero duplicates, verify **Zero-Match Suppression**, and **Reset** staged test state
  - Every outgoing email (magic link, initial alert, simulated alert, daily digest) is archived in D1 `email_outbox_log` with rendered HTML, plain text, headers, and delivery status
- **Pluggable Transactional Email Delivery** (`EMAIL_PROVIDER=auto` precedence: `brevo` > `resend` > `cloudflare` > `outbox_only`)

## Architecture Overview

- **Frontend (`src/client/`)**: React 19 + Vite + Tailwind CSS SPA served via Cloudflare Workers Static Assets (`dist/client`).
- **Worker API & Pipeline (`src/worker/`)**: Hono REST API (`/api/*`), hourly Cloudflare Cron trigger (7:00 AM PT scrape fan-out via Queues; 8:00 AM PT daily digest dispatch), and Queue consumer for resilient per-source scraping.
- **Database (`migrations/`)**: D1 SQLite schema (`0001_init.sql`, `0002_brevo_outbox_mode.sql`) with pre-seeded UW buildings and 9 direct sources.

## Local Setup & Verification

### Prerequisites

- Node.js 20+ and npm
- Cloudflare account & Wrangler CLI (`npx wrangler`, included in `devDependencies`) for deployment

### 1. Clone & Install

```bash
git clone https://github.com/<your-username>/uw-housing-alerts.git
cd uw-housing-alerts
npm ci
```

### 2. Run Unit & Integration Tests

Tests run against an in-memory SQLite D1 shim (`tests/helpers/sqliteD1.ts`) with zero external network calls or secrets required:

```bash
npm test
npm run typecheck
npm run build
```

### 3. Local Development Server

Create a local `.dev.vars` from `.env.example` (never commit `.dev.vars`):

```bash
cp .env.example .dev.vars
```

Generate a local `APP_SECRET` (optional locally; required in production) and add it to `.dev.vars` along with `CARTO_API_KEY` if you want to enable interactive CARTO map tiles locally:

```bash
openssl rand -hex 32
```

Apply D1 migrations locally and start the Worker + frontend dev servers:

```bash
npx wrangler d1 migrations apply uw-housing-db --local
npm run build
npm run dev:worker
```

In a second terminal (for hot-reloading UI development), run:

```bash
npm run dev
```

When `BREVO_API_KEY` and `RESEND_API_KEY` are unset, the app runs in `outbox_only` mode: magic links return a same-origin verification button in the UI and all emails are logged to the in-app **Outbox** tab.

## Deploying to Your Own Cloudflare Account

### 1. Create D1 Database & Queues

```bash
npx wrangler d1 create uw-housing-db
npx wrangler queues create uw-housing-scrape-queue
npx wrangler queues create uw-housing-scrape-dlq
```

Update `d1_databases[0].database_id` in `wrangler.jsonc` with the `database_id` returned by `wrangler d1 create`.

### 2. Apply Remote D1 Migrations

```bash
npx wrangler d1 migrations apply uw-housing-db --remote
```

### 3. Configure Production Secrets

Never store secrets in `wrangler.jsonc` or `.env`. Set them via `wrangler secret put`:

```bash
# Required: 32-byte random HMAC/session signing key
npx wrangler secret put APP_SECRET

# Option A (Recommended for multi-recipient beta without a custom domain): Brevo
npx wrangler secret put BREVO_API_KEY
npx wrangler secret put BREVO_SENDER_EMAIL   # Must match a verified sender in Brevo

# Option B (Alternative): Resend
npx wrangler secret put RESEND_API_KEY

# Optional: Cloudflare Turnstile bot protection
npx wrangler secret put TURNSTILE_SECRET_KEY

# Optional (recommended for interactive property map): CARTO Basemaps API key
npx wrangler secret put CARTO_API_KEY
```

### 4. Build & Deploy

```bash
npm run build
npx wrangler deploy
```

Verify the deployed Worker health endpoint:

```bash
curl -fsS https://<your-worker-subdomain>.workers.dev/api/health
```

## Project Structure

```text
migrations/            D1 SQL migrations & seeded UW buildings/sources
src/
  client/              React 19 SPA (Sign-In, Criteria, Test Alerts, Outbox)
  shared/              Shared TypeScript types, Zod schemas, UW geography helpers
  worker/
    adapters/          5 adapter engines covering 9 direct UW housing sources
    api/               Auth, session/CSRF, criteria, test-lab/outbox, unsubscribe routes
    email/             Email provider abstraction (Brevo/Resend/Cloudflare/Outbox) & templates
    pipeline/          Scrape runner, normalizer, deduplicator, matcher, digest runner
    security/          SSRF allowlist (safeFetch) & rate limiter
tests/                 Vitest suites (adapters, dedup, matcher, email provider, staged E2E)
```
