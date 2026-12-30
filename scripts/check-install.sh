#!/usr/bin/env bash
# Asks a freshly installed server for what a visitor would: the site, a map tile archive, a search and a place page.
# It names no place: the search is a word found anywhere, and the place is whatever the search finds first.
#
#   scripts/check-install.sh https://localhost [search words]
#
# Set CURL_CA_BUNDLE where the server's certificate has its own authority.
set -euo pipefail

base=${1:?Give the address of the server.}
query=${2:-pharmacy}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

ask() { curl --fail --silent --show-error --max-time 60 "$@"; }
fail() { echo "::error::$1" >&2; exit 1; }

echo "The site"
ask "$base/" -o "$work/index.html"
script=$(grep -o 'assets/[^"]*\.js' "$work/index.html" | head -n 1) || fail "The page at $base/ is not the web app."
ask "$base/$script" -o /dev/null

echo "Map tiles"
ask --range 0-6 "$base/maps/main-roads.pmtiles" -o "$work/tiles"
[ "$(cat "$work/tiles")" = PMTiles ] || fail "maps/main-roads.pmtiles is not a tile archive."

echo "A search for $query"
ask --get --data-urlencode "q=$query" "$base/api/wayline/v1/search" -o "$work/search.json"
# A worldwide result comes from outside this server's data, so it has no place page here.
id=$(jq -r 'first(.results[] | select(.type == "place" and .found_in != "worldwide") | .id) // empty' "$work/search.json")
[ -n "$id" ] || fail "The search for $query found no place."

echo "Its place page: $id"
encoded=$(jq -rn --arg id "$id" '$id | @uri')
ask "$base/api/wayline/v1/places/$encoded" -o "$work/place.json" || {
  curl --silent --max-time 60 "$base/api/wayline/v1/places/$encoded" >&2; echo >&2
  jq -c '.results[:3]' "$work/search.json" >&2
  fail "The API has no place $id, which the search returned."
}
jq -e '.name and .lat and .lon' "$work/place.json" > /dev/null || fail "The place has no name or position."
ask "$base/place/$encoded" -o "$work/place.html" || fail "/place/$encoded did not load."
grep -q 'assets/' "$work/place.html" || fail "The place's page is not the web app."

echo "All answered."
