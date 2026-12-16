# Ocean Live Hardware

The Nova beta tester sign-up, at **https://hardware.oceanlive.org**.

People leave their email, a few optional details (car, phone, which Nova products they'd test,
whether they'd install it themselves) and pick **the five features that matter most to them, in
order**. Answers are saved in Cloudflare D1, and you download them as a spreadsheet.

## Editing the page

Everything people see is in `public/index.html`. Look for the `<!-- EDIT: ... -->` comments:

| What | Where |
| --- | --- |
| Headline and intro | the `doc-hero` section |
| The product cards | the `The line-up` section |
| Car, phone, product and install choices | the `<select>` options and the `chip` checkboxes |
| **The feature list** | the `features` block: one `<label class="feature">` per feature |
| Questions and answers | the `Questions` section |

Each choice has a `value`, a short id (lower case letters, numbers and dashes, up to 40 characters).
That id is what's saved and shown in the spreadsheet. To add a feature, copy a `<label
class="feature">` line and give it a new id. Keep an id the same once people have answered, so old
and new answers still count together. The Worker accepts any id in that shape, so changing the
page never needs a code change. `npm test` checks that every feature id on the page is one the
Worker accepts.

The number of picks (5) is `MAX` in `public/app.js` and `MAX_FEATURES` in `src/form.ts`.

To close sign-ups, set `CLOSED` to `"true"` in `wrangler.jsonc`. The page then says sign-ups are
closed, and the API refuses new ones. The invitation email's wording is in `src/testers.ts`
(`invitation`), and the yes/no page is `public/invite.html`.

## Who sees what

- **Everyone** sees counts only, on the sign-up page (`GET /api/stats`): how many people signed up,
  how many are interested in each product, and how many of the test boards are spoken for. Never
  names, emails or answers.
- **Only `ADMIN_EMAIL`** (justice@oceanlive.org) sees the answers, at
  **https://hardware.oceanlive.org/admin**. There's no password: press *Email me a sign-in link*, and a
  one-time link (good for 15 minutes) goes to that address and nowhere else. The session lasts 30
  days in that browser, or until *Sign out*.

## The admin page

- **Test boards:** one box per board (`BOARDS`, 4), showing who has it: invited (no answer yet) or
  said yes.
- **Most important features:** everyone's top 5 added up: 5 points for a #1 pick down to 1 for #5.
- **Interest:** how many people want to test each product.
- **People:** every answer, newest first, with search and a filter. For each person:
  - **Pick as tester** emails them that they've been picked, with a link to a page where they say
    yes or no. It's refused when all boards are taken, and a board is only taken once the email has
    gone out.
  - **Re-send invitation** sends a new link (the old one stops working).
  - **Un-pick** frees their board; their link stops working. No email is sent, so write to them
    yourself if needed.
  - **Delete** removes their answer, for example when someone asks to be removed.
- **Download CSV** gets every answer as a spreadsheet.

When a picked person answers, you get an email ("said yes" or "said no"). Replying to it writes to
them. A no frees the board straight away; once their board has gone to someone else, they can't
take it back.

## CAN research (the Research tab)

For your own Nova Light running the research build (Oceanlive-nova `fw/nrf/light_research.conf`): the
board listens to the car's CAN networks and reports which IDs it sees. Off for every box until you
mark a board as a research board (Research tab, or the button on a Nova Light in the Boxes tab).
Customer boxes are never marked, so none of this reaches them. Code: `src/research.ts`.

- **Bit rates:** per CAN channel, *Detect* or one fixed rate from the firmware's list. The board gets
  them at its next check-in (every 5 minutes while the car is awake).
- **ID map:** the board sends it at every awake check-in; the page shows frames, errors and IDs per
  channel and a sortable table (frames, length, FD/BRS, which bytes change, lowest and highest per
  byte). *Download ID map* gives the board's raw `NLR1` block.
- **Capture now** asks for the last 2 MB of the board's log (512 sectors of 4096 bytes, 128 per
  check-in). The list shows how far each capture is. **Download** gives one `.nlc` file:

  ```
  "NLC1\n"
  one line of JSON ended by "\n": the board's meta (capture, unix, up, seq, sectors, rates, fixed, fw)
      plus uid, asked, started, finished (milliseconds, or null) and received (sectors in this file)
  then per sector, in ascending seq: seq as 4 bytes little-endian, then the sector's 4096 bytes
  ```

  One capture at a time: **Capture now** is refused while a capture is still waiting or being sent
  (the board starts only the newest number it is given, so an older one would wait for ever).

  **Delete** removes a finished capture and its sectors. Everything is kept in the D1 database (a
  capture is at most 2 MB), so delete captures you no longer need. On an unfinished capture the
  button says **Discard**: it removes the capture here and lets you ask for a new one, but the board
  can't be told to stop. It still freezes its log and sends the whole capture (up to 2 MB of SIM
  data); none of it is kept, and a new capture starts only after that.

The board's uploads (`POST /api/box/research`) carry no secret, like its check-ins. They are only
taken from a board marked research, for a capture you asked for, in the exact sizes the firmware
sends, and up to 2400 an hour per board. Someone who knows the board's device ID could replace its ID
map or spoil a capture in progress; they can't read anything or change a setting.

## Dev transmit (the Transmit tab)

For the owner's own test Nova Light running the dev TX build (Oceanlive-nova `fw/nrf/light_tx.conf`,
`docs/light-tx-dev.md`): that board may send frames on CAN channels 1-3. Customer boards run the
listen-only build, are never marked, and get none of this. Off for every box until you mark a board as
dev TX (Transmit tab, or the button on a Nova Light in the Boxes tab). Code: `src/devtx.ts`; tables in
`migrations/0017_dev_tx.sql`.

- **Dev command key:** *Make a dev key* downloads `light-tx-dev-key.json` (a 32-byte Ed25519 seed and its
  public key) and shows the public key. That hex goes into the firmware build (`OL_LIGHT_TX_PUBKEY`) and
  into the *Mark as dev TX* form. Load the file into the page to sign commands; it stays in the page's
  memory and is never uploaded. Signing uses WebCrypto Ed25519, or `public/ed25519.js` where the browser
  lacks it.
- **Commands** are signed in the page ("NVTX" v1: `src/devtx.ts` has the byte layout) and queued; the server
  checks the format, box, counter, expiry and signature against the key you registered, and hands the
  oldest pending one to the board in its check-in answer. It can't make or change one, and the board
  checks everything again. Lock / Unlock run presets stored on the board; *Set preset* stores frames for
  them; *Send frames* sends up to 8 frames (at most 200 frames and 10 s per command). Each command is valid
  for 5 minutes. Results (code, frames sent, TEC/REC, bus-off) come back at the next check-in and show in
  the history.
- **Live session:** 1 to 60 minutes; the board then checks in about every 10 s, so commands arrive fast.
- **Dev release channel:** upload a Light build with channel *dev*. Only dev TX boxes are offered it, and
  they are offered nothing else, so a public release never replaces the dev build and a dev build never
  reaches anyone else. `/api/updates` and the manifest never list dev releases. Dev builds must carry a
  version above the one running, and are owner-signed like every release.

## Pre-orders (preorder.oceanlive.org)

The same Worker answers on `preorder.oceanlive.org`, where the home page is `public/preorder.html`.
People reserve the Nova Light, SuperNova, Nova Flare or Nova Quasar for free: they sign the
first-generation disclosure in a window on the page (typed name and a drawn signature, kept with the
reservation), then confirm by email. The link in that email (`/reservation#token`) is their order
status page: place, current price, payments, their batch's build progress, and cancelling. Anyone
can get fresh links from "Check your order" on the page.

* **Prices, deposits and goals** are in `PRODUCTS` in `src/preorders.ts`. The SuperNova is one flat
  price, $799, everything included, with 3 years of hardware and support (it was $599 → $499; those
  reservations keep the price they reserved at). The Light's price steps down as its open batch grows
  ($179 → $149 at 25 / 50 / 100); everyone in a batch pays its lowest reached price, never more than when
  they reserved. Deposit $100, goal 10 each.
* **The 3-year add-on.** SuperNovas reserved below the flat price ($599) don't get the 3 years of hardware
  and support automatically: they can add it for $79 (`WARRANTY_ADDON_CENTS`) when they pay the balance on
  their reservation page. It's its own line on Stripe's page, stored in `warranty_cents`, and refunds
  include it. With a pasted payment link instead of Stripe, record it in /admin ("Paid in full + 3-yr warranty").
* **Flare and Quasar are retired** (`retired: true`): not offered and refused by the API, but existing
  reservations still work. A Light reserved with one keeps its $50-off bundle price (`LIGHT_BUNDLE_OFF`).
* **Nobody is charged by this site.** In /admin, Pre-orders:
  1. at 10 confirmed reservations (you get an email), paste a $100 deposit payment link from your
     payment provider (for example a Stripe payment link): everyone reserved gets it;
  2. mark deposits paid as they arrive;
  3. right before ordering the parts, ask everyone whose deposit is paid for the rest. That closes the
     batch at its current volume price and gives it a number. Each email states that person's amount
     (prices can differ: bundled Lights, earlier lower locks), so use a payment link where the customer
     enters the amount, or one link per amount;
  4. mark them paid in full, and tick the batch's **build tracker** steps (`BUILD_STEPS`) as you go.
     The trackers are public (a button on each product) and on each order's status page.
* **Cancelling** from the status page emails you; if they had paid, the email says what to refund.
  The disclosure text is in `public/preorder.html`; bump `DISCLOSURE_VERSION` when you change it.
* `PREORDERS_CLOSED` = `"true"` stops new reservations. Unconfirmed reservations are deleted after
  7 days.
* The text of the page, the terms and the emails are marked `EDIT` in `public/preorder.html` and
  `src/preorders.ts`.

## Parts shop (/parts)

Spare cables and parts at `preorder.oceanlive.org/parts` (`public/parts.html`, `src/shop.ts`), paid by
card on a Stripe Checkout page, shipped to US addresses only.

* **Parts and prices** are in `CATALOG` in `src/shop.ts`; the page only sends part numbers and
  quantities. Shipping is a flat $7, free from $75 (`SHIPPING`, `FREE_FROM`). No sales tax is collected.
* **The Driftwood Shell install key** (`shell-key`) is listed with `price: null`: the page shows "Price
  coming soon" and a link to the do-it-yourself guide (oceanlive.org/driftwood-shell), and checkout refuses
  it. To start selling it, set its price (US cents) and `orderable: true`, then set its stock in /admin.
* **Stock** is set per part in /admin, Parts shop. Every part starts at 0, so nothing sells until you
  set it. Stock is taken when a payment arrives; if it ran short, the order is kept and the "New parts
  order" email says so.
* The Stripe webhook endpoint (`/api/stripe/webhook`) needs `checkout.session.expired` as well as
  `checkout.session.completed`, so unfinished checkouts are cancelled (they're also cancelled after two
  days by the daily cleanup).
* Mark an order shipped in /admin, with an optional tracking note: the buyer gets an email.

## Fault-code descriptions for Ocean Live (/api/dtc-catalog)

`GET /api/dtc-catalog` serves plain-language fault-code descriptions that Ocean Live can download (Faults, Code
descriptions, "Get Fisker fault descriptions"). The list is not in this repo: it is uploaded to the release bucket
at `private-catalog/ocean-dtc-catalog.json` by the owner's private tooling. The route answers 404 unless the var
`DTC_CATALOG_PUBLIC` is `"1"` (wrangler.jsonc ships `"0"`), so uploading the file shares nothing on its own.
Read-only: there is no upload route (src/dtccatalog.ts).

## Map gateway for Nova's navigation (/api/maps)

Nova does turn-by-turn navigation with the heavy work on this server (`src/maps.ts`; its header comment has every
limit, cost and upstream rule). Cars sign in with their Ocean Live session (`Authorization: Bearer <token>`, the same
sign-in as the copilot on api.oceanlive.org), checked through the `ACCOUNTS` service binding to the ask Worker.
Only the accounts in the secret `MAPS_ACCOUNTS` (the cars' account ids, comma-separated, or `*`) get maps; anyone can
make an Ocean Live account. It is off in `wrangler.jsonc` (`MAPS: "false"`) until our own Valhalla is up, answers only on
hardware.oceanlive.org (not workers.dev), and needs Workers Paid.

To turn it on: `npx wrangler secret put MAPS_ACCOUNTS`, set `"MAPS": "true"` and `"ROUTING_URL"` (our server) in
`wrangler.jsonc`, and `npx wrangler secret put ROUTING_KEY`. Commercial use of Open-Meteo needs its paid API:
`npx wrangler secret put OPEN_METEO_KEY` and drop the `OPEN_METEO_URL` line (or set `MAPS_ELEVATION` to `valhalla`
for elevation and keep Open-Meteo for weather only). Nova must call `/geocode` and `/reverse` only on a driver
action, never on a timer (Nominatim's policy).

- `POST /api/maps/route` - Valhalla route as one compact answer: polyline (precision 6), km/min, legs, maneuvers with
  voice lines, lanes and exits, speed limits (`speed_limits_partial` when some stretch is missing), elevation every
  ~1 km, optional alternates. Send `heading` from a moving car.
- `GET /api/maps/geocode?q=&near=lat,lon` and `GET /api/maps/reverse?lat=&lon=` - Nominatim, 1 request/s, cached 7 days.
- `POST /api/maps/chargers-along` - Overpass chargers within a corridor of the route, cached per 0.25 degree tile.
- `GET /api/maps/weather?lat=&lon=` - Open-Meteo now + 12 hours, cached 15 minutes.
- `GET /api/maps/tiles` - the map style list. While our own tiles answer and the car is in North America (Cloudflare's
  country: CA, US, PR, MX), the Ocean Live style comes first under its own key `styles["oceanlive-dark"]`
  (Nova picks it from this version on), with OpenFreeMap's styles as the fallback (loaded straight from OpenFreeMap;
  its terms don't allow re-serving). `style_url` and the OpenFreeMap keys stay as before, so older Nova builds keep
  OpenFreeMap. Cached 1 hour (5 minutes while our tiles don't answer).
- `GET /api/maps/tiles/v1/{z}/{x}/{y}.mvt`, `GET /api/maps/tiles/v1.json` - Ocean Live's own vector tiles (z0-15,
  North America; above z15 is 404) and their TileJSON, public, per network `MAPS_TILES_IP_PER_MINUTE` (1200, counted
  only when the edge cache misses). With own tiles off (`OWN_TILES` "false" or the public routing host) these paths
  and the styles answer 503, so a car still on a cached Ocean Live style switches to OpenFreeMap. Read with HTTP Range
  requests out of `{ROUTING_URL}/tiles/na.pmtiles` on our routing server (`valhalla/tiles.sh`, same `X-Routing-Key`),
  then cached at Cloudflare's edge per tile; tiles outside the file are 204. `src/maptiles.ts`.
- `GET /api/maps/styles/oceanlive-dark.json` (and `oceanlive-light.json`) - the Ocean Live MapLibre style
  (`src/mapstyle.ts`): Protomaps basemap layers in Ocean Live colours, larger labels, wider main roads, no one-way
  arrows or house numbers, POIs only from z16. Fonts and shield icons from Protomaps' public assets. Attribution
  "© OpenStreetMap contributors, Protomaps" is in the tile source, so the map shows it.

Own tiles, owner steps: on the routing server run `sudo ./setup.sh --tiles` in the kit folder (details and rollback in
`valhalla/README.md`); nothing to change here, `OWN_TILES` is `"auto"` in `wrangler.jsonc` and the style list switches
to the Ocean Live style a few minutes after the file appears (`"false"` forces OpenFreeMap). Cost: ~$0 (the
routing server we already pay for, Workers Paid requests and the free edge cache).

Upstreams are vars in `wrangler.jsonc` (`ROUTING_URL`, `GEOCODE_URL`, `OVERPASS_URLS`, `OPEN_METEO_URL`, `TILES_URL`).
For our own Valhalla (`valhalla/`) set the var `ROUTING_URL` to it (in `wrangler.jsonc`, not as a secret) and the
secret `ROUTING_KEY` (`wrangler secret put ROUTING_KEY`); it is sent as `X-Routing-Key`, never to the public FOSSGIS
server, and with the optional secret `ROUTING_KEY_HOST` only to that host.

## First deploy

1. Create the database: `npx wrangler d1 create ocean-live-hardware`. Put its id in the Cloudflare
   build variable `HARDWARE_D1_ID` (the committed `wrangler.jsonc` keeps a placeholder, filled in
   by `scripts/fill-ids.mjs` during the build, the same as `status/`).
2. In Cloudflare, connect this repository as a new Worker (Workers Builds) with the root directory
   `hardware`, build command `npm ci && npm run cf:build` and deploy command `npm run cf:deploy`.
   The custom domain `hardware.oceanlive.org` comes from `routes` in `wrangler.jsonc`.
3. Deploy the mail Worker (`mail/`) first, or with the same push: emails go out through its
   `Notify` entry point (`mail/src/notify.ts`) over a service binding, using its Resend key. This
   Worker has no key of its own. Each email is sent from `MAIL_FROM` (justice@oceanlive.org), and a
   copy is kept in that mailbox's Sent folder in webmail.

## Secrets

Set with `npx wrangler secret put <NAME>`; none are in `wrangler.jsonc` or in git.

- `LEASE_KEY`: signs developer lease renewals and revocations (contents of lease.key).
- `RELEASE_KEY_SHA256`: SHA-256 (hex) of the key a build machine uses to upload the ICC builds of the Nova app.
- `OWNER_CHANNEL_KEY_SHA256`: SHA-256 (hex) of the owner key. While it is set, the `app-icc` update target
  (the owner's own test builds) answers only requests whose `X-Nova-Owner-Key` header is that key: anyone else
  gets no update and 404 for its manifest and files (the same 404 as an id that doesn't exist), and those answers
  are never cached publicly. Unset, `app-icc` is served like every other target. Other targets (`app-icc-public`
  included) are not affected. It may hold several hashes separated by commas, so a new key can be added, the
  builds moved to it, and only then the old hash removed.

  Things to know before turning it on:
  - The key is inside every build that carries it, so such a build must never be served while the lock is off:
    anyone who downloads it can read the key out. Turn the lock on first, then put the first build with the key on
    the device by hand (adb or USB); from then on it updates itself through the locked target. If a build with
    the key was ever served while the lock was off, treat the key as known: make a new one and replace the hash.
  - Every build published to `app-icc` from then on must carry the key (the Nova repo's ICC publish script
    refuses to build it without one). A build without it that gets installed can't update any more, and only a
    manual install brings it back.
  - Only requests to this Worker are checked. Upload `app-icc` builds as files, not as external links (a link is
    public at its own address), and keep the `nova-releases` R2 bucket without public access (no r2.dev URL and
    no custom domain), or its objects can be fetched around the lock.
  - Anything that fetches `app-icc` for the device without the key (another app that relays updates offline, for
    example) gets nothing: the owner's device then updates only over its own internet connection.
- `OWNER_DEVICE_IDS`: device hashes (64 hex digits each, separated by commas or spaces) that keep the `app-icc`
  target. Newer `app-icc` builds send `X-Nova-Device`: a SHA-256 the app makes from its device id (the id itself is
  never sent). Every `app-icc` check with that header is recorded (the hash, the version it has, whether the owner
  key was right, first and last seen) and listed in `/admin` under Releases, which is the only place to find a
  device's hash: there is nothing to compute by hand. At most 1000 devices are kept, and a device not seen for 90
  days is deleted by the daily cleanup.

  With it set:
  - Lock off (`OWNER_CHANNEL_KEY_SHA256` unset): a check whose `X-Nova-Device` is not listed gets
    `{ "update": null, "switch": { "manifest": … } }`, where `manifest` is the newest stable `app-icc-public` build
    (1.0.0 or later), exactly as `/api/updates/manifest?target=app-icc-public` gives it, so the app can offer to
    move to it. No `switch` is sent while there is no such build. Listed devices, and checks without the header
    (older builds), are answered as before. Manifest and file downloads are unchanged.
  - Lock on: `app-icc` (check, manifest and files) is served only to requests with the owner key **and** a listed
    `X-Nova-Device`. A check with the owner key but a hash that isn't listed gets the `switch` answer above;
    everything else gets what the lock already gave (no update, 404).

  All `app-icc` answers are then private (`private, no-store`, `Vary: X-Nova-Owner-Key, X-Nova-Device`).
  Unset, device hashes change nothing (they are still recorded and listed). Other targets are not affected.

  Things to know before setting it:
  - Find your own device's row by its device ID, not by time: other devices on the same build show the same version
    and the owner key. The app shows the first 12 characters of its hash (the device ID) next to the update channel;
    tap Check now there, then pick the row in `/admin` with that device ID and a matching last check. After setting
    the secret, refresh `/admin`: your row must say Listed and nothing may be "not seen here".
  - Set it only after your own device has checked in with a build that sends the header. With the lock on, a build
    that doesn't send the header can't get `app-icc` updates once this is set, so your own device must already run
    such a build.
  - With the lock on, devices that still run a build without the header get nothing at all, so they never reach a
    build that offers the switch. Leave the lock off for some weeks after setting this list (until no older builds
    check in), so those devices first update to a build that sends the header.
  - The hash is tied to the app's signing key, the device and its Android user: a factory reset, a new system image
    that wipes user data, a new Android user, or a build signed with another key gives a new hash, and the device
    then gets the switch answer instead of updates (the app then says its updates are paused). After any of these,
    open the app once, tap Check now, find the new device ID in `/admin` and add it (the list may hold several)
    before removing the old one. `/admin` flags a listed device that hasn't checked in for 7 days.
  - Recording: with the lock on, only checks with the owner key are recorded; one network can add at most 20 new
    devices a day; listed devices are never dropped by the 1000-row cap or the 90-day cleanup.
  - Deploy: migration `0018_icc_devices.sql` must be applied before this code runs (`npm run cf:deploy` applies
    migrations first). Until it is, checks still work, but `/admin` can't list devices.
  - Keep it a secret (`wrangler secret put`), never in `wrangler.jsonc` or in git.
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`: pre-order payments.
- `MAPS_ACCOUNTS`, `ROUTING_KEY`, `ROUTING_KEY_HOST`, `OPEN_METEO_KEY`: the map gateway (above).

## Privacy

The page sets no cookies and loads nothing from other sites. What's kept is what people type in. To
slow down spam, each sign-up counts against a hashed network address, and that counter is deleted
after an hour. A hidden field catches simple bots. Signing up again with the same email replaces the
earlier answer.

## How it is built

- `src/` the Worker: `form.ts` (checking an answer), `store.ts` (D1, the CSV, the ranking and the
  public counts), `auth.ts` (admin sign-in), `testers.ts` (picking testers and their answers),
  `mail.ts` (sending through the mail Worker), `research.ts` (the CAN research build), `index.ts` (the API).
- `public/` the pages: `index.html` (sign-up), `admin.html`, `invite.html`. Plain HTML, CSS and
  JavaScript modules, in the oceanlive.org look.
- `migrations/` the database tables.
- `test/` tests that run in the Workers runtime: `npm test`.

Try it locally, with the mail Worker alongside (emails stop at the mail Worker without its Resend key):

```sh
npm ci
npx wrangler d1 migrations apply ocean-live-hardware --local
npx wrangler dev -c wrangler.jsonc -c ../mail/wrangler.jsonc
```
