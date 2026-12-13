# Self-hosted routing server (Valhalla)

Nova's turn-by-turn navigation does the heavy work on the server: the car asks the hardware gateway
(`hardware.oceanlive.org`), and the gateway asks this routing server, then sends the car compact,
ready-to-use data. This folder sets up the routing server. It is scripts and docs only; nothing here
runs inside the Worker.

What you get on one rented Linux server:

- **Valhalla** (open-source routing engine, the official `ghcr.io/valhalla/valhalla-scripted` image)
  with the OpenStreetMap map of North America (or another region) from Geofabrik.
- **Caddy** in front of it: HTTPS with a free Let's Encrypt certificate that renews by itself.
- **Only the hardware Worker can use it.** Every request must carry the header `X-Routing-Key` with a
  long random secret. Without it (or for any path that isn't a Valhalla API call) the answer is 403.
- **Weekly map update.** Every Sunday the server downloads the latest map, builds a new graph next to the
  live one, test-routes it, and only then swaps it in. A failed build never goes live; a new graph that
  fails after the swap is rolled back automatically.
- **Health check** at `https://<your-name>/health` (no key needed): 200 when routing works, 502 when not.

## Files

| File | What it is |
|---|---|
| `setup.sh` | The one script you run. Installs Docker, firewall, swap, writes `.env` with a new key, builds the first graph, starts everything, installs the weekly update. Safe to run again. |
| `update.sh` | Download, build, test, swap, roll back if needed. Run weekly by cron; you can run it by hand. |
| `docker-compose.yml` | The services: `valhalla` (serves), `caddy` (HTTPS + key check), `builder` and `verify` (used by `update.sh` only). |
| `Caddyfile` | HTTPS, the `X-Routing-Key` check, the allowed paths, `/health`. No access log (requests contain trip start and end points). |
| `regions.sh` | Map presets (north-america, us, canada, mexico, us-canada, california, europe, germany, ...). |
| `.env.example` | All settings, explained. `setup.sh` copies it to `.env`. `.env` holds the key: never commit it. |

## How big a server?

Valhalla serves from a single tile file that it memory-maps, so serving is light; **building** the graph
is what needs RAM, CPU time and disk. Figures are estimates for late 2026 OpenStreetMap data. Check the
current extract size on [download.geofabrik.de](https://download.geofabrik.de/) (North America is
about 17 GB; the US alone is roughly two thirds of that, so "US only" sizes like North America).

| | North America (or US only) | One mid-size country (Canada, Germany, ~3-5 GB extract) |
|---|---|---|
| Graph on disk (served) | ~25-30 GB | ~5-8 GB |
| Disk needed (live graph + new build side by side + system) | **200 GB min.**, 240 GB+ comfortable | **80 GB** |
| + elevation (optional, `BUILD_ELEVATION=True`) | + ~60-80 GB, kept between builds | + ~10-20 GB |
| RAM for the weekly build | **32 GB** (16 GB + swap works, slower) | **8-16 GB** |
| RAM for serving 20 cars | 4-8 GB | 2-4 GB |
| CPU | 8 vCPU (dedicated is faster) | 4 vCPU |
| Weekly build time (8 / 4 vCPU) | ~4-8 h | ~1 h |

Serving 20 cars is tiny load: a route takes tens of milliseconds and Valhalla answers many in parallel.
The size is set by the build.

### Monthly cost (approximate list prices; check the provider's page before ordering)

| Provider | North America plan | ~ per month | One country plan | ~ per month |
|---|---|---|---|---|
| **Hetzner Cloud** (US: Ashburn VA, Hillsboro OR) | CCX33: 8 dedicated vCPU, 32 GB, 240 GB NVMe | **€50-60** | CPX31: 4 vCPU, 8 GB, 160 GB | €15-20 |
| Hetzner dedicated (EU only, Germany/Finland) | AX42: 8-core Ryzen, 64 GB, 2x512 GB NVMe | €50-60 + setup fee | (cloud plan is enough) | |
| **DigitalOcean** | Basic droplet 8 vCPU, 32 GB, 640 GB SSD | **~$190** | Basic 4 vCPU, 8 GB, 160 GB | ~$48 |
| **Vultr** | Cloud Compute 8 vCPU, 32 GB, 640 GB SSD | **~$160** | Cloud Compute 4 vCPU, 8 GB, 160 GB | ~$40 |

Recommendation: **Hetzner Cloud CPX42 in Ashburn (us-east)** for North America: 8 shared vCPU,
16 GB, 320 GB, about $69.49/month (December 2026 price). setup.sh sees 16 GB, adds 16 GB swap and
builds with 4 threads, so the weekly build is slower but fits. Routing for a small fleet is light, so
shared cores are fine. After the first build you can rescale to CPX32 ("CPU and RAM only") for
serving, but the weekly rebuild then needs the swap and takes longer. CCX33 (dedicated, 32 GB,
$138.49) is the comfortable choice for a large fleet. (If the 240 GB disk gets tight,
add a 100 GB Hetzner Volume for `data/` or turn elevation off.) A Hetzner server in Europe also works
for North American cars, with about 100 ms more per request.

## Setup, step by step

You need: an account at the provider, about 15 minutes of clicking and typing, then a few hours of
waiting for the first map build. Nothing here needs the Worker to be redeployed until the last step.

1. **Create the server.** In the provider's console create a server with **Ubuntu 24.04**, the size from
   the table, in a US location, with your SSH key. Note its public IPv4 address.

2. **Point a DNS name at it.** In Cloudflare (the `oceanlive.org` zone) add an **A record**, e.g.
   `routing` -> the server's IPv4. Set the proxy status to **DNS only** (grey cloud), so Caddy can get its
   own certificate. The name is then `routing.oceanlive.org`.

3. **Log in and get the kit.**
   ```
   ssh root@<server-ip>
   git clone --depth 1 https://github.com/JusticeRox98577/Fisker-Ocean-Apps.git /opt/ocean
   cd /opt/ocean/hardware/valhalla
   ```
   (The repository is public. Or copy just this folder with `scp -r hardware/valhalla root@<ip>:/opt/valhalla`.)

4. **Run the one script.**
   ```
   sudo ./setup.sh routing.oceanlive.org you@example.com north-america
   ```
   The third word is the region: `north-america` (default), `us`, `canada`, `us-canada`, `germany`, ...
   (see `regions.sh`). It prints progress; the North America build takes hours. If your SSH session may
   drop, run it inside `tmux` (`tmux new -s setup`, reattach with `tmux attach -t setup`).
   At the end it prints a test command and the **ROUTING_KEY**.

5. **Check it.**
   ```
   curl https://routing.oceanlive.org/health                 # 200 and a small JSON
   curl https://routing.oceanlive.org/route                  # 403 (no key): good
   ```

6. **Connect the gateway.** On your own computer, in `Fisker-Ocean-Apps/hardware`:
   ```
   npx wrangler secret put ROUTING_KEY        # paste: the key setup.sh printed
   npx wrangler secret put ROUTING_KEY_HOST   # optional, paste: routing.oceanlive.org (the key goes nowhere else)
   ```
   Then set `"ROUTING_URL": "https://routing.oceanlive.org"` in `hardware/wrangler.jsonc` and commit it.
   **`ROUTING_URL` must be that plain var, not a secret**: every deploy sets the vars from `wrangler.jsonc`,
   so a `ROUTING_URL` secret would fight the var there (and the key would follow it to the public server). The
   gateway never sends `X-Routing-Key` to the public FOSSGIS host. With elevation built (`BUILD_ELEVATION=True`),
   also set `"MAPS_ELEVATION": "valhalla"` there, so route elevation comes from this server instead of Open-Meteo.

## How the gateway talks to it (contract)

- `ROUTING_URL`: base URL, no trailing slash, e.g. `https://routing.oceanlive.org`. The gateway calls
  Valhalla's normal API under it, only what it uses: `POST {ROUTING_URL}/route`, `/trace_attributes`,
  `/height` and `/status` (JSON body, as in the [Valhalla API docs](https://valhalla.github.io/valhalla/api/)).
  Other paths get 403, so the CPU-heavy ones (`/isochrone`, `/sources_to_targets`, ...) can't be abused with a
  leaked key. Open more in the `Caddyfile` only when the gateway needs them.
- `ROUTING_KEY`: when set, the gateway sends it on every request as **`X-Routing-Key: <ROUTING_KEY>`**.
  Caddy checks it and removes it before the request reaches Valhalla. Wrong or missing key: 403 `forbidden`.
- Request bodies over 1 MB get 413. `update.sh` raises Valhalla's `/trace_attributes` limits to 500 km /
  30 000 points (`TRACE_MAX_DISTANCE_M`, `TRACE_MAX_SHAPE` in `.env`); the gateway sends routes in pieces
  of at most 190 km anyway, so speed limits work on long trips with the defaults too.
- `GET {ROUTING_URL}/health` needs no key: 200 with Valhalla's status JSON when routing works,
  502 while the router restarts (under a minute once a week, Sunday ~09:17 UTC plus build time) or is down.
  The gateway should treat 502/503/timeouts as "routing unavailable" and fall back or tell the car.
- `POST {ROUTING_URL}/status` with the key and `{"verbose":true}` shows details such as the tileset date.

## Running it

| Task | Command (on the server, in the kit folder) |
|---|---|
| Status of the services | `docker compose ps` |
| Logs | `docker compose logs -f --tail 100 valhalla` (or `caddy`) |
| Weekly update log | `less /var/log/valhalla-update.log` |
| Update the map now | `sudo ./update.sh` (in `tmux`; the live router keeps serving during the build) |
| Restart | `docker compose restart` |
| Change the region | `sudo ./setup.sh "" "" canada` (keeps domain, email and key), then `sudo ./update.sh` |
| Turn on elevation | set `BUILD_ELEVATION=True` in `.env`, then `sudo ./update.sh` |
| Update Valhalla or Caddy | the images are pinned (`VALHALLA_IMAGE`, `CADDY_IMAGE` in `.env`); change the version there on purpose, then `sudo ./update.sh` (Valhalla) or `docker compose up -d caddy` |
| Roll back by hand | `docker compose stop valhalla && mv data/live data/bad && mv data/previous data/live && docker compose up -d valhalla` (only until the next weekly run deletes `data/previous`) |
| Change the key | put a new `openssl rand -hex 32` in `.env` as `ROUTING_KEY`, `docker compose up -d caddy`, then `npx wrangler secret put ROUTING_KEY` with the same value (routing fails in between) |
| Move the schedule | edit `/etc/cron.d/valhalla-update` |

## Security notes

- Only ports 22, 80 and 443 are open (ufw). Valhalla's port 8002 is reachable only inside Docker and on
  the server itself (`127.0.0.1`).
- The key check compares a 64-character random hex value; it is never logged. `.env` is mode 600.
- Caddy keeps no access log, and Valhalla's container logs are capped at 60 MB, so trip coordinates do
  not pile up on disk.
- The server holds no Ocean Live data: no accounts, no car identities. Car authentication happens in the
  gateway; this server only ever sees the gateway.
- `setup.sh` turns on `unattended-upgrades` for OS security updates. Docker images are pinned and updated by hand.
- Harden SSH yourself (setup.sh doesn't, so it can't lock you out): log in with a key, then set
  `PasswordAuthentication no` in `/etc/ssh/sshd_config` and `systemctl reload ssh`; consider `fail2ban`.
- Docker comes from Docker's own install script (`get.docker.com`) if it isn't there yet. To avoid piping a
  script into a root shell, install Docker from Docker's apt repository first; setup.sh then skips it.
- DNS: the A record and any AAAA record must point at this server and be "DNS only" (setup.sh warns if not).
