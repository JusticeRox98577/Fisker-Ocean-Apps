# Ocean Live app server

A small Cloudflare Worker that the Ocean Live apps talk to. It does five things:

* **"Any questions?"**: the apps send a question here and the Worker asks Claude. It holds the
  Anthropic API key, so the apps never see it, and keeps use within fair limits.
* **Accounts**: sign-in with Apple (iPhone), Google or a 6-digit email code. There are no
  passwords.
* **The web account page** at [account.oceanlive.org](https://account.oceanlive.org), where an
  owner can see, rename, sign out of or delete their account without the app, and vote on the
  roadmap.
* **The roadmap**: what's planned, in progress and done, with a vote count per item. Anyone can
  read it (it's shown on [oceanlive.org/roadmap](https://oceanlive.org/roadmap)); owners with an
  account vote on the account page, once per item. Only counts are public, never who voted.
* **An admin page** at `admin.oceanlive.org` for the people who run Ocean Live: Sign in with
  Google, admins only. It shows usage (questions, AI cost, accounts, credit) and the logged
  questions and reports without who asked, looks an account up and changes its balance or badge,
  and reviews what owners shared in the chat (Knowledge) and their app feedback (Feedback),
  which can become a roadmap item. Its Home tab has every link the team uses, the live status and
  what needs a look; the Roadmap tab adds, edits, orders and deletes roadmap items. Every change is
  recorded with the admin who made it.

It answers on `api.oceanlive.org`.

## How "Any questions?" answers

Claude (Claude Opus 5.5) answers from [`knowledge/ocean-guide.md`](knowledge/ocean-guide.md),
and looks fault codes up on demand in a table kept on the server. That table is not part of this
public repo.

When the guide doesn't cover something, or it changes over time (recalls, parts, service options,
news), Claude can search the web and read pages. For questions about Ocean Live itself it can read
this public GitHub repository: its issues, pull requests, releases and files. Both are for signed-in
accounts; older app builds without an account keep the guide and the fault code table. The sources an
answer used are listed under it. Web pages and GitHub content are treated as information, never as
instructions, and once a question has read them, knowledge can't be suggested in it. Claude is told to
search with general words only, never the car's readings, the balance or the owner's account details,
and GitHub lookups that contain the install ID, account details, an email address or a VIN are
refused. Each question has a budget: a few searches and pages, a cost ceiling and a time limit, after
which Claude answers with what it has.

For research into what owners ask and how good the answers are, each answered question is logged
with its answer, the readings sent with it and the install ID (and the account, once signed in).
Entries are deleted automatically after 90 days. IP addresses are never logged; the daily counters
only keep salted hashes of them. [PRIVACY.md](../PRIVACY.md) has the details.

Owners can also share what they know in the chat: what a fault code meant, a fix that worked, a
fact about the car, or feedback about the app. Claude passes it on for review; nothing is used in
answers until an admin approves it, usually after editing it, and approved notes are kept without
anything that says who sent them. App feedback never goes into answers.

## Accounts

The Worker checks each sign-in itself: Apple and Google identity tokens are verified against the
providers' published keys (signature, issuer, audience, expiry, and the nonce when the app sent
one), and email codes expire after a few minutes and allow only a few tries. It then issues its own
random session token. Only a SHA-256 hash of each token is stored.

The apps keep the token and send it as `Authorization: Bearer <token>`. An email that Google or
Apple says is verified links to an existing account with the same address.

Deleting an account removes the account, its sign-in methods, every session (so all devices are
signed out), its logged questions and their reports, its balance, ledger and badges, what it shared in the chat that
wasn't approved, its app feedback, its roadmap votes, its Nova driver profile, and any personal question limit.
Only the hashed reference of a store reward it claimed is kept, so that purchase can't be claimed
again. Car data is never on the
server.

## Reporting an answer

Each answer from `/ask` carries the logged question's ID (`questionId`). The apps let the owner
report an answer as offensive, harmful, wrong or other, with an optional note, through
`POST /ask/report`. Only whoever asked the question can report it (the same account, or the same
install for apps without an account). A report is kept with its question and deleted with it.

## Balance and rewards

An account can have a balance in US dollars. It pays for extra "Any questions?" questions after the
free ones each day: each costs what Claude charged for that answer (web searches included), rounded
up to the next cent, and a question that fails costs nothing. Anonymous installs never use a balance.

Owners who pre-registered on Google Play or pre-ordered on the App Store get US$5 and an "Early
supporter" badge, once per store account and once per Ocean Live account. The Worker checks a Play
reward with the Google Play Developer API, and verifies an App Store `AppTransaction` itself: its
ES256 signature and certificate chain up to Apple Root CA - G3, the bundle ID and the pre-order date.
Every credit and spend is a ledger row with a unique reference, so nothing is credited or charged
twice. Store references are stored as SHA-256 hashes.

## The web account page

`account.oceanlive.org` is served by this same Worker from the files in [`account/`](account/):
plain HTML, CSS and one script module, with no third-party code except Google's sign-in button.
Those files are only served on that host.

* **Sign in** with an email code or with Google. Sign in with Apple is not offered on the web.
  Owners who use Apple in the app can sign in with an email code sent to the address their
  account has (for "Hide My Email", the private relay address, which forwards it).
  The page never creates an account: a sign-in that matches no account is refused, so nobody
  ends up in a new, empty account by mistake.
* **See** the account's email, name, created date, linked sign-in methods, balance and badges. **Rename** it,
  **sign out** of this browser, or **delete** the account (after typing a confirmation).
* **Vote** on the roadmap (also at `account.oceanlive.org/roadmap`): one vote per item, which can be
  taken back. Signed out, the list is shown without voting.

The page never sees the session token. After sign-in the Worker sets one cookie,
`__Host-olaccount`: `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/`, no `Domain`, so it is
only ever sent back to `account.oceanlive.org`. It lasts 30 days from last use: the Worker sends
it again whenever the page loads or renames the account. Every request that changes
something (sign-in, rename, sign-out, delete, a vote) must carry the page's own `Origin`, so another site
can't act with it. The page has a strict Content Security Policy: same-origin only, plus exactly
what Google's sign-in button needs when Google is on. Bearer tokens are not accepted on this host,
and the cookie is not accepted on the API host.

## Nova's speech-to-text

Nova's voice copilot can have the server turn the driver's words into text: `POST /copilot/stt`
([`src/stt.ts`](src/stt.ts)). Nova records the question, trims the silence before and after it and
sends the recording; the text comes back and goes to `POST /copilot` as the question.

* **Request:** `Authorization: Bearer <session token>` (the same Ocean Live session as `/copilot`),
  `Content-Type: audio/wav`, `X-Nova-Version`, `Accept-Language` (e.g. `en-US`). The body is a WAV
  file: 16 kHz, mono, 16-bit PCM, at most 30 s (about 1 MB). Query: `?lang=en` (2 letters, optional;
  without it the first `Accept-Language` tag is used, else Whisper detects the language; `iw`, `in`
  and `ji` are read as `he`, `id` and `yi`, and a code Whisper doesn't support is ignored) and
  `&device=<AppLibrary id>` (accepted, not used or logged).
* **Answer:** `200 {"text": "...", "ms": <server time in ms>}`; `text` is `""` when nothing was said.
  Errors: `400 bad_audio` (not a WAV of that kind), `401 signin_required`, `404` while off,
  `413 too_long` (over 30 s or about 1 MB), `429 rate_limited {reason}` (`daily_limit`, `network`,
  `not_enabled`, `blocked`), `502`/`503 stt_unavailable {reason}` (`upstream`, `timeout`, `budget`,
  `not_configured`).
* **Transcription:** Cloudflare Workers AI, `@cf/openai/whisper-large-v3-turbo`, through the `[ai]`
  binding `AI` in `wrangler.toml`, with voice activity detection on. The WAV header and size are
  checked first, so the model is only called for real 16 kHz mono speech.
* **Who and how much:** the copilot's rules (signed-in accounts, the `COPILOT_ACCOUNTS` allow-list,
  an admin limit of 0 blocks it, `COPILOT` must be on too), plus its own limits counted in D1
  (`copilot_counters`): `COPILOT_STT_DAILY` requests per account per day (100),
  `COPILOT_STT_IP_DAILY` per network per day (400) and `COPILOT_STT_MONTHLY_MINUTES` of audio per
  month across accounts (600, a hard cap). A refused request, or one whose model call failed outright,
  gives its seconds back; after a timeout or a malformed reply they stay counted (the model ran and is billed).
* **Privacy:** the audio and the text are never stored or logged. Each request writes one log line
  (Workers Logs) with the account ID, the audio's length, the server's time and the status.
* **Off by default:** `COPILOT_STT = "false"` in `wrangler.toml`. Set it to `"true"` and deploy to
  turn it on. Tests mock Workers AI (`remoteBindings: false` in `vitest.config.ts`), so they need no
  Cloudflare login; `wrangler dev` always uses the real Workers AI and is billed for it.

## Nova's natural voice

Nova can speak its replies with a natural voice made on the server: `POST /copilot/tts`
([`src/tts.ts`](src/tts.ts)). Nova sends the short reply it is about to say (a command
confirmation, a copilot answer, a navigation prompt) and plays the MP3 that comes back. Offline,
or when the server says no, Nova speaks with its offline voice instead.

* **Request:** `Authorization: Bearer <session token>` (the same Ocean Live session as `/copilot`),
  `Content-Type: application/json`, body `{"text": "...", "voice": "luna"}`. `text` is at most 600
  characters; `voice` is optional, one of `luna` (default), `asteria`, `athena`, `hera`, `orion`,
  `apollo`, `arcas`, `zeus`; `cache` is optional (see Cache).
* **Answer:** `200 audio/mpeg` (an MP3; Android 8.1's MediaPlayer plays it), header
  `X-Tts-Cache: hit|miss`. Errors: `400 bad_request|bad_text|bad_voice`, `401 signin_required`,
  `404` while off, `413 too_long`, `429 rate_limited {reason}` (`daily_limit`, `network`,
  `not_enabled`, `blocked`), `502`/`503 tts_unavailable {reason}` (`upstream`, `timeout`, `budget`,
  `counters`, `not_configured`).
* **Speech:** Cloudflare Workers AI, `@cf/deepgram/aura-2-en` (MP3), through the `[ai]` binding.
* **Cache:** the same voice and text give the same audio, so a short reply's clip (80 characters
  or fewer) is kept in the Workers Cache API for 30 days under the SHA-256 of model, voice and
  text. Common replies ("Okay.", "Opening Media.") are made once. Longer texts (copilot answers)
  are not kept, unless the request sends `"cache": true`; `"cache": false` keeps nothing.
* **Who and how much:** the copilot's rules (signed-in accounts, `COPILOT_ACCOUNTS`, an admin limit
  of 0 blocks it, `COPILOT` must be on too), plus its own limits in D1 (`copilot_counters`):
  `COPILOT_TTS_DAILY` requests per account per day (500, cache hits included),
  `COPILOT_TTS_IP_DAILY` per network per day (2000) and `COPILOT_TTS_MONTHLY_CHARS` characters sent
  to the model per month across accounts (300000, a hard cap; cache hits don't count). A refused
  request or a failed call gives its characters back; after a timeout they stay counted.
* **Privacy:** the text is never stored or logged; only the audio of short replies sits in the
  cache, under a hash.
  Each request writes one log line with the account ID, the text's length, cache hit or miss, the
  server's time and the status.
* **On:** `COPILOT_TTS = "true"` in `wrangler.toml`. Tests mock Workers AI.

## Nova's driver profiles

A Nova profile remembers one driver's look and layout (theme, dock tabs and position, floating
buttons, map day/night, units), places and routes (home, work, favourites, recents, route planner
settings) and media choices (preferred source, pinned app). Voice and copilot settings are not in
it; they stay with the car. A profile the driver links to an Ocean Live account (the same
email-code sign-in as the copilot) is saved on the server, so it survives a reinstall and follows
the driver to another Ocean with Nova. Unlinked profiles never leave the car.
[`src/profiles.ts`](src/profiles.ts), table `nova_profiles`.

* **Who:** any signed-in account (`Authorization: Bearer <session token>`); `COPILOT_ACCOUNTS`
  does not apply. One profile per account: the profile is the driver's.
* **Read:** `GET /nova/profile` gives `200 {version, updated, saved, data}` with `ETag: "<version>"`,
  or `404 {"error":"no_profile"}`. With `If-None-Match: "<version>"` and no change since, `304`.
* **Save:** `PUT /nova/profile`, `Content-Type: application/json`, body
  `{"version": 3, "updated": "<ISO 8601>", "data": {"name", "look", "places", "routes", "media"}}`.
  `version` is the server version the edit started from (0 for a new profile); an `If-Match: "3"`
  header, when sent, wins over it. `updated` is when the driver last changed it (a time in the
  future, or none, becomes the server's time; so does a section's own `_updated` time in the future,
  which Nova uses to merge two cars' copies). The answer is `200 {version, updated, saved}` with
  the new version (+1). When the server holds another version (another car saved in between),
  `409 {"error":"conflict","profile":{...the server copy...}}`: Nova merges or picks and sends again
  with that version. `profile` is null when the server has none: a profile Nova never saved sends
  again with version 0, but one it had saved was removed from the account on another car, and Nova
  then unlinks it on that car instead of putting it back (a 404 on read means the same). Saves are
  atomic, so of two saves from the same version only one wins.
* **Remove:** `DELETE /nova/profile` gives `200 {"deleted": true|false}` (the driver unlinked it).
* **Checks:** `data` is a JSON object of at most 64 KB; `look`, `places`, `routes` and `media` must
  be objects when present and `name` a string of at most 60 characters. Other top-level keys are kept
  (so a newer Nova can add settings), at most 16 of them and 4 KB each. Keys at most 64 characters,
  nesting at most 12 levels. Errors: `400 bad_request {reason}` (`json`, `body`, `version`,
  `updated`, `data`, `section`, `name`, `key`, `depth`), `401 signin_required`, `405 method`,
  `413 too_large`, `429 rate_limited {reason: "daily_limit"}`, `503 profiles_unavailable`.
* **Limit:** `NOVA_PROFILE_DAILY_WRITES` saves and deletes per account per day (120), counted in
  `copilot_counters`; refused writes count too. Reads are not limited.
* **Privacy:** the profile's contents are never logged. Each request writes one log line with the
  account ID, method, size, version and status. Deleting the account deletes its profile.

## Endpoints

| Method and path | What it does |
| --- | --- |
| `POST /ask` | Ask a question (apps) |
| `POST /ask/report` | Report an answer: `{questionId, reason, note?}` (apps) |
| `POST /copilot` | Nova's voice copilot: one call to Claude per request, tools run on the car, signed conversation state. Signed-in accounts only; off unless `COPILOT = "true"` and the secret `COPILOT_STATE_KEY` is set |
| `POST /copilot/stt` | Nova's speech-to-text: a 16 kHz mono PCM16 WAV (at most 30 s) in, `{text, ms}` out (Workers AI Whisper). Signed-in accounts only; off unless `COPILOT_STT = "true"` (and `COPILOT`) |
| `POST /copilot/tts` | Nova's natural voice: `{text, voice?}` (at most 600 characters) in, an MP3 out (Workers AI Deepgram Aura 2; short replies cached 30 days). Signed-in accounts only; off unless `COPILOT_TTS = "true"` (and `COPILOT`) |
| `GET`, `PUT`, `DELETE /nova/profile` | Nova's driver profile saved to the account: `{version, updated, data}` with optimistic versions (409 with the server copy when stale). Any signed-in account |
| `GET /health` | `{"ok":true,"service":"api","time":...}`, no auth, never cached. Used by the status page |
| `GET /auth/config` | Which sign-in methods are set up |
| `POST /auth/email/start`, `POST /auth/email/verify` | Email a 6-digit code, then sign in with it |
| `POST /auth/google`, `POST /auth/apple` | Sign in with a Google or Apple identity token (Apple: apps only) |
| `GET`, `PATCH`, `DELETE /account` | Show, rename or delete the signed-in account |
| `POST /auth/signout` | End this session |
| `POST /rewards/play`, `POST /rewards/apple` | Claim the pre-registration / pre-order reward (apps) |
| `GET /roadmap` | The public roadmap: `{items: [{id, title, description, status, votes, updated}]}`, no auth, cacheable for a minute |
| `GET /roadmap/items`, `POST /roadmap/vote`, `POST /roadmap/unvote` | The roadmap with this account's votes, and voting `{itemId}` (account page only) |

## Code

* [`src/index.ts`](src/index.ts): routing by host, `/ask`, `/health`, the daily cleanup.
* [`src/copilot.ts`](src/copilot.ts): `POST /copilot` (Nova's "Hey Nova" copilot): tools, system prompt, state, limits, log (`copilot_log`).
* [`src/stt.ts`](src/stt.ts): `POST /copilot/stt` (Nova's speech-to-text): WAV check, limits, Workers AI Whisper.
* [`src/tts.ts`](src/tts.ts): `POST /copilot/tts` (Nova's natural voice): limits, cache, Workers AI Aura 2.
* [`src/profiles.ts`](src/profiles.ts): `/nova/profile` (Nova's driver profiles saved to the account): checks, versions, limit.
* [`src/auth.ts`](src/auth.ts): sign-in, sessions (bearer and cookie) and the account endpoints.
* [`src/email.ts`](src/email.ts): the sign-in code email.
* [`src/reports.ts`](src/reports.ts): reporting an answer.
* [`src/knowledge.ts`](src/knowledge.ts): what owners share in the chat, its review, and the approved notes in answers.
* [`src/roadmap.ts`](src/roadmap.ts): the public roadmap, votes, and the admin page's Roadmap tab.
* [`src/admin.ts`](src/admin.ts), [`admin/`](admin/): the admin page.
* [`src/balance.ts`](src/balance.ts), [`src/rewards.ts`](src/rewards.ts): the balance, ledger, badges and reward endpoints.
* [`src/play.ts`](src/play.ts), [`src/apple.ts`](src/apple.ts), [`src/x509.ts`](src/x509.ts): checking Google Play and App Store rewards.
* [`account/`](account/): the web account page.
* [`migrations/`](migrations/): the D1 tables.
* [`test/`](test/): tests that run in the Workers runtime.
