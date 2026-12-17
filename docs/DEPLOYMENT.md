# Deployment: Vercel + Supabase

```
Staff browser ──HTTPS──▶ Vercel (Next.js, region iad1) ──Postgres (pooler :6543)──▶ Supabase (Canada Central)
                              ▲  ▲           │                                          │
       Vercel Cron, daily ────┘  └───────────┼───── Supabase pg_cron, every 15 min ─────┘
       14:00 + 15:00 UTC (≈ 8 AM Edmonton)   └── approved SMTP relay or Microsoft Graph (email)
```

## How scheduling works

There is no always-on worker on Vercel. News Desk refreshes in three ways, and all call the same
idempotent routine (`runTick`). A database lease lets only one refresh run at a time.

1. **Daily, around 8:00 AM Edmonton: Vercel Cron.**
   - `vercel.json` calls `/api/cron/tick` at 14:00 UTC and 15:00 UTC. Hobby crons fire somewhere within
     that hour.
   - In summer (MDT) the 14:00 UTC call lands at 8:xx local; in winter (MST) the 15:00 UTC call does.
   - Each run checks all sources, sends qualifying alerts, then sends the briefs that are due (everyone on the
     default 8:00 am time). Each brief is sent at most once per person per Edmonton day, so the "extra" call does
     nothing.
2. **While anyone is signed in: live refresh.**
   - The dashboard asks `/api/live` once a minute.
   - When sources are due (default every 15 minutes, configurable in Settings), the server refreshes them in
     the background.
   - New stories appear as a "N new stories · Show" banner.
3. **Every 15 minutes: Supabase `pg_cron` (step 4 below).**
   - Personal briefs go out at each person's own time, so something has to refresh through the day. Vercel's
     free plan allows only daily crons.
   - Supabase's free `pg_cron` and `pg_net` extensions call `/api/cron/tick` with the cron secret, which is
     kept in Supabase Vault.

Notes:
- **Without step 3**, personal briefs only go out when the 8 AM run or a signed-in session happens within 4
  hours of each person's time, and P0/P1 alerts wait for the next refresh.
- **Briefs:** each person's brief is sent at most once per Edmonton day (unique `dedupe_key`), however many refreshes
  run. There is no shared team mailbox; every email goes to the signed-in person's own address.

## 0. The production environment file

All production settings live in `.env.vercel` at the project root. The file is git-ignored, and Next.js never
loads it locally, so it can't leak into a commit or into local development. It contains:
- the SMTP settings from IT;
- a generated `CRON_SECRET`;
- `PRODUCTION_ACCESS_ENABLED=true` and `EMAIL_LIVE_SEND=true`;
- placeholders for the two Supabase strings.

The same file is used to import into Vercel (step 2) and by the `:prod` scripts (step 3).

## 1. Supabase: get DATABASE_URL

1. Open the project at <https://supabase.com/dashboard> (project ref `pyhmshpoprihjrfukwvt`).
2. Click **Connect** in the top bar, then go to **Connection String** and choose type **URI**.
   - **Transaction pooler** (port **6543**) → `DATABASE_URL`
   - **Session pooler** (port **5432**) → `DATABASE_URL_DIRECT`

   Don't use "Direct connection". It is IPv6-only, and Vercel can't reach it.
3. Each string contains `[YOUR-PASSWORD]`. Replace it, including the brackets, with the database password.
   If you don't have it, go to **Project Settings → Database → Reset database password**. If the password
   contains `@ : / ? # [ ] %`, URL-encode it first:
   `node -e "console.log(encodeURIComponent(process.argv[1]))" "<password>"`.
4. Paste both strings into `.env.vercel`, replacing the two placeholder lines.
5. Recommended: in **Project Settings → Data API**, disable the Data API. The app connects to Postgres
   directly, and every table also has Row Level Security enabled.

## 2. Vercel

1. **Project → Settings → Environment Variables → Import .env**, choose `.env.vercel`, and select
   **Production** only. Not Preview: preview builds would otherwise use and migrate the production database.
2. **Settings → Functions → Region:** Washington, D.C. (`iad1`).
3. **Deployments → ⋯ → Redeploy.** The build runs `vercel-build`, which first creates or upgrades the
   tables and seeds the sources and the developer admin (`db-setup --hosted-only`), then builds the app.
   If the database can't be reached, the deploy fails instead of going live broken.
4. Check:
   - `https://caedm-news-desk.vercel.app/api/health` returns `{"ok":true,"db":"ok",…}`.
   - The sign-in page shows the email and password form.
   - **Settings → Cron Jobs** lists the two `/api/cron/tick` jobs. **Run** one to collect news now.

## 3. First sign-in (developer administrator)

The CAEDM office network blocks outbound Postgres ports (5432 and 6543), so from the office use the SQL route:

```powershell
npm run admin:invite:sql -- ruban.peppin@caedm.ca
```

Paste the printed SQL into **Supabase → SQL Editor** and run it, then open the printed one-time link. The SQL
contains only a hash of the link's token. From another network, `npm run admin:invite:prod -- <email>` does
the same directly, and `npm run check:prod` tests the database and SMTP login without sending email.

Set a password with the link and sign in. You can change it later under **My account → Password**.

Invite everyone else from **Team management**, or approve **Request access** submissions on the
Overview. Those emails are sent from Vercel, so Vercel must be able to reach the SMTP server.

**SMTP reachability (IT).**
- `s10ex2.network.caedm.ca` resolves publicly to `64.141.20.79`. Vercel connects from changing public IP
  addresses, so port **587** (STARTTLS, authenticated) must accept connections from the internet.
- If IT can't allow that, use Microsoft Graph or an authenticated relay such as Microsoft 365
  (`smtp.office365.com:587`), and update the `SMTP_*` / `GRAPH_*` variables.
- Failed emails show in **Email outbox** with the error and are retried automatically.

**Before going live**, open **Notifications & alerts** and click **Send me a brief now**, then confirm it arrives in
your own mailbox.

## 4. Scheduler: refresh every 15 minutes

From your PC, in the project folder (no database connection needed):

```powershell
npm run scheduler:sql
```

1. Copy everything from `create extension` to `-- End of SQL.`
2. Open **Supabase → SQL Editor → New query**, paste it and click **Run**. It is safe to run again; it
   replaces the job and the stored secret.
3. Check after 15 minutes: `select * from cron.job_run_details order by start_time desc limit 5;` should show
   `succeeded`. **Vercel → Logs** shows the `/api/cron/tick` calls.
4. To stop it: `select cron.unschedule('news-desk-refresh');`

If you change `CRON_SECRET`, update it in Vercel, redeploy, and run the SQL again.

## Email delivery behaviour (since migration 0003)

Buttons that send email reply as soon as the message is saved; the email is sent straight after, within the same
serverless function (60 s limit). Each attempt writes one JSON log line, `{"evt":"email.delivery",…}`, with the
outbox id, kind, status, attempt and duration, which you can filter in **Vercel → Logs**. Recipients, tokens and
credentials are never logged.

Migration `0003_notification_claims` adds `notifications.claimed_at` and, once, marks old `pending` rows and
timeout failures as `unknown`, so the first refresh after deploy can't resend emails that were already delivered.

## Password reset (since migration 0004)

Migration `0004_password_resets` adds one table, `password_resets`. It's additive: nothing existing is changed, and
it runs on the next deploy like the others. Reset links use `APP_URL`, which must be the public HTTPS address.
Resets, like sign-in, stay disabled until the production access gate is open.

## Notification preferences and profile pictures (since migration 0005)

Migration `0005_profile_and_preferences` is additive:

- four nullable or defaulted columns on `users` (`brief_weekdays`, `brief_topics`, `alert_topics`, `avatar_version`);
- one new table, `user_avatars`;
- two `UPDATE`s that carry existing choices over: weekday briefs become Monday to Friday, and "all monitored news"
  becomes every topic.

Nothing is dropped. The older `digest_days` and `digest_scope` columns stay and are kept in step.

### Profile photos: built, switched off (developer reference)

Photo upload on **My account** is finished and tested but **off in production** (`PROFILE_PHOTOS_ENABLED` unset or
`false`). While it's off, the upload controls are hidden, the upload and remove actions refuse, `/api/avatars/…`
answers 404, and everyone shows as initials. Display names can still be changed. The `avatar_version` column and
`user_avatars` table exist but stay empty.

To switch it on later:

1. Choose where photos are kept (below). The database needs no setup; Supabase Storage needs steps 1–4 of the
   section after this one.
2. Set `PROFILE_PHOTOS_ENABLED=true` in Vercel (Production) and redeploy.
3. Restore the photo help: the `profile` topic in `src/components/help-content.tsx` and the My account section of
   `docs/USER-GUIDE.md` (both described photos before they were switched off; see git history).
4. Test locally first: `PROFILE_PHOTOS_ENABLED=true npx playwright test tests/e2e/profile.spec.ts`. Without it, that
   spec instead checks that photos are off.

Profile pictures are re-encoded on the server to one small 256 px WebP per person (typically 5–20 KB, with camera
and location details removed) and served only to signed-in staff from `/api/avatars/<id>?v=<version>`. Where they
are kept depends on `AVATAR_STORAGE`:

- `database` (default): in Postgres, table `user_avatars`. Nothing to set up.
- `supabase`: in a **private** Supabase Storage bucket. The browser never talks to Supabase: the server uploads and
  reads with a secret key, and the bucket has no public access.

Both work on the Supabase **Free plan**. Fifty staff photos come to about 1 MB, against 500 MB of database or 1 GB
of file storage. Image transformations, which are paid, aren't used: the server already resizes the photo.

### Moving profile pictures to Supabase Storage (optional)

1. **Create the bucket.** Supabase dashboard → **Storage** → **New bucket**:
   - Name: `avatars`.
   - **Public bucket: off.**
   - Restrict file size: on, **1 MB**.
   - Allowed MIME types: `image/webp`.

   Don't add any policies: with none, the public (publishable) key can't read or write anything in the bucket.

   Or, in **SQL Editor**:

   ```sql
   insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
   values ('avatars', 'avatars', false, 1048576, array['image/webp']);
   ```

2. **Create a secret key for News Desk.** **Project Settings → API Keys → Secret keys → Add new secret key**, named
   `news-desk-avatars`. Copy the `sb_secret_…` value. A separate key can be revoked on its own if it ever leaks. (The
   legacy `service_role` key also works, but Supabase is retiring legacy keys.)

   The key bypasses Row Level Security for the whole project, so treat it like `DATABASE_URL`: server-only, never in
   a `NEXT_PUBLIC_` variable, never in chat or email.

3. **Add the variables in Vercel.** **Project → Settings → Environment Variables**, Production only. Mark the key
   **Sensitive**.

   | Name | Value |
   | --- | --- |
   | `AVATAR_STORAGE` | `supabase` |
   | `SUPABASE_URL` | `https://<project-ref>.supabase.co` (Project Settings → Data API) |
   | `SUPABASE_SECRET_KEY` | the `sb_secret_…` key |
   | `SUPABASE_AVATAR_BUCKET` | `avatars` (optional; this is the default) |

   Add the same lines to `.env.vercel` so the check below can use them.

4. **Check it** from your computer: `npm run check:prod`. It reads the bucket settings and lists at most one object;
   it changes nothing. Expect `✓ Supabase Storage (bucket "avatars"): private, key accepted`.

5. **Redeploy**, upload a photo under **My account**, and confirm `users/<id>.webp` appears in the bucket.

Pictures saved in the database before the switch keep showing, and move to the bucket when the person next uploads
one. To switch back, set `AVATAR_STORAGE=database`. Anyone who uploaded while Storage was on then shows initials until
they upload again; their pictures stay in the bucket.

Note: Storage objects aren't included in database backups. That's acceptable for profile photos, which people can
upload again.

Server actions accept request bodies up to 3 MB (`next.config.ts`). Uploads are cropped and shrunk in the browser
first, so a real one is far smaller.

## Developer tools, announcements and versions (since migration 0006, version 1.1.0)

Migration `0006_announcements` is additive: one new table, `announcements`. It runs on the next deploy.

- **Developer tools** (`/developer`) appear only for accounts with `is_developer`. Every action checks that flag on the
  server and is written to the audit log.
- **Announcements** are emailed from `ANNOUNCEMENT_FROM`, default `CAEDM News Desk <notifications@caedm.ca>`, with
  Reply-To set to the developer who sent them.
  - Over SMTP, the account in `SMTP_USER` must be allowed to send as that address. If `EMAIL_FROM` is already
    `notifications@caedm.ca`, nothing changes.
  - With Microsoft Graph, mail always comes from `GRAPH_SENDER`.
  - Use **Send a test to me** first: a refused sender shows up there as a failed email with the server's reason.
  - Copies that don't fit in the 35 s after the click stay pending and go out with the next background refresh.
    That runs within minutes while anyone is signed in.
- **Developer access** for a successor:
  1. Give it under Developer tools. It needs your password, and the person is emailed a security notice.
  2. To make them the *primary* developer (Help & support contact, feature-request recipient, restored on every
     deploy), change `DEVELOPER_NAME` and `DEVELOPER_EMAIL` in Vercel and redeploy.
  3. Then they can remove the previous developer's access.
- **View as another role** sets an httpOnly cookie that only ever lowers the developer's role for their own requests.
  It is ignored for anyone without `is_developer`, and cleared on sign-out.
- **Versions.** The About page shows the version from `src/lib/releases.ts`, and the build's commit when Vercel
  provides `VERCEL_GIT_COMMIT_SHA`. For every release:
  1. raise `version` in `package.json`;
  2. add an entry at the top of `src/lib/releases.ts`;
  3. note it in `docs/PROGRESS.md`.

  `npm run check` fails if the two versions disagree.

## Production readiness checklist

- [ ] Vercel non-profit/in-house use confirmed in writing by Vercel
- [ ] Supabase project in Canada (Central); Data API disabled; DB password in a password manager
- [ ] Supabase strings in `.env.vercel`, imported to Vercel (Production only), redeployed, `/api/health` OK
- [ ] `CRON_SECRET` set; both cron jobs visible; a manual run returns `checked: 4`
- [ ] Supabase `news-desk-refresh` job created (step 4); `cron.job_run_details` shows `succeeded`
- [ ] IT allows SMTP port 587 from the internet (or provides Graph/M365); test brief received
- [ ] Developer admin signed in; Communications staff invited with the right roles
- [ ] Brief recipient, alert hours and priority rules reviewed by Communications
- [ ] Backups: check what your Supabase plan includes (free plans may not offer downloadable backups) and
      schedule a periodic `pg_dump` for retention.
- [ ] Custom domain (optional): Vercel → Domains, DNS record from IT, update `APP_URL`

## Verified locally in production mode (2026-10-28)

Ran `next start` with `NODE_ENV=production`, the postgres-js driver over a Postgres network connection,
live SMTP to a local mail catcher, and sign-in enabled. **20/20 checks passed**:
- health and security headers
- cron rejecting missing or wrong secrets
- cron with the secret collecting 154 real stories from all 4 sources in ~26 s
- no dev sign-in in production
- invitation email → password → sign-in
- live indicator
- news search
- priority override
- source health
- adding the real CAEDM feed through the UI
- brief preview delivered by SMTP
- feature request emailed to the developer with Reply-To
- public access request reaching the admin dashboard
- mobile layout

## Self-hosting alternative

The same build runs on any server with Node 24 and Postgres:
- `npm ci && npm run build && npm run db:setup`
- run `npm start` as a service
- either run `npm run worker` (refreshes every minute) or call `/api/cron/tick` from the system scheduler
