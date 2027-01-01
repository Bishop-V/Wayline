# The frozen map for street pictures

Pull requests draw the places in [street-pictures.json](street-pictures.json) from `street-pictures-data.gz`, not from
the live site, so a picture differs only by what the pull request changed. The file holds what the site answered for
those places, with lists of features cut to what lies near them. The map data is © OpenStreetMap contributors, under the
[Open Database License](https://www.openstreetmap.org/copyright).

A place added since the last recording is drawn from the site.

## Refresh it

Record again to add places, to pick up new map data, or when the script says the data lacks what a build asks for (a new
kind of map file, say):

```sh
WAYLINE_DATA=server WAYLINE_BASEMAP=north-america npx vite build --outDir /tmp/after
node scripts/street-pictures.mjs --after /tmp/after --record scripts/street-pictures-data.gz
```

It only reads from the site. Keep the file under 5 MB.
