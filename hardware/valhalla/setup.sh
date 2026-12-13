#!/usr/bin/env bash
# One-time setup of the Ocean Live routing server (Ubuntu 22.04/24.04 or Debian 12, run as root).
#
#   sudo ./setup.sh [--tiles] <dns-name> <email> [region]
#   e.g. sudo ./setup.sh routing.oceanlive.org you@example.com north-america
#
# --tiles also downloads the map tiles for Nova (tiles.sh: North America, ~35 GB) and keeps them fresh weekly.
# On a server that is already set up, "sudo ./setup.sh --tiles" adds them (keeps .env, the key and the graph).
#
# Installs Docker, opens only SSH/80/443 in the firewall, adds swap if there is none, writes .env with
# a new ROUTING_KEY, builds the first graph (hours for North America), starts Valhalla + Caddy (HTTPS),
# and installs the weekly update. Safe to run again: it keeps an existing .env and its key.
# Regions: see regions.sh (default north-america). For your own Geofabrik links use region "custom"
# after putting TILE_URLS / VERIFY_FROM / VERIFY_TO in .env.
set -Eeuo pipefail

KIT_DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
cd "$KIT_DIR"

say() { printf '\n==> %s\n' "$*"; }
die() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "run as root: sudo ./setup.sh [--tiles] <dns-name> <email> [region]"

WITH_TILES=no
if [[ "${1:-}" == --tiles ]]; then WITH_TILES=yes; shift; fi
DOMAIN="${1:-}"; EMAIL="${2:-}"; REGION_ARG="${3:-}"
. ./regions.sh

# ── .env ───────────────────────────────────────────────────────
if [[ -f .env ]]; then
  say "keeping the existing .env (and its ROUTING_KEY)"
  set -a; . ./.env; set +a
  [[ -n "$DOMAIN" ]] && sed -i "s|^ROUTING_DOMAIN=.*|ROUTING_DOMAIN=$DOMAIN|" .env
  [[ -n "$EMAIL" ]]  && sed -i "s|^ACME_EMAIL=.*|ACME_EMAIL=$EMAIL|" .env
  if [[ -n "$REGION_ARG" && "$REGION_ARG" != "${REGION:-}" ]]; then
    region_preset "$REGION_ARG"
    sed -i -e "s|^REGION=.*|REGION=$REGION_ARG|" -e "s|^TILE_URLS=.*|TILE_URLS=\"$TILE_URLS\"|" \
           -e "s|^VERIFY_FROM=.*|VERIFY_FROM=$VERIFY_FROM|" -e "s|^VERIFY_TO=.*|VERIFY_TO=$VERIFY_TO|" .env
  fi
else
  [[ -n "$DOMAIN" && -n "$EMAIL" ]] || die "usage: sudo ./setup.sh <dns-name> <email> [region]"
  REGION="${REGION_ARG:-north-america}"
  [[ "$REGION" != custom ]] || die "region 'custom': copy .env.example to .env, fill it in, then run setup.sh again"
  region_preset "$REGION"
  command -v openssl >/dev/null || { apt-get update -qq && apt-get install -y -qq openssl; }
  KEY=$(openssl rand -hex 32)
  sed -e "s|^ROUTING_DOMAIN=.*|ROUTING_DOMAIN=$DOMAIN|" \
      -e "s|^ACME_EMAIL=.*|ACME_EMAIL=$EMAIL|" \
      -e "s|^ROUTING_KEY=.*|ROUTING_KEY=$KEY|" \
      -e "s|^REGION=.*|REGION=$REGION|" \
      -e "s|^TILE_URLS=.*|TILE_URLS=\"$TILE_URLS\"|" \
      -e "s|^VERIFY_FROM=.*|VERIFY_FROM=$VERIFY_FROM|" \
      -e "s|^VERIFY_TO=.*|VERIFY_TO=$VERIFY_TO|" \
      .env.example > .env
  say "wrote .env with a new ROUTING_KEY"
fi
# Map tiles: --tiles turns them on for good (the weekly run checks TILES in .env).
if [[ $WITH_TILES == yes ]]; then
  if grep -q '^TILES=' .env; then sed -i 's|^TILES=.*|TILES=yes|' .env; else printf '\nTILES=yes\n' >> .env; fi
fi
chmod 600 .env
set -a; . ./.env; set +a
[[ "$ROUTING_KEY" =~ ^[0-9a-f]{32,}$ ]] || die "ROUTING_KEY in .env must be at least 32 hex characters"
[[ -n "$ROUTING_DOMAIN" && -n "$ACME_EMAIL" && -n "$TILE_URLS" ]] || die ".env is missing ROUTING_DOMAIN, ACME_EMAIL or TILE_URLS"

# ── packages ───────────────────────────────────────────────────
say "installing packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates ufw python3 dnsutils cron util-linux unattended-upgrades >/dev/null
# Security updates for the OS install themselves (Docker images are pinned in .env and updated by hand).
printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' > /etc/apt/apt.conf.d/20auto-upgrades
if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  say "installing Docker (get.docker.com)"
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker >/dev/null

# ── firewall ───────────────────────────────────────────────────
say "firewall: SSH, 80, 443 only"
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw allow 443/udp >/dev/null
ufw --force enable >/dev/null

# ── build threads: on a 16 GB machine (e.g. Hetzner CPX42) fewer threads keep the build inside RAM ──
if grep -q '^BUILD_THREADS=$' .env; then
  MEM_GB=$(awk '/MemTotal/ {printf "%d", $2/1048576}' /proc/meminfo)
  if (( MEM_GB < 24 )); then
    say "${MEM_GB} GB RAM: building with 4 threads to stay inside memory"
    sed -i 's|^BUILD_THREADS=$|BUILD_THREADS=4|' .env
  fi
fi

# ── swap (helps the build on machines at the edge of the RAM table) ──
if [[ -z "$(swapon --show --noheadings)" ]]; then
  say "adding a 16 GB swap file"
  fallocate -l 16G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

# ── DNS check (warning only) ───────────────────────────────────
my_ip=$(curl -fsS -4 -m 10 https://ifconfig.co 2>/dev/null || true)
dns_ip=$(dig +short A "$ROUTING_DOMAIN" | tail -1)
if [[ -n "$my_ip" && "$dns_ip" != "$my_ip" ]]; then
  printf '\nWARNING: %s resolves to "%s" but this server is %s.\n' "$ROUTING_DOMAIN" "$dns_ip" "$my_ip"
  printf 'Caddy cannot get a certificate until the A record points here (and is "DNS only" in Cloudflare).\n'
  printf 'Continuing: the build takes hours and Caddy retries on its own.\n'
fi
# A stale AAAA record breaks the certificate too (Let's Encrypt prefers IPv6).
my_ip6=$(curl -fsS -6 -m 10 https://ifconfig.co 2>/dev/null || true)
dns_ip6=$(dig +short AAAA "$ROUTING_DOMAIN" | tail -1)
if [[ -n "$dns_ip6" && "$dns_ip6" != "$my_ip6" ]]; then
  printf '\nWARNING: %s has an AAAA record "%s" that is not this server (%s).\n' "$ROUTING_DOMAIN" "$dns_ip6" "${my_ip6:-no IPv6}"
  printf 'Delete it or point it here, or Caddy may not get a certificate.\n'
fi

# ── first build + start ────────────────────────────────────────
chmod +x update.sh tiles.sh
mkdir -p data/tiles/current
if [[ -s data/live/valhalla_tiles.tar ]]; then
  say "a graph is already live; starting the services"
  docker compose up -d
else
  say "building the first graph for $REGION. This takes a while; progress is printed below."
  ./update.sh
fi

# ── map tiles (optional) ───────────────────────────────────────
if [[ "${TILES:-no}" == yes ]]; then
  if [[ -s data/tiles/current/na.pmtiles ]]; then
    say "map tiles are already here; the weekly run keeps them fresh"
  else
    say "downloading the map tiles for Nova (~35 GB, usually 15-60 min; routing keeps serving)"
    ./tiles.sh || printf '\nWARNING: the tile download failed; run sudo ./tiles.sh again later (routing is fine).\n'
  fi
fi

# ── weekly update ──────────────────────────────────────────────
say "installing the weekly update (Sundays 09:17 UTC = early morning in North America)"
cat > /etc/cron.d/valhalla-update <<EOF
# Ocean Live routing: rebuild the graph from the latest OpenStreetMap data every week, then refresh the map
# tiles (tiles.sh does nothing unless TILES=yes in .env).
17 9 * * 0 root $KIT_DIR/update.sh >> /var/log/valhalla-update.log 2>&1; $KIT_DIR/tiles.sh --if-enabled >> /var/log/valhalla-tiles.log 2>&1
EOF
chmod 644 /etc/cron.d/valhalla-update
cat > /etc/logrotate.d/valhalla-update <<'EOF'
/var/log/valhalla-update.log /var/log/valhalla-tiles.log {
  monthly
  rotate 6
  compress
  missingok
  notifempty
}
EOF

# ── done ───────────────────────────────────────────────────────
cat <<EOF

============================================================
 Routing server is up.

 Health (no key):   curl https://$ROUTING_DOMAIN/health
 Test route (key):  curl -H "X-Routing-Key: \$(grep ^ROUTING_KEY= $KIT_DIR/.env | cut -d= -f2)" \\
                      -d '{"locations":[{"lat":${VERIFY_FROM%,*},"lon":${VERIFY_FROM#*,}},{"lat":${VERIFY_TO%,*},"lon":${VERIFY_TO#*,}}],"costing":"auto"}' \\
                      https://$ROUTING_DOMAIN/route

 Map tiles (with --tiles; prints "PMTiles"):
                    curl -r 0-6 -H "X-Routing-Key: \$(grep ^ROUTING_KEY= $KIT_DIR/.env | cut -d= -f2)" \\
                      https://$ROUTING_DOMAIN/tiles/na.pmtiles

 Connect the hardware Worker (on your own computer, in Fisker-Ocean-Apps/hardware):
   1. In wrangler.jsonc set "ROUTING_URL": "https://$ROUTING_DOMAIN" (a plain var, NOT a secret:
      every deploy sets it from that file) and commit it.
   2. npx wrangler secret put ROUTING_KEY       ->  the key printed below
   3. npx wrangler secret put ROUTING_KEY_HOST  ->  $ROUTING_DOMAIN   (optional: the key goes nowhere else)

 ROUTING_KEY (also in $KIT_DIR/.env; keep it private):
   $ROUTING_KEY
============================================================
EOF
