#!/usr/bin/env bash
# Map tiles for Nova: one PMTiles file with North America's vector tiles, served by Caddy at /tiles/na.pmtiles
# (same X-Routing-Key check as routing). The hardware gateway reads single tiles out of it with HTTP Range requests,
# caches them at Cloudflare's edge and hands them to the cars, so no public tile service is needed.
#
#   sudo ./tiles.sh               download the newest build now (first time: ~35 GB, 15-60 min)
#   sudo ./tiles.sh --dry-run     only print which build would be used and how big the file would be
#   sudo ./tiles.sh --force       download even if the newest build is already live
#   sudo ./tiles.sh --rollback    put the previous file back (when one is kept) and hold it: the weekly run then
#                                 skips until "sudo ./tiles.sh" is run by hand again (or data/tiles/HOLD is deleted)
#   ./tiles.sh --if-enabled       the weekly cron run: does nothing unless TILES=yes in .env (or while on hold)
#
# Where the tiles come from: Protomaps' daily planet build (https://build.protomaps.com/<YYYYMMDD>.pmtiles, listed in
# https://build-metadata.protomaps.dev/builds.json), made from OpenStreetMap. "pmtiles extract" copies only the area in
# tiles-region.geojson (Canada, USA with Alaska, Hawaii and Puerto Rico, Mexico) up to zoom TILES_MAXZOOM (15; the map
# zooms in further by scaling z15 tiles), reading the planet file with Range requests, so the 140 GB planet is never
# downloaded. Licence: ODbL. The map must show "© OpenStreetMap contributors" and "Protomaps" (the gateway's style does).
#
# Safe swap: the new file is written to data/tiles/next, checked (pmtiles verify, header, a known tile, size), and only
# then renamed over data/tiles/current/na.pmtiles (a rename is atomic: Caddy serves either the old or the new file,
# never half of one). The old file stays in data/tiles/previous for --rollback, unless the disk is too full for it.
# Routing is never touched: Valhalla keeps serving the whole time, and go-pmtiles runs at low CPU priority (and low
# I/O priority with PMTILES_BIN; in Docker it gets a small CPU share and at most 2 cores).
set -Eeuo pipefail

KIT_DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
cd "$KIT_DIR"

log() { printf '%s  %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
die() { log "ERROR: $*"; exit 1; }

MODE=run
case "${1:-}" in
  "") ;;
  --dry-run) MODE=dry ;;
  --force) MODE=force ;;
  --rollback) MODE=rollback ;;
  --if-enabled) MODE=cron ;;
  *) die "unknown option $1 (use --dry-run, --force, --rollback or --if-enabled)" ;;
esac

[[ -f .env ]] || die ".env missing: run setup.sh first"
set -a; . ./.env; set +a

if [[ $MODE == cron && "${TILES:-no}" != yes ]]; then
  exit 0   # tiles not turned on for this server (setup.sh --tiles turns them on)
fi
[[ $EUID -eq 0 ]] || die "run as root (sudo ./tiles.sh)"

# ── Settings (all optional in .env) ─────────────────────────────
# go-pmtiles in Docker, pinned to a version AND its image digest: Docker refuses an image whose sha256 differs.
PMTILES_IMAGE="${PMTILES_IMAGE:-protomaps/go-pmtiles:v1.31.2@sha256:06574f01f55a78f78f887bc7ebf729a5c093c0d6e17d9876300cfcb0758b59d3}"
# Or a go-pmtiles binary already on this machine (skips Docker).
PMTILES_BIN="${PMTILES_BIN:-}"
TILES_BUILDS_URL="${TILES_BUILDS_URL:-https://build.protomaps.com}"
TILES_BUILDS_LIST="${TILES_BUILDS_LIST:-https://build-metadata.protomaps.dev/builds.json}"
TILES_MAXZOOM="${TILES_MAXZOOM:-15}"
TILES_REGION="${TILES_REGION:-$KIT_DIR/tiles-region.geojson}"
# A test tile that must be in the archive (z/x/y; default zoom 10 over New York City). Change it with the region.
TILES_TEST_TILE="${TILES_TEST_TILE:-10/301/384}"
# The new file must be at least this big (GB), and at least 70% of the live one: a much smaller file means a bad build.
TILES_MIN_GB="${TILES_MIN_GB:-10}"
# Keep the previous file for --rollback only while this much disk (GB) stays free: the weekly routing build needs room.
TILES_KEEP_FREE_GB="${TILES_KEEP_FREE_GB:-100}"
# Used for the disk check when the dry run can't tell the size (North America at z15 was 35 GB in December 2026).
TILES_EXPECTED_GB="${TILES_EXPECTED_GB:-40}"
# Extra free disk (GB) kept beyond the new file during the download.
TILES_DISK_MARGIN_GB="${TILES_DISK_MARGIN_GB:-5}"

T="$KIT_DIR/data/tiles"
NEXT="$T/next"; CUR="$T/current"; PREV="$T/previous"
FILE=na.pmtiles
GB=$((1024 ** 3))

mkdir -p "$NEXT" "$CUR" "$PREV"

# ── go-pmtiles ─────────────────────────────────────────────────
# Docker sees the kit folder at the same path, so file names work the same with or without Docker.
pmtiles() {
  if [[ -n "$PMTILES_BIN" ]]; then
    nice -n 10 ionice -c 3 "$PMTILES_BIN" "$@"
  else
    # 8 GB: the North America extract keeps ~50M directory entries in memory (well over 2 GB). It never runs during a
    # routing build (the locks below), so the 16 GB box has room.
    docker run --rm --cpus 2 --cpu-shares 256 --memory 8g \
      -v "$T:$T" -v "$TILES_REGION:$TILES_REGION:ro" -w "$T" \
      "$PMTILES_IMAGE" "$@"
  fi
}

# Bytes of a GB figure from go-pmtiles' output ("35 GB", "5.8 MB", "873 kB"); 0 when unknown.
to_bytes() {
  python3 -c '
import re, sys
m = re.search(r"([0-9.]+)\s*([kMGT]?B)\b", sys.argv[1])
mult = {"B": 1, "kB": 1e3, "MB": 1e6, "GB": 1e9, "TB": 1e12}
print(int(float(m.group(1)) * mult[m.group(2)]) if m else 0)
' "$1"
}

human() { if (( $1 >= GB )); then echo "$(( $1 / GB )) GB"; else echo "$(( $1 / 1024 ** 2 )) MB"; fi; }
free_bytes() { df --output=avail -B1 "$T" | tail -1; }
size_of() { if [[ -f "$1" ]]; then stat -c %s "$1"; else echo 0; fi; }

# One run at a time, and never during a routing build (both need a lot of disk); a rollback too, so
# it never meets a swap halfway.
exec 8>/var/lock/valhalla-tiles.lock
flock -n 8 || die "another tiles.sh is still running"
if [[ -e /var/lock/valhalla-update.lock ]]; then
  exec 7</var/lock/valhalla-update.lock
  flock -n 7 || die "a routing update (update.sh) is running; try again when it has finished"
  exec 7<&-
fi

# ── Rollback ───────────────────────────────────────────────────
HOLD="$T/HOLD"
if [[ $MODE == rollback ]]; then
  [[ -s "$PREV/$FILE" ]] || die "no previous file kept in $PREV"
  ln -f "$PREV/$FILE" "$CUR/.$FILE.swap"
  mv -f "$CUR/.$FILE.swap" "$CUR/$FILE"   # atomic: Caddy serves the old file from the next request on
  [[ -f "$PREV/BUILD" ]] && cp -f "$PREV/BUILD" "$CUR/BUILD"
  [[ -f "$PREV/$FILE.sha256" ]] && cp -f "$PREV/$FILE.sha256" "$CUR/$FILE.sha256"
  date -u +%Y-%m-%dT%H:%M:%SZ > "$HOLD"
  log "rolled back to build $(cat "$CUR/BUILD" 2>/dev/null || echo unknown). The gateway notices the new ETag on its own."
  log "on hold: the weekly run skips until you run sudo ./tiles.sh by hand (or delete $HOLD)"
  exit 0
fi
if [[ -e "$HOLD" ]]; then
  if [[ $MODE == cron ]]; then log "on hold since $(cat "$HOLD") (after --rollback); run sudo ./tiles.sh to resume"; exit 0; fi
  [[ $MODE == dry ]] || { log "hold from $(cat "$HOLD") lifted (run by hand)"; rm -f "$HOLD"; }
fi

for c in curl python3 df flock; do command -v "$c" >/dev/null || die "$c is missing"; done
[[ -n "$PMTILES_BIN" ]] || command -v docker >/dev/null || die "docker is missing (or set PMTILES_BIN)"
[[ -s "$TILES_REGION" ]] || die "region file $TILES_REGION is missing"

# ── 1. Pick the build ──────────────────────────────────────────
# The newest build in Protomaps' list; if the list can't be read, the newest of the last 7 days that answers.
pick_build() {
  local list name d i
  if list=$(curl -fsSL --retry 3 -m 60 "$TILES_BUILDS_LIST" 2>/dev/null); then
    name=$(printf '%s' "$list" | python3 -c '
import json, re, sys
keys = sorted(b["key"] for b in json.load(sys.stdin) if re.fullmatch(r"\d{8}\.pmtiles", str(b.get("key", ""))))
print("\n".join(reversed(keys[-7:])))
' 2>/dev/null) || name=""
    for d in $name; do
      if curl -fsSI -m 30 "$TILES_BUILDS_URL/$d" >/dev/null 2>&1; then echo "${d%.pmtiles}"; return 0; fi
    done
  fi
  for ((i = 0; i < 7; i++)); do
    d=$(date -u -d "-$i day" +%Y%m%d)
    if curl -fsSI -m 30 "$TILES_BUILDS_URL/$d.pmtiles" >/dev/null 2>&1; then echo "$d"; return 0; fi
  done
  return 1
}

BUILD=$(pick_build) || die "no Protomaps build found in the last 7 days ($TILES_BUILDS_URL)"
SRC="$TILES_BUILDS_URL/$BUILD.pmtiles"
LIVE_BUILD=$(cat "$CUR/BUILD" 2>/dev/null || true)
log "newest build: $BUILD (live: ${LIVE_BUILD:-none})"
if [[ $MODE != force && $MODE != dry && "$BUILD" == "$LIVE_BUILD" && -s "$CUR/$FILE" ]]; then
  log "already live; nothing to do (--force downloads it again)"
  exit 0
fi

if [[ -z "$PMTILES_BIN" ]]; then
  log "pulling $PMTILES_IMAGE"
  docker pull --quiet "$PMTILES_IMAGE" >/dev/null || die "could not pull $PMTILES_IMAGE (digest check failed or no network)"
fi

# ── 2. Size and disk ───────────────────────────────────────────
log "estimating the size (reads the planet's directories, ~2 min)"
# A dry run that fails (out of memory, no network, image problem) means the real extract would fail too: stop here.
DRY_OUT=$(pmtiles extract "$SRC" "$NEXT/$FILE" --region="$TILES_REGION" --maxzoom="$TILES_MAXZOOM" --dry-run 2>&1) \
  || die "the dry run failed (live tiles untouched): $(printf '%s' "$DRY_OUT" | tail -3 | tr '\n' ' ')"
EST_LINE=$(printf '%s\n' "$DRY_OUT" | grep -o 'archive size of .*' | tail -1 || true)
EST=$(to_bytes "${EST_LINE:-}")
if (( EST == 0 )); then
  log "WARNING: the dry run gave no size; assuming $TILES_EXPECTED_GB GB"
  EST=$((TILES_EXPECTED_GB * GB))
fi
log "expected archive: $(human "$EST")"
if [[ $MODE == dry ]]; then
  log "dry run: would download $SRC (z0-$TILES_MAXZOOM) into $NEXT/$FILE"
  exit 0
fi

# The old rollback copy goes first (like update.sh), so the new file fits next to the live one.
FREE=$(free_bytes)
if [[ -f "$PREV/$FILE" && ! "$PREV/$FILE" -ef "$CUR/$FILE" ]]; then FREE=$((FREE + $(size_of "$PREV/$FILE"))); fi
FREE=$((FREE + $(du -sb "$NEXT" | cut -f1)))
NEED=$((EST * 115 / 100 + TILES_DISK_MARGIN_GB * GB))
if (( FREE < NEED )); then
  die "not enough disk: need ~$(human "$NEED") free in $T, have $(human "$FREE") (the live tiles stay)"
fi
rm -rf "$NEXT" "$PREV"
mkdir -p "$NEXT" "$PREV"

# ── 3. Download ────────────────────────────────────────────────
log "downloading $SRC (z0-$TILES_MAXZOOM, $(basename "$TILES_REGION")); routing keeps serving"
start=$(date +%s)
ok=0
for attempt in 1 2 3; do
  rm -f "$NEXT/$FILE"
  if pmtiles extract "$SRC" "$NEXT/$FILE" --region="$TILES_REGION" --maxzoom="$TILES_MAXZOOM" \
       --download-threads=4 --quiet; then
    ok=1; break
  fi
  log "WARNING: download attempt $attempt failed"
  sleep $((attempt * 60))
done
(( ok )) || { rm -rf "$NEXT"; die "download failed 3 times (live tiles untouched)"; }
log "download took $(( ($(date +%s) - start) / 60 )) min, $(du -h "$NEXT/$FILE" | cut -f1)"

# ── 4. Check ───────────────────────────────────────────────────
fail() { rm -rf "$NEXT"; die "$* (live tiles untouched)"; }
SIZE=$(size_of "$NEXT/$FILE")
LIVE_SIZE=$(size_of "$CUR/$FILE")
(( SIZE >= TILES_MIN_GB * GB )) || fail "new file is only $(human "$SIZE") (expected at least $TILES_MIN_GB GB)"
(( LIVE_SIZE == 0 || SIZE * 10 >= LIVE_SIZE * 7 )) || fail "new file ($(human "$SIZE")) is much smaller than the live one ($(human "$LIVE_SIZE"))"
[[ "$(head -c 7 "$NEXT/$FILE")" == PMTiles ]] || fail "not a PMTiles file"
pmtiles verify "$NEXT/$FILE" >/dev/null 2>&1 || fail "pmtiles verify found a broken archive"
HDR=$(pmtiles show --header-json "$NEXT/$FILE" 2>/dev/null) || fail "pmtiles show failed"
printf '%s' "$HDR" | TILES_MAXZOOM="$TILES_MAXZOOM" python3 -c '
import json, os, sys
h = json.load(sys.stdin)
assert h["tile_type"] == "mvt", "tile type %s" % h["tile_type"]
assert h["maxzoom"] == int(os.environ["TILES_MAXZOOM"]), "maxzoom %s" % h["maxzoom"]
assert h["minzoom"] == 0, "minzoom %s" % h["minzoom"]
' || fail "unexpected header: $HDR"
IFS=/ read -r tz tx ty <<<"$TILES_TEST_TILE"
MAGIC=$( { pmtiles tile "$NEXT/$FILE" "$tz" "$tx" "$ty" 2>/dev/null || true; } | head -c 2 | od -An -tx1 | tr -d ' \n')
[[ "$MAGIC" == 1f8b || "$MAGIC" == 1a* ]] || fail "test tile $TILES_TEST_TILE is missing or empty"
log "checks ok: $(human "$SIZE"), header $(printf '%s' "$HDR" | tr -d ' \n' | cut -c1-80)..."
log "sha256 (for the record; a few minutes)"
SUM=$(nice -n 10 sha256sum "$NEXT/$FILE" | cut -d' ' -f1)
echo "$SUM  $FILE" > "$NEXT/$FILE.sha256"
echo "$BUILD" > "$NEXT/BUILD"

# ── 5. Swap ────────────────────────────────────────────────────
if [[ -s "$CUR/$FILE" ]]; then
  ln -f "$CUR/$FILE" "$PREV/$FILE"   # a hard link: no extra disk until the new file replaces the live one
  for f in BUILD "$FILE.sha256"; do [[ -f "$CUR/$f" ]] && cp -f "$CUR/$f" "$PREV/$f"; done
fi
mv -f "$NEXT/$FILE" "$CUR/$FILE"     # atomic rename: requests get the old file or the new one, never a mix
mv -f "$NEXT/$FILE.sha256" "$CUR/$FILE.sha256"
mv -f "$NEXT/BUILD" "$CUR/BUILD"
rm -rf "$NEXT"
log "live: build $BUILD, $(human "$SIZE"), sha256 $SUM"

FREE=$(free_bytes)
if [[ -s "$PREV/$FILE" ]] && (( FREE < TILES_KEEP_FREE_GB * GB )); then
  rm -rf "$PREV"; mkdir -p "$PREV"
  log "only $(human "$FREE") free: dropped the previous file (no rollback copy this week)"
fi

# ── 6. Served? ─────────────────────────────────────────────────
# Caddy picks up compose/Caddyfile changes here (a no-op when nothing changed; the router itself isn't restarted).
if [[ -z "$PMTILES_BIN" ]]; then
  docker compose up -d --no-deps caddy >/dev/null 2>&1 || log "WARNING: could not start Caddy"
fi
if [[ -n "${ROUTING_DOMAIN:-}" && -n "${ROUTING_KEY:-}" ]]; then
  got=""
  for _ in 1 2 3 4 5 6; do
    # the key goes in through a file descriptor, not the command line (ps would show it)
    got=$(curl -fsS -m 20 --resolve "$ROUTING_DOMAIN:443:127.0.0.1" -r 0-6 -H @<(printf 'X-Routing-Key: %s\n' "$ROUTING_KEY") \
      "https://$ROUTING_DOMAIN/tiles/$FILE" 2>/dev/null || true)
    [[ "$got" == PMTiles ]] && break
    sleep 5
  done
  if [[ "$got" == PMTiles ]]; then
    log "Caddy serves https://$ROUTING_DOMAIN/tiles/$FILE"
  else
    log "WARNING: https://$ROUTING_DOMAIN/tiles/$FILE doesn't answer yet (check: docker compose logs caddy)"
  fi
fi
log "done"
