# CAEDM News Desk — Architecture

## 1. Overview

```
 Staff browser ──▶ Next.js 15 on Vercel (App Router, server components, server actions)
   │  polls /api/live every 60 s        │ shared library code (src/lib)
   │                                    ▼
   │                         Postgres via Drizzle ORM
   │                Supabase (production) · PGlite embedded (local dev & tests)
   │                                    ▲
   └── refresh while signed in ─┐       │
 Vercel Cron (≈ 8 AM Edmonton) ─┴──▶ runTick (one at a time, DB lease):
                                     due source checks → classify → alerts → 8 AM brief → email retries
                                       │ safe HTTP fetch            │ mail transport
                              RSS feeds / newsroom HTML      outbox (default) | SMTP | Graph
```

There is one codebase and one database, with no always-on process and no queue. `npm run worker` remains
available for self-hosting and calls the same `runTick`.

## 2. Key decisions

| Decision | Choice | Why |
|---|---|---|
| Framework | Next.js 15 App Router, React 19 | Requested; server components keep DB access server-side. |
| DB | Postgres + Drizzle ORM/Kit: Supabase via postgres-js (`prepare: false` for the transaction pooler) in production; PGlite (Postgres compiled to WASM) for local dev and tests | Same SQL dialect everywhere; no local install; free tiers. Migrations are SQL files in `drizzle/`, and RLS is enabled on every table. |
| Scheduling | `runTick` called by Vercel Cron (14:00 and 15:00 UTC, which is the 8 AM hour in both MDT and MST) and by `/api/live` (background, via `after()`) when sources are due | Fits Vercel Hobby (daily crons only); "real-time" while staff are working. An atomic DB lease prevents overlapping refreshes across serverless instances. |
| Brief timing | `runScheduledDigest` compares Edmonton wall-clock time to the configured `HH:MM` (default 08:00) | DST-safe, never fixed UTC offsets. `digest:YYYY-MM-DD` (Edmonton date) is a unique key, so it is sent at most once a day. |
| Timezone | Pure `Intl` helpers in `src/lib/time.ts` | No tz-data dependency; tested across DST transitions. |
| Feeds | `rss-parser` on text we fetched ourselves | Parsing is separated from fetching so all network access goes through the safe fetcher. |
| HTML | Cheerio on publisher listing pages only | Used only where no feed exists, robots.txt allows it, and only headline / date / publisher-supplied lede are read. |
| Classification | Deterministic weighted rules (`src/lib/priority`) | Explainable, testable, free. Keyword lists are configurable in Settings. |
| Email | Transport interface: `outbox` (default), `smtp` (nodemailer), `graph` (Microsoft Graph REST) | Live sending requires `EMAIL_LIVE_SEND=true` **and** a configured transport; otherwise messages are stored as `simulated`. |
| Auth | Invitation + password (scrypt), DB sessions, HttpOnly cookies | No paid auth. Invitations prove mailbox ownership once mail transport exists. |
| UI | Tailwind v4 + local shadcn/ui-style components + Lucide | Components are copied into `src/components/ui`, the same model as shadcn, so there is no runtime UI framework lock-in. |

## 3. Code layout

```
src/
  app/
    login/, invite/[token]/        public auth pages
    (app)/                         authenticated shell (sidebar nav)
      page.tsx                     Overview
      news/, news/[id]/            News Feed + article detail
      follow-ups/                  Follow-up board
      sources/                     Source health + admin toggles
      settings/                    Settings, staff access
      outbox/, outbox/[id]/        Email preview / simulated delivery history
  actions/                         Server actions (authz checked in every action)
  components/ui/                   Button, Badge, Card, Input, …
  components/                      App-specific components
  lib/
    db/        schema.ts, client.ts, migrate.ts, seed.ts
    auth/      password.ts, session.ts, permissions.ts, access.ts
    ingest/    safe-fetch.ts, url.ts, robots.ts, registry.ts, adapters/*, collector.ts
    priority/  rules.ts, classify.ts
    notify/    templates/*, transport/*, digest.ts, alerts.ts, deliver.ts
    settings.ts, audit.ts, time.ts, env.ts
worker/index.ts                    optional self-hosting loop (calls runTick)
src/lib/tick.ts                    the refresh routine + lease
src/lib/sources-admin.ts           feed discovery, testing, create/update/delete for admins
app/api/cron/tick, app/api/live    scheduler entry point (CRON_SECRET) and live updates (session)
scripts/                           CLI: collect, digest preview, alert dry-run, invite admin
drizzle/                           generated SQL migrations
tests/unit, tests/e2e              Vitest and Playwright
```

## 4. Data model (summary)

All timestamps are stored as UTC epoch milliseconds (`integer`), and converted to Edmonton time only for
display and scheduling.

- `users`: email (unique), name, role (`admin` | `manager` | `member`), status (`invited` | `active` |
  `disabled`), password hash, lockout counters, `is_developer`, and personal notification preferences
  (`notify_digest`, `notify_alerts` = all/p0/none, `alert_topics` (text[], null = every topic; limits P1 only),
  `notify_assignments`, `notify_access_requests`), the personal brief schedule (`digest_time` HH:MM or null for the
  standard time, `brief_weekdays` bitmask with bit 0 = Sunday, `brief_topics` text[]), and `avatar_version` (null =
  initials). `digest_days` and `digest_scope` are superseded since migration 0005 but still written, so a rollback
  reads the same choice.
- `user_avatars` (unused while `PROFILE_PHOTOS_ENABLED` is off, the default): one re-encoded 256 px WebP per person (user id, version, bytes), for the database avatar store.
  Deleted with the user. With `AVATAR_STORAGE=supabase`, pictures go to a private Storage bucket instead
  (`users/<id>.webp`, via `src/lib/supabase-storage.ts`, server-side secret key), and rows here are only read as a
  fallback for pictures saved before the switch.
- `access_requests`: public "request access" submissions (name, work email, department, requested role,
  reason, status, reviewer, granted role).
- `feature_requests`: staff requests emailed to the developer (title, details, type, importance, status).
- `invitations`: email, role, sha256(token) (unique), expiry, accepted time.
- `password_resets`: user, sha256(token) (unique), requested by (`self` or `admin`), expiry, used and revoked
  times.
- `sessions`: sha256(token) (unique), user, expiry, last seen.
- `sources`: slug (unique), name, site URL, feed/listing URL, method (`rss` | `html` | `manual`), adapter, type,
  region, importance, `verified`, `enabled`, interval, health fields (last check / success / article,
  consecutive failures, next check, last error).
- `stories`: canonical URL (unique), URL hash, title, title fingerprint, group key, description and its
  provenance, publisher source, published / first-detected / source-updated times, category, geo relevance,
  priority, score, reason, override flag, verification status, sensitive flag, review status.
- `story_sources`: (story, source) unique. Records every source that reported the same story.
- `story_priority_history`: every system or human priority change.
- `follow_ups`: one per story; assignee, due date, status. `follow_up_notes`: internal notes.
- `notifications`: kind (`digest` = team brief | `brief` = personal brief | `alert` | `invite` | `test` | …), **unique `dedupe_key`**, recipient, subject,
  html/text, status (`pending` | `simulated` | `sent` | `failed` | `skipped`), attempts, next attempt, error.
- `notification_stories`: which stories went out in which notification. Used by digest/alert dedupe.
- `source_check_logs`: one row per check with counts, HTTP status, duration, error.
- `audit_logs`: user, action, entity, JSON details.
- `application_settings`: key → JSON value.

## 5. Ingestion pipeline

1. **Due check.** `runTick` (cron, live refresh, or worker) selects enabled, verified sources where
   `next_check_at <= now` and checks them in parallel (one host per source).
2. **Safe fetch** (`safe-fetch.ts`):
   - http/https only, standard ports only.
   - DNS-resolve and reject private, loopback, link-local, CGNAT and metadata addresses.
   - Each redirect hop is re-validated manually (max 5).
   - 15 s timeout, 2 MB streamed size cap.
   - Identifying User-Agent.
   - Per-host minimum spacing.
3. **robots.txt** is fetched (cached 24 h) and checked for the path. Disallowed → the check fails safely.
4. **Adapter** turns the response into `RawItem { title, url, publishedAt?, updatedAt?, description?,
   categories? }`. Adapters are pure functions of text input, so they're tested against fixtures.
5. **Normalize.** Canonical URL (lower-case host, strip `utm_*` / `fbclid` / fragments, sort query), clean
   text, strip HTML from descriptions and truncate them to 400 chars at a sentence or word boundary.
6. **Dedupe.** Unique canonical URL. If the URL exists, add a `story_sources` row and update the
   source-updated time. A title fingerprint (normalized words) gives related-story grouping via `group_key`.
7. **Classify** (§6) and insert.
8. **Record health.**
   - Success resets failures and schedules `now + interval`.
   - Failure increments failures and schedules exponential backoff (`interval × 2^n`, capped at 6 h).
   - The source shows *degraded* after 1 failure and *failing* after 3.
9. **Isolation.** Each source runs in its own try/catch, so one source failing never stops the others.

On a source's first-ever successful check (the baseline), items are stored but marked
`alert_suppressed=true`, so historical backlog never triggers alerts.

## 6. Priority engine

`classifyStory(input, rules, now)` returns `{ priority, score, reasons[], category, geoRelevance, sensitive,
verificationStatus }`.

The score is the sum of the signals below. All keyword lists and thresholds are editable in Settings.

| Signal | Points |
|---|---|
| Source importance (importance × 2) | 0–10 |
| Edmonton-area place or institution in text | +20 |
| Edmonton-based source (no place match) | +12 |
| Alberta | +8 |
| Canada | +6 |
| Archdiocesan reference | +35 |
| Catholic context | +8 |
| Major Church development | +12 |
| Papal reference | +8 |
| Education / healthcare sector | +8 |
| Policy terms | +10 |
| Church-significant policy (separate schools, school choice, MAID, conscience…) | +15 |
| Institutional impact (safety, leadership, closure…) | +10 |
| Urgent headline | +20 |
| Urgent description only | +6 |
| Routine announcement | −10, and capped at P2 |

The publisher's own name is removed before matching. Otherwise "**Edmonton** **Catholic School**s" would
make every ECSD item look local and Church-policy related.

Decision rules, applied in order:

1. **P0** only through explicit rules, never by score:
   - An urgent *headline* term involving the Archdiocese, or a local Catholic institution, within 72 h.
   - A papal transition (death, conclave, sede vacante) from a Catholic source.
2. **P1** needs all of:
   - Score ≥ 45.
   - A *substantive* signal: archdiocesan, policy, Church policy, institutional, urgent headline, or major
     Church development.
   - Local Catholic relevance, or sector plus Church-policy relevance in Canada.

   Importance and topic alone never produce P1.
3. **P3** for routine international news: no papal, major-Church or archdiocesan signal.
4. **P2** if score ≥ 12 and there is any Catholic, sector, policy or local relevance.
5. Otherwise **P3**.
6. Recency caps: older than 7 days → at most P2; older than 30 days → P3.

Verification is separate from priority:

- An item from the organization's own official channel is `official_source`.
- A manual or third-party submission is `unverified`.
- Any item with sensitive terms (abuse, allegation, lawsuit, investigation, death…) is `sensitive=true` and
  labelled **Needs human review**.

Human overrides write `story_priority_history` and set `priority_overridden`, so reclassification never
overwrites them.

## 7. Notifications

- **Digest** (`digest.ts`).
  - Each refresh computes the Edmonton date and time.
  - If time ≥ the scheduled time (default 08:00) and within a 4 h catch-up window, it inserts a
    `notifications` row with `dedupe_key = digest:<date>`. The unique constraint makes the claim atomic, so a
    second worker or a restart gets a conflict and does nothing.
  - Content is non-archived stories detected since the last delivered digest (fallback lookback 24 h,
    max 72 h) that were never included in an earlier digest.
  - Each story goes into exactly one section.
  - An empty digest renders a "No new stories" state.
- **Personal briefs** (`runPersonalBriefs` in `digest.ts`).
  - For each active user with `notify_digest`, each refresh checks their own time and days. It claims
    `brief:<user>:<date>` the same way, with the same 4 h catch-up window.
  - The window starts at that person's previous brief (at least 24 h, at most 7 days, for people who choose
    few days). Personal briefs ignore team dedupe, so they never take stories away from the team brief.
  - Days: the brief is skipped unless `brief_weekdays` includes today's Edmonton weekday.
  - Topics (`src/lib/notify/topics.ts`): each story gets topics from its category, geography and source type:
    `local`, `partners`, `canada`, `vatican`, `world`, or `other` for non-Catholic sources. A brief keeps stories
    sharing at least one topic with `brief_topics`. The same mapping drives the Overview's Latest news tabs.
  - Follow-ups are limited to the person's own assignments.
  - A day with nothing new is stored as `skipped` and not emailed.
  - **Send me a brief now** (`sendBriefNow`) uses `brief-now:<user>:<minute>`, which allows one per minute and
    doesn't move the scheduled window.
- **Alerts** (`alerts.ts`).
  - Eligible stories meet all of these:
    - P0 or P1.
    - Not alert-suppressed.
    - Detected within 6 h and published within 72 h.
    - Never alerted before.
  - Alert hours (default 07:00–21:00) apply; P0 may bypass them (setting). Outside the window, eligible P1
    items wait for the window or the digest.
  - Per person: each subscriber gets **one** email per tick with only their share: every P0, plus P1 if they chose
    `all` and the story matches their `alert_topics` (if set). Dedupe key `alert:<user>:<story ids>`.
  - Flood control is per person: at most N alert emails per rolling hour and per day (older multi-recipient rows
    count for each address). Over the cap, the person gets a `skipped` row and the stories appear in their next
    brief.
  - Stories nobody chose are linked to one `skipped` row with an empty recipient, so they aren't reconsidered.
  - Sensitive items go out as **"INTERNAL REVIEW — UNVERIFIED"**, with wording that does not assert the
    claim.
- **Delivery** (`deliver.ts`).
  - The transport is chosen from env. If live send is disabled, the message is stored as `simulated`.
  - Failures retry with backoff (1, 5, 15, 60 min; max 5 attempts) and then stay `failed`, visible in the
    Outbox and on the Overview.

## 8. Security

- **Sessions.**
  - 32-byte random token in an HttpOnly, SameSite=Lax cookie (`Secure` in production); the DB stores only
    the SHA-256.
  - 12 h idle and 7 d absolute expiry.
  - Rotated at login, deleted at logout.
- **Authorization.** `requireUser()` / `requireAdmin()` runs in every server action and page; middleware only
  redirects for UX. Every mutation is audit-logged.
- **Invitations.** Admin only; restricted to `ALLOWED_EMAIL_DOMAIN` (default `caedm.ca`); single-use token,
  72 h expiry. Accepting one proves mailbox control once the invite was delivered by real email. The domain
  check is a gate, not the proof.
- **Passwords.** scrypt (N=16384, r=8, p=1, 64-byte key), min 12 chars; account lockout after 5 failures for
  15 min.
- **Password reset** (`src/lib/auth/password-reset.ts`, since migration 0004).
  - `/forgot-password` always gives the same answer, so it can't reveal who has an account. A link is only emailed
    to an active account's own address.
  - Limits: one link per person per 2 minutes, 3 per hour, and 30 an hour across the whole form, plus a honeypot.
  - The token is 32 random bytes and only its SHA-256 is stored. It is single-use (a conditional update) and expires
    after 60 minutes; a newer link revokes older ones.
  - Using it sets the password, clears any lockout, deletes **every** session, and sends a security notice.
  - Administrators can send a link from Team management (`requestedBy = admin`); they never see it.
  - Security emails (reset links, password changes) are visible in the outbox only to their recipient, plus
    administrators while email is simulated (`canViewNotification`). Once the mail server accepts a security email,
    the link is removed from the stored copy (`redactResetLinks`).
  - The reset page sets `Referrer-Policy: no-referrer`, so the token isn't passed to other sites.
- **Production access gate.** When `NODE_ENV=production`, sign-in and invitations are disabled unless
  `PRODUCTION_ACCESS_ENABLED=true` **and** live email transport is configured. The first admin is
  bootstrapped from the server shell (`npm run admin:invite`), which needs operator access.
- **Dev sign-in.** Only when `NODE_ENV !== 'production'` **and** `DEV_LOGIN_ENABLED=true`, enforced
  server-side. It can never activate in a production build.
- **Response hardening.**
  - Security headers are set in `next.config.ts`.
  - Email HTML previews render in a sandboxed iframe, and all user and publisher text is HTML-escaped in
    templates.
  - All outbound fetches go through the SSRF-safe fetcher.
- **Secrets** only via env (`.env.local`); `.env*` is git-ignored except `.env.example`.

## 9. Roles, accounts and support (change request 2026-10-28)

| Role | Can |
|---|---|
| Administrator | Everything: staff (only admins add people), sources, settings, system health |
| Manager | Member rights plus priority overrides, brief/alert tools, on-demand source checks |
| Member | Read and review stories, follow-ups and notes, submit links |

**Email delivery from buttons (2026-10-30, fix for 504s).** Server actions never talk to the mail server while
the browser waits:

1. The action saves the `notifications` row (`pending`) and replies.
2. `dispatchNotification(id, "after-response")` sends it with Next's `after()`. That is Vercel `waitUntil`, not
   fire-and-forget; pages that send email set `maxDuration = 60`.
3. `deliverNotification` claims the row atomically (`pending|failed → sending`, `claimed_at`), so the request and a
   scheduled refresh can't both send it.
4. The SMTP transport tracks the protocol phase. A timeout after `DATA` means the server may already have queued
   the message, so the status is `unknown` ("unconfirmed"), which is never auto-retried. Refusals and failures
   before `DATA` are `failed` and retried with backoff.
5. A row stuck in `sending` for 5 minutes, because the sender was killed, becomes `unknown`, not resent.
6. Forms send a per-click `opId`. Invitations (`invite-op:<opId>`) and Send now (`brief-now:<user>:<opId>`) return
   the first result for a repeated operation. Short guards also stop a second invitation to the same address
   (2 min) or a second brief (1 min).
7. The page polls `GET /api/notifications/:id` (same visibility rules as the outbox) to show the delivery status.

**Emails go to individuals (2026-10-30).** There is no shared team mailbox: the `digestRecipient` and
`alertRecipient` settings and the scheduled team brief (`runScheduledDigest`) were removed. Each person's brief and
alerts go to their own sign-in email, chosen on `/notifications`. Alerts with nobody opted in are stored as
`skipped` with an empty recipient, so the stories aren't alerted later. Staff and access requests are on `/team`.

**Personal preferences and policies (2026-11-10, migration 0005).** `/notifications` holds only the signed-in
person's own choices. Organization-wide rules moved to **Settings → Notification policies** (admin): briefs and
alerts on/off, standard brief time, alert hours, critical-at-any-time, and per-person hourly and daily alert limits.
Two settings were removed because personal choices replaced them: the brief lookback (now automatic) and the minimum
alert priority (each person picks P0+P1 or P0). Stored values for them are ignored.

The Viewer role was retired on 2026-10-30 (migration `0002`, data-only: viewers became members).

- **Role changes.** Admins can promote anyone (including to admin) and demote other admins, but never change their
  own role, so an admin always remains.
- **Deleting accounts.** Admin only, never yourself or the developer, two-click confirm. `deleteUser` unlinks the
  person's foreign keys (follow-ups become unassigned; notes, priority history and audit rows are kept), stamps
  `formerUser: <email>` into their audit rows, revokes open invitations and removes the row. Sessions cascade.
- **Invitations** carry the invitee's name: it personalises the branded email and pre-fills the sign-up page.

- **Developer administrator.** `DEVELOPER_EMAIL` (default `ruban.peppin@caedm.ca`) is seeded as a protected
  admin with `is_developer=1`. Other admins can't demote or disable it.
  - Development: active, usable through dev sign-in.
  - Production: invited; bootstrap with `npm run admin:invite`.
- **Work-email sign-in.** The sign-in form only accepts `@ALLOWED_EMAIL_DOMAIN` addresses, checked both in
  the browser and on the server.
- **Request access.** A public form on the login page.
  - Spam controls: honeypot field, 20 requests/hour cap, one pending request per email.
  - It returns the same reply whether or not an account exists, so it can't be used to discover accounts.
  - Requests appear on the admin Overview, with a badge in the sidebar, and are emailed to admins who opted in.
  - Approval issues a normal single-use invitation with the role the admin picks.
- **Personal notifications.**
  - The team brief goes only to the team mailbox. Opted-in users get their own personal brief instead.
  - Alerts go to the team mailbox plus each user who opted in. "P0 only" users are added only when the alert
    contains a P0 story.
  - Assignees get an email when someone else assigns them a follow-up.
  - Brief previews go only to the person who requested them.
- **Contextual help.** One help panel per page tree (`HelpProvider`), opened from the login page, page
  headers and the sidebar. Its content depends on the current page, and it shows the developer contact.
  - `HelpHint` is a small "?" beside a feature. It opens the panel with that topic first and highlighted.
  - `/guide` renders `docs/USER-GUIDE.md`, bundled as text by a webpack rule, with `src/lib/markdown.tsx`. The
    guide therefore has one source.
- **Feature requests.**
  - Stored, then emailed to `DEVELOPER_EMAIL` with Reply-To set to the requester (simulated until live
    email is enabled).
  - Capped at 10 per user per day.
  - Administrators track their status in Settings.

**Developer tools (2026-11-13, version 1.1.0, migration 0006).** `/developer`, for accounts with `is_developer`
(`requireDeveloper` / `requireDeveloperPage` in `src/lib/auth/session.ts`). These check the flag, not the role,
so they keep working while viewing as another role.

- **View as another role.** The `newsdesk_view_as` cookie holds a role.
  - `getCurrentUser` applies it only to developers, and only if it is no higher than their own role
    (`viewAsRole`).
  - `SessionUser.role` is then that role everywhere: menus, pages and every `can()` check in server actions.
    `viewingAs` drives the banner.
  - Nothing is stored. Sign-out clears the cookie.
- **Developer access** (`src/lib/developer.ts`).
  - `grantDeveloper` needs the actor's password. It makes the person an admin developer and sends a `security`
    email.
  - `revokeDeveloper` refuses yourself and the primary developer (`DEVELOPER_EMAIL`, re-seeded on every deploy).
- **Announcements** (`src/lib/announcements.ts`, template `src/lib/notify/templates/announcement.ts`).
  - One `announcements` row per send, unique `op_id`, so a repeated click returns the first result.
  - One `notifications` row per recipient (`kind = announcement`, dedupe `announcement:<id>:<user>`).
  - `meta.from` is `ANNOUNCEMENT_FROM` and `meta.replyTo` is the sender's email.
  - `dispatchNotifications` sends them one by one after the response, within a 35 s budget. The rest stay
    `pending` for `retryDeliveries`.
  - `/api/live` now starts a refresh when emails are waiting (`hasWaitingEmails`), not only when sources are due.
  - The body is plain text with a small formatting syntax (paragraphs, `##`, `-`, `1.`, `**bold**`, `[text](https://…)`,
    `{P0}`). It is escaped, then formatted, and only http(s) links are emitted.
- **Versions.** `src/lib/releases.ts` is the release history shown on `/about`. `tests/unit/releases.test.ts`
  requires its newest version to equal `package.json`.

## 10. Sources managed by administrators

- **Adding a source:**
  1. Enter the organization's website. **Find feed** reads only the feeds the site advertises
     (`<link rel="alternate">`); we never guess endpoints.
  2. **Test** fetches the feed exactly as monitoring does (SSRF guard, robots.txt) and shows its latest
     headlines.
  3. Saving re-tests the feed and records `verified_by` and `verified_at`.
- **Adapters:** new sources always use the generic RSS/Atom adapter. Newsroom-page readers (ECSD, Covenant,
  Alberta) are code-reviewed adapters; admins can edit those sources, and a changed address is re-tested
  with the same adapter.
- **Seeding:** `seedSources` only inserts missing registry entries, so admin edits are never overwritten.
- **Deleting:** sources that have stories can't be deleted, only disabled, to keep their history.

## 11. Deployment

Vercel + Supabase. See [DEPLOYMENT.md](DEPLOYMENT.md) for the step-by-step guide, environment variables and
checklist.
