# Reading Friends — Comments and Reader Library API

Cloudflare Worker APIs and moderation tools for the **أصدقاء القراءة** Astro site.

## Architecture

- **Astro + GitHub Pages:** public Arabic RTL website and the Reader Library catalogue and submission form.
- **Cloudflare Worker:** public API, moderation endpoints, and individual published Reader Library pages.
- **D1 `reading-friends-comments`:** comments, admin sessions, and private reader suggestions.
- **D1 `reading-friends-library`:** book reviews, summaries, impressions, and hashed submission rate-limit counters. This database is separate from comments and suggestions.

The Reader Library database is provisioned independently. Its schema lives in `library-migrations/`; the comments and suggestions schema lives in `migrations/`.

## Reader Library

Public site pages:

- `/library/` — searchable public catalogue of approved submissions.
- `/share-review/` — open submission form; no account or email address is required.
- Individual approved entries are served at `/library/reader-<12 hex characters>` on the Worker origin and have shareable canonical URLs.

Submission API:

- `POST /api/library/submissions` — accepts a review, summary, or reading impression. New entries are stored as `pending`.
- `GET /api/library?type=review&q=...` — approved entries only.
- `GET /library/:slug` — an individual public HTML page; returns 404 unless the entry is approved.

Moderation API:

- `GET /api/admin/library/submissions?status=pending` — authenticated queue.
- `PATCH /api/admin/library/submissions/:id` — approve or reject with `X-CSRF-Token`.
- `DELETE /api/admin/library/submissions/:id` — permanently delete with `X-CSRF-Token`.
- Admin panel: `/library-admin.html`.

The public site displays only approved entries. Reader text is treated as plain text and escaped in public HTML; admin interfaces use DOM `textContent`, not HTML injection. Submissions are limited to three per source address per hour; the database stores an HMAC keyed with the server secret rather than a raw or directly guessable IP hash. Old rate-limit rows are removed by the scheduled cleanup.

## Comments and suggestions

Comments API:

- `GET /api/health` — service and both D1 schemas health.
- `GET /api/comments?path=/posts/example/&limit=20&before=...` — approved comments only, paginated.
- `GET /api/challenge?path=/posts/example/` — short-lived proof-of-work challenge.
- `POST /api/comments` — submits a plain-text comment for moderation.

Reader suggestions:

- `POST /api/suggestions` — submit a private suggestion with optional nickname.
- `GET /api/admin/suggestions?status=pending` — authenticated moderation queue.
- `PATCH /api/admin/suggestions/:id` — set `considering`, `implemented`, or `rejected`.
- `DELETE /api/admin/suggestions/:id` — permanently delete.
- Public form: `/suggestions/`; moderation: `/suggestions-admin.html`.

## Admin sessions

- `POST /api/admin/login` — password login; issues an HttpOnly, Secure, SameSite=Strict session cookie and a CSRF token.
- `GET /api/admin/comments?status=pending` — comment moderation queue.
- `PATCH /api/admin/comments/:id` — approve or reject with `X-CSRF-Token`.
- `DELETE /api/admin/comments/:id` — delete with `X-CSRF-Token`.
- `POST /api/admin/logout` — revoke the server-side session.

All moderation panels share the same signed, time-limited session and CSRF protection.

## Privacy and security

- Reader submissions collect book metadata, contribution type, text, optional display name, and fields relevant to reviews. No account or email is required.
- Comments, suggestions, and Reader Library entries remain private until approved; only approved Reader Library entries and comments are returned publicly.
- User content is rendered as text, not executable HTML.
- SQL statements use bound parameters and inputs are length- and value-validated.
- API CORS is restricted to the exact blog origin.
- Admin sessions are revocable and purged after expiry.
- Reader Library and suggestion rate limiting store HMACs keyed with the server secret, not raw IP addresses or directly guessable plain hashes.

## Deployment

The dedicated GitHub Actions workflow provisions or reuses the two D1 databases, applies their migrations, deploys this Worker, configures the existing admin secrets, checks health, and runs end-to-end smoke tests.

Required repository secrets:

- `CLOUDFLARE_API_TOKEN`
- `READING_FRIENDS_ADMIN_PASSWORD`
- `READING_FRIENDS_SESSION_SECRET`

Never place secret values in source files, commit messages, or chat.
