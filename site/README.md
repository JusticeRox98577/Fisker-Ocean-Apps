# oceanlive.org

The Ocean Live website: what the app does, the Android downloads, help, fault codes, the
mailing list sign-up, and the privacy policy and account pages the app stores link to.

It is plain HTML, CSS and JavaScript ES modules, with no frameworks, no cookies, no analytics
and no third-party requests: fonts (Sora and Nunito Sans), scripts, the 3D models and the downloads are all served from
oceanlive.org. A small Cloudflare Worker serves the files and passes the mailing list's public
endpoints on to the mail Worker (`mail/`) and the public roadmap on to the app server
(`ask-proxy/`), fills the community notes pages from the app server, serves the APK
downloads from Cloudflare R2, takes the Driftwood report form and redirects the old Nova page paths, so the pages only ever talk to
oceanlive.org.

## Pages

| Page | What it is |
| --- | --- |
| `/` (`public/index.html`) | Home page, written by hand in the Driftwood beach style (`brand/driftwood.md` at the repository root): the beach hero with its text on a Shell panel, Driftwood, the Driftwood family band, the phone app (live data, features, 12V, fault codes, platforms, what you need), downloads, the mailing list, privacy, car sleep and the FAQ |
| `/help` | How to use the app: the adapter, getting connected, each tab, the 12V watch, car screens and watches, your account, troubleshooting |
| `/codes` | How Ocean fault codes are built, the codes confirmed on real Ocean cars (with search), the modules the app scans and when clearing codes is safe |
| `/news`, `/list/confirm`, `/list/unsubscribe` | Mailing list sign-up, and the pages its emails link to |
| `/privacy` | Privacy policy, the same text as `PRIVACY.md` |
| `/delete-account` | How to delete an account and what is deleted |
| `/preregistration-terms` | Terms of the Google Play pre-registration reward |
| `/credits` | Credits and licences |
| `/codes/<code>` | One page per fault code confirmed on Ocean cars |
| `/modules`, `/modules/<id>` | The 39 modules the app scans, one page each |
| `/glossary`, `/glossary/<term>` | What the readings in the app mean, one page each |
| `/releases`, `/releases/<version>` | Every release from `CHANGELOG.md`, one page each |
| `/calculators` | Charging time and cost, and a 12V battery check |
| `/roadmap` | What is planned, in progress and done, with vote counts (voting is on account.oceanlive.org) |
| `/community`, `/community/<id>` | Notes from Ocean owners, approved on the admin page (filled in by the Worker) |
| `/about`, `/press` | Who makes Ocean Live, and the press kit |
| `/inside` | Inside Driftwood Harbor: the Driftwood Harbor boards in 3D with their real parts (`js/inside.js`, `inside.css`, `models/nova-core.glb`, `models/video-card.glb`, `img/inside/`; built by `docs/inside` in the Oceanlive-nova repo) |
| `/launcher` | Driftwood demo ("Try Driftwood in your browser"): the five spaces (Home, Drive, Media, Car, Apps) with segment chips and sample data, in the Driftwood day palette with a Day/Night switch, sideways (left dock with the pinned cabin temperature) or upright (bottom bar). Harbor-only controls say "Needs Driftwood Harbor". `?night`, `?upright`, `?space=` and `?seg=` open it in a given state. A page of its own that does not load `styles.css` (`launcher.css`, `js/launcher.js`) |
| `/driftwood` | Get Driftwood (formerly Nova): the landing page with the three install paths (centre screen with a Shell key, AI box or Pulse download, Driftwood Harbor), the five spaces and the car-data sources, then the AI box and Pulse download (`js/nova-launcher.js`; the file stays `OceanLive-Nova.apk`) |
| `/driftwood-guide` | The Driftwood user guide: install (the same steps as `/driftwood-shell`), moving from a test build, the five spaces and their segments, voice commands, car data, settings and troubleshooting |
| `/driftwood-shell` | Make a Driftwood Shell install key (formerly the Nova Pico) from an RP2040 board, and install Driftwood on the car's screen with it; the firmware is `files/driftwood-shell.uf2` |
| `/plan` | The Driftwood plan: the hardware, prices and dates |
| `/driftwood/report` | The Driftwood report form: owners send a problem, idea or question (with up to 3 photos). Stored privately and emailed to the team; see [Driftwood reports](#driftwood-reports) (`js/nova-report.js`, `src/report.js`) |
| `/nova-launcher`, `/nova-guide`, `/nova/report`, `/nova` | Old names: `src/worker.js` answers them with a 301 to the Driftwood page (`RENAMED`; `wrangler.jsonc` `run_worker_first` sends them to the script) |
| `/site-index` | Every page, grouped |

The fault code, module and glossary pages are made only from the public owner guide
(`ask-proxy/knowledge/ocean-guide.md`) and the app's own module list; they are not a full code table.

## How it is organised

| Path | What it is |
| --- | --- |
| `public/` | Everything the site serves |
| `public/styles.css`, `public/app.js` | Shared styles and script |
| `public/js/` | Page modules: the mailing list forms, the fault code search, the calculators, the roadmap, the report form, the Driftwood download, Inside Driftwood Harbor and the old 3D blueprint (`js/scene/`, unused) |
| `public/data/ocean-codes.json` | The data behind `/codes` |
| `src/worker.js` | The Worker script for `/api/*` (the mailing list and the roadmap), the community notes pages and the APK downloads |
| `src/report.js` | The Driftwood report form's endpoint (`POST /api/nova/report`) and its retention clean-up; `src/report-limits.js` (its rate limits and the daily clean-up alarm, a Durable Object) and `src/image-clean.js` (removes photos' hidden data) |
| `tools/` | Node scripts that write the generated pages (`build-*.mjs`; `build-shell.mjs` wraps the hand-written pages in the shared shell), the code data, the 3D model and the blueprint drawing, and check the site (`check-site.mjs`, which also fails on text under 13px) |
| `design-system/` | The site's design notes |

## Driftwood reports

Driftwood was called Nova, and the report form's machine names keep the old name on purpose: the API path
`/api/nova/report`, the R2 prefix `private/nova-reports/`, the `nova@` mailbox and the `NR-` numbers.

`/driftwood/report` replaced the GitHub issue form for Driftwood, so photos of a car's screen and owners'
contact details are no longer public. `POST /api/nova/report` (`src/report.js`) checks every field
(known fields only, lengths, choices, a honeypot named `hp_nr`, photos sniffed as JPEG, PNG or WebP,
5 MB each and 12 MB together; HEIC is refused because its location data can't be removed on the
server, and the page converts HEIC to JPEG where the browser can), removes each photo's hidden data
(`src/image-clean.js`: Exif with GPS, XMP, comments, text chunks, anything after the picture's end),
stores the report and gives the owner a number like `NR-123456` to quote on Discord. Then it emails
the report, photos attached, with the reporter's Discord name in the subject and Reply-To set to
their email when they gave one.

- **Limits** (`src/report-limits.js`): a Durable Object, `ReportLimits` (binding `REPORT_LIMITS`,
  SQLite storage, created by the `migrations` entry in `wrangler.jsonc` on deploy), counts
  atomically, so requests sent all at once can't slip past a limit. Knobs in `wrangler.jsonc` `vars`:
  - `REPORT_TRIES_PER_IP_HOUR` (20): form posts per network per hour, valid or not, counted before
    the body is read.
  - `REPORTS_PER_IP_HOUR` (5): reports per network per hour.
  - `REPORTS_PER_DAY` (100): reports per UTC day in total; over it the form is closed until tomorrow.
  - `REPORT_EMAILS_PER_DAY` (20): report emails per UTC day; over it reports are stored but not
    emailed (`not-emailed.txt` says `daily_email_limit`). The mail Worker also caps `nova@` at 20
    notices a day (`NOTICE_PER_DAY` in `mail/wrangler.jsonc`), so form spam can't use up the shared
    `SEND_PER_DAY` budget that the hardware beta's sign-in emails need.

  The network (IPv4 address or IPv6 /64) is kept only as a SHA-256 hash with a random salt the
  Durable Object makes and keeps itself: there is no salt secret to set. The page also sends a random
  token per report, so a retry after a dropped connection (or a double tap) gets the same number
  instead of a second report.
- **Storage:** the existing R2 bucket `ocean-live-downloads` (binding `DOWNLOADS`), under
  `private/nova-reports/<number>/` (`report.json`, `photo-N.<ext>`, and `not-emailed.txt` when the
  email didn't go out). The bucket has no public r2.dev address and no custom domain (checked
  14 December 2026; keep it that way): the only way in is `/downloads/`, which serves only the
  download keys and refuses anything under `private/` (`servableDownloadKey` in `src/worker.js`).
  Read reports in the Cloudflare dashboard (R2, ocean-live-downloads, `private/nova-reports/`) or with
  `npx wrangler r2 object get`.
- **Retention:** a daily Durable Object alarm in `ReportLimits` (`alarm()` in `src/report-limits.js`,
  about 05:17 UTC; no cron trigger, as the account's free cron triggers are all used) deletes reports
  365 days after they were sent (`cleanReports()` in `src/report.js`), and ended counters and tokens
  in the Durable Object (which also drops them on every request). Every call to the object sets the
  alarm if none is set, and the Worker wakes the object once per isolate, so the alarm is set after a
  deploy even before a report is sent. The R2 clean-up lists in pages and deletes in batches with a
  budget; when it runs out it saves where it stopped and carries on 5 minutes later. A failed run is
  retried an hour later. So a report is gone at most about a day after it turns 365 days old. Emailed copies (in `REPORT_TO`'s inbox, which may be
  with an outside provider, and the sender's Sent folder in webmail) are not deleted automatically:
  each email says the date by which it must be deleted, and the privacy policy promises it.
- **Email:** through the mail Worker's `Notify` entry point (binding `NOTIFY`), which needs the
  mail Worker deployed with `replyTo`, `attachments` and `NOTICE_PER_DAY` support first
  (`mail/src/notify.ts`; an older one sends the email without the photos and Reply-To). It is sent
  from `REPORT_FROM` (`nova@oceanlive.org`), which **must be created as a mailbox in webmail**
  (mail.oceanlive.org, add mailbox), or the mail Worker refuses to send and the report is only
  stored. Copies land in that mailbox's Sent folder. To use an existing mailbox instead, set
  `REPORT_FROM` to it (for example `support@oceanlive.org`) and change `NOTICE_PER_DAY` to match.
  Mail errors are logged with every address blanked out, so `REPORT_TO` never reaches the logs.
- **Secret** (from `site/`, never in this repository):
  `npx wrangler secret put REPORT_TO`: the address the reports are emailed to. Not set: reports are
  stored but not emailed (the form still works).

Tests: `node --test tools/report.test.mjs` (with `tools/worker.test.mjs` and
`tools/downloads.test.mjs`: `node --test tools/*.test.mjs`).

The 3D blueprint (`js/blueprint.js`, `js/scene/`) is no longer on the home page since the Driftwood redesign; the files stay
for now. It only starts with WebGL 2, and never with reduced motion or Save-Data; those
visitors see a static drawing instead.

## Licences

The site is part of Ocean Live and falls under the repository's `LICENSE`, except these
third-party works, which stay under their own licences: the 3D model and everything drawn from
it (`public/models/ocean.glb`, `public/img/ocean-blueprint.svg`, `public/email/header.*`, and
`tools/source/ocean-source.glb`) under CC BY 4.0 (see `tools/source/LICENSE-CREDIT.txt`),
three.js under MIT and GSAP under its Standard License (`public/vendor/`), and the fonts under
the SIL Open Font License (`public/fonts/`). `public/credits.html` lists them with links.
