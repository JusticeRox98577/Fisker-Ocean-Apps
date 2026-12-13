# shellcheck shell=bash disable=SC2034
# Region presets: sourced by setup.sh. Sets TILE_URLS, VERIFY_FROM, VERIFY_TO for a REGION name.
# Any Geofabrik extract works with REGION=custom: browse https://download.geofabrik.de/ and use
# the ".osm.pbf" link(s), space-separated. Neighbouring extracts can be combined (us-canada below).
G=https://download.geofabrik.de
region_preset() {
  case "$1" in
    north-america) TILE_URLS="$G/north-america-latest.osm.pbf";                  VERIFY_FROM=40.7128,-74.0060;  VERIFY_TO=39.9526,-75.1652 ;;
    us)            TILE_URLS="$G/north-america/us-latest.osm.pbf";               VERIFY_FROM=40.7128,-74.0060;  VERIFY_TO=39.9526,-75.1652 ;;
    canada)        TILE_URLS="$G/north-america/canada-latest.osm.pbf";           VERIFY_FROM=43.6532,-79.3832;  VERIFY_TO=45.5019,-73.5674 ;;
    mexico)        TILE_URLS="$G/north-america/mexico-latest.osm.pbf";           VERIFY_FROM=19.4326,-99.1332;  VERIFY_TO=20.6597,-103.3496 ;;
    us-canada)     TILE_URLS="$G/north-america/us-latest.osm.pbf $G/north-america/canada-latest.osm.pbf"; VERIFY_FROM=42.3314,-83.0458; VERIFY_TO=43.6532,-79.3832 ;;
    california)    TILE_URLS="$G/north-america/us/california-latest.osm.pbf";    VERIFY_FROM=37.7749,-122.4194; VERIFY_TO=34.0522,-118.2437 ;;
    europe)        TILE_URLS="$G/europe-latest.osm.pbf";                         VERIFY_FROM=52.5200,13.4050;   VERIFY_TO=48.8566,2.3522 ;;
    germany)       TILE_URLS="$G/europe/germany-latest.osm.pbf";                 VERIFY_FROM=52.5200,13.4050;   VERIFY_TO=48.1351,11.5820 ;;
    netherlands)   TILE_URLS="$G/europe/netherlands-latest.osm.pbf";             VERIFY_FROM=52.3676,4.9041;    VERIFY_TO=51.9244,4.4777 ;;
    denmark)       TILE_URLS="$G/europe/denmark-latest.osm.pbf";                 VERIFY_FROM=55.6761,12.5683;   VERIFY_TO=56.1629,10.2039 ;;
    norway)        TILE_URLS="$G/europe/norway-latest.osm.pbf";                  VERIFY_FROM=59.9139,10.7522;   VERIFY_TO=60.3913,5.3221 ;;
    austria)       TILE_URLS="$G/europe/austria-latest.osm.pbf";                 VERIFY_FROM=48.2082,16.3738;   VERIFY_TO=47.8095,13.0550 ;;
    custom)        : ;;  # keep TILE_URLS / VERIFY_FROM / VERIFY_TO as given
    *) echo "Unknown region '$1'. Presets: north-america us canada mexico us-canada california europe germany netherlands denmark norway austria custom" >&2; return 1 ;;
  esac
}
