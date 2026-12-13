#!/usr/bin/env bash
# Build a fresh Valhalla graph from the latest OpenStreetMap extract, test it, and swap it in.
#
#   sudo ./update.sh            weekly run (cron, installed by setup.sh)
#
# Steps: download the PBF(s) in TILE_URLS and check Geofabrik's MD5 -> build the graph into data/next
# with the builder container (the live router keeps serving) -> start data/next on the side and route
# VERIFY_FROM -> VERIFY_TO -> only if that works: data/live -> data/previous, data/next -> data/live,
# restart the router (well under a minute of 502s; the gateway should fall back meanwhile) -> if the new
# router does not come up healthy, put data/previous back.
#
# Disk: during a build data/next holds the PBF, the unpacked tiles and the tile tarball next to data/live.
# data/previous (the last graph, for rollback) is deleted when the next build starts.
set -Eeuo pipefail

KIT_DIR="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
cd "$KIT_DIR"

log() { printf '%s  %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
die() { log "ERROR: $*"; exit 1; }

[[ $EUID -eq 0 ]] || die "run as root (sudo ./update.sh)"
[[ -f .env ]] || die ".env missing: run setup.sh first"

# One run at a time (a North America build takes hours).
exec 9>/var/lock/valhalla-update.lock
flock -n 9 || die "another update is still running"
# A map tile download (tiles.sh) also needs tens of GB: wait for it (at most 3 hours) so the disk check below counts
# its finished file, not a file that is still growing.
if [[ -e /var/lock/valhalla-tiles.lock ]]; then
  exec 6</var/lock/valhalla-tiles.lock
  if ! flock -n 6; then
    log "a map tile download (tiles.sh) is running; waiting for it to finish"
    flock -w 10800 6 || die "tiles.sh still running after 3 hours; try again later"
  fi
  exec 6<&-
fi

set -a; . ./.env; set +a
[[ -n "${TILE_URLS:-}" ]] || die "TILE_URLS is empty in .env"
[[ -n "${VERIFY_FROM:-}" && -n "${VERIFY_TO:-}" ]] || die "VERIFY_FROM / VERIFY_TO missing in .env"

DC=(docker compose)
DCB=(docker compose --profile build)

cleanup() {
  "${DCB[@]}" rm -sf verify >/dev/null 2>&1 || true
}
trap cleanup EXIT

mkdir -p data/elevation

# Free the space of the last rollback copy before building.
rm -rf data/previous data/next data/failed
mkdir -p data/next

log "pulling images"
"${DCB[@]}" pull --quiet builder caddy || log "WARNING: pull failed, building with the images already here"

# ── 1. Download ────────────────────────────────────────────────
# Rough disk check: a build needs about 4x the PBF size free (PBF + unpacked tiles + tarball + slack).
total=0
for url in $TILE_URLS; do
  len=$(curl -fsSIL "$url" | tr -d '\r' | awk 'tolower($1)=="content-length:"{v=$2} END{print v+0}') || len=0
  total=$((total + len))
done
free=$(df --output=avail -B1 data | tail -1)
if (( total > 0 && free < total * 4 )); then
  die "not enough disk: extract is $((total / 1024**3)) GB, need ~$((total * 4 / 1024**3)) GB free, have $((free / 1024**3)) GB"
fi

for url in $TILE_URLS; do
  f="data/next/$(basename "$url")"
  log "downloading $url"
  curl -fL --retry 5 --retry-delay 30 --connect-timeout 30 -sS -o "$f" "$url" || die "download failed: $url"
  if md5=$(curl -fsSL --retry 3 "$url.md5" 2>/dev/null | awk '{print $1}') && [[ -n "$md5" ]]; then
    got=$(md5sum "$f" | awk '{print $1}')
    [[ "$got" == "$md5" ]] || die "MD5 mismatch for $f (expected $md5, got $got)"
    log "MD5 ok ($(du -h "$f" | cut -f1))"
  else
    log "WARNING: no .md5 next to $url, skipping the checksum"
  fi
done

# ── 2. Build ───────────────────────────────────────────────────
log "building the graph (hours for North America, ~1 h for a mid-size country)"
start=$(date +%s)
"${DCB[@]}" run --rm --no-deps builder build_tiles || die "build failed (data/live untouched)"
log "build took $(( ($(date +%s) - start) / 60 )) min"

[[ -s data/next/valhalla_tiles.tar ]] || die "build produced no valhalla_tiles.tar"
[[ -s data/next/valhalla.json ]]      || die "build produced no valhalla.json"
[[ -s data/next/admins.sqlite ]]      || log "WARNING: no admins.sqlite (country/state names and border rules missing)"

# Trace limits (speed limits along long routes): Valhalla's defaults are 200 km / 16 000 points.
TRACE_MAX_DISTANCE_M="${TRACE_MAX_DISTANCE_M:-500000}" TRACE_MAX_SHAPE="${TRACE_MAX_SHAPE:-30000}" python3 - data/next/valhalla.json <<'PY' || die "could not set the trace limits in valhalla.json"
import json, os, sys
p = sys.argv[1]
c = json.load(open(p))
t = c.setdefault("service_limits", {}).setdefault("trace", {})
t["max_distance"] = float(os.environ["TRACE_MAX_DISTANCE_M"])
t["max_shape"] = int(os.environ["TRACE_MAX_SHAPE"])
json.dump(c, open(p, "w"), indent=2)
print("trace limits: %d m, %d points" % (t["max_distance"], t["max_shape"]))
PY

# The tarball is what Valhalla serves; drop the unpacked tiles and the PBF to save disk.
rm -rf data/next/valhalla_tiles
rm -f data/next/*.osm.pbf

# ── 3. Verify ──────────────────────────────────────────────────
route_ok() {  # $1 = compose service name
  local body out
  body=$(printf '{"locations":[{"lat":%s,"lon":%s},{"lat":%s,"lon":%s}],"costing":"auto","units":"kilometers"}' \
    "${VERIFY_FROM%,*}" "${VERIFY_FROM#*,}" "${VERIFY_TO%,*}" "${VERIFY_TO#*,}")
  out=$("${DCB[@]}" exec -T "$1" curl -fsS -m 60 -H 'Content-Type: application/json' -d "$body" http://127.0.0.1:8002/route) || return 1
  printf '%s' "$out" | python3 -c '
import json, sys
t = json.load(sys.stdin)["trip"]
assert t["status"] == 0 and t["summary"]["length"] > 0
print("route ok: %.1f km, %.0f min" % (t["summary"]["length"], t["summary"]["time"] / 60))
'
}

wait_status() {  # $1 = service, $2 = seconds
  local i
  for ((i = 0; i < $2; i += 5)); do
    if "${DCB[@]}" exec -T "$1" curl -fsS -o /dev/null -m 5 http://127.0.0.1:8002/status 2>/dev/null; then return 0; fi
    sleep 5
  done
  return 1
}

log "testing the new graph"
"${DCB[@]}" up -d --no-deps verify
wait_status verify 600 || { "${DCB[@]}" logs --tail 50 verify; die "new graph did not start (data/live untouched)"; }
route_ok verify || die "test route $VERIFY_FROM -> $VERIFY_TO failed on the new graph (data/live untouched)"
"${DCB[@]}" rm -sf verify >/dev/null

# ── 4. Swap ────────────────────────────────────────────────────
log "swapping the new graph in"
[[ -d data/live ]] && mv data/live data/previous
mv data/next data/live
"${DC[@]}" up -d --force-recreate --no-deps valhalla
"${DC[@]}" up -d caddy

if wait_status valhalla 600 && route_ok valhalla; then
  log "live: $(du -sh data/live | cut -f1) graph from $(date -u -r data/live/valhalla_tiles.tar +%Y-%m-%d)"
else
  log "ERROR: new graph failed live, rolling back"
  if [[ -d data/previous ]]; then
    mv data/live data/failed
    mv data/previous data/live
    "${DC[@]}" up -d --force-recreate --no-deps valhalla
    if wait_status valhalla 600; then log "rolled back to the previous graph"; else log "ERROR: rollback did not come up either"; fi
  fi
  exit 1
fi

docker image prune -f >/dev/null 2>&1 || true
log "done"
