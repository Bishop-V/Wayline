# wayline-streets

Works out what lies on the ground of a street from its centre lines: the roadbed with rounded corners, sidewalks along the curb, lowered kerbs where lanes cross them, the lines between slabs, and crosswalks from curb to curb, and the edges of bridges. Layer 2.

`wayline serve` hands them out as vector tiles at `maps/streets/16/{x}/{y}.pbf`, beside the web app's other map files. A web app built with `WAYLINE_DATA=server` draws them from zoom 17 (`src/street-tiles.ts`). Where a server has none, as before this crate, or can't be reached, the browser runs this same crate as WebAssembly ([wayline-streets-wasm](../wayline-streets-wasm)), on the basemap it already has: its own saved areas when offline.

## How it works

1. **The roadbed is one shape.** Every street is drawn at its width and the drawings are joined, so it doesn't matter how the basemap's tiles cut the lines or whether some come twice. Growing the shape by the corner radius and shrinking it back rounds every corner, whatever the junction looks like.
2. **The curb is that shape's edge, and a sidewalk is something a stretch of curb has.** Mapped sidewalks only say which stretches. A corner has a sidewalk when the curb on both sides of it does. One mapped too far off for the curb, or behind a separated bike path, is drawn where it is.
3. **Each bit of ground is one thing.** Sidewalks are cut by the roadbed and clear of separated bike paths, lowered kerbs are cut out of sidewalks along the lane's own sides, and crosswalks end at the curb. No two areas overlap, so the order they're drawn in can't change the picture.
4. **Only the ground is joined.** A bridge or a tunnel is no part of the roadbed, but its first metres count as road while the corners and curbs are worked out, so no sidewalk runs across the start of a bridge. A tunnel takes away only what its own start added, so its mouth cuts no square out of the street beside it.

Around those:

- **Bends are curved.** A street mapped with few points gets a curve where it turns gently, before it has its width. It passes a mapped point by a metre at most, sharper turns and junctions stay, and lines cut at a tile's edge get the same curve.
- **No slivers.** Ground narrower than 2 metres between roads or lanes side by side is road, and the ends of medians are round.
- **Lanes have a shape too,** outside the roadbed and the sidewalks. The web app draws the basemap's road lines narrower from zoom 17, so their corners stay inside the curves.
- **A mapped crosswalk keeps its mapped line and pieces,** lengthened or cut short along it until it reaches a curb. It moves up to 3 metres sideways only where an end would lie just inside a street running beside it, and a crossing that map tiles cut in two is made one again. At a corner the curb stays one smooth curve; elsewhere the curb comes to paint that can't reach it, rounded and as wide as the crosswalk. An island between pieces is drawn as a refuge, longer along the street than across it, except where all it parts off is a bike track: the crosswalk then runs over it. A bike path's own crossing stays where it is mapped. Two crosswalks that would run into each other at a corner step apart. A crosswalk is guessed only where none is mapped near that corner.
- **Where crossings meet,** bike crossings that come to a corner are one band with a square turn, which goes on to a path past the corner. A band that turns comes with its two edges as lines of their own (`edge`), as a dashed line set off from it would smear at the turn. Two crosswalks whose paint would touch at a corner step apart. Two diagonals that cross, with no pattern said for their paint, are painted as the four triangles between them. A crossing that the basemap has where the markings already do is drawn once, in the paint the markings give it.
- **A sidewalk goes on to its crosswalk.** Where a mapped one ends at a crossing and the curb there has none, the curb carries it on for up to 14 metres, and the kerb is lowered at both ends.

A tile's shapes depend only on the streets within 60 metres of it, never on what someone is looking at. A mapped outline that runs on further than that is taken for a bridge's, or not, by the part that was read, so the tiles along it agree.

### Worked out when asked for

Nothing is prepared ahead. A server that has the basemap (`maps/basemap/` in its data release, in the web app or in a `web.fallback` folder) works out a tile the first time someone looks there, from the one to four basemap tiles around it, and keeps the last few thousand. With street markings (`maps/street-markings/`), sidewalks also get their surfaces, crosswalks their paint, and kerbs lowered for people on foot are drawn; without them the streets are the same, less those.

`maps/streets/tiles.json` gives the tiles' version. It changes with the map, the markings and this crate's own code, so an address that names it can be kept for good, and no server has to be told to start again.

Measured on Vancouver to New Westminster, 624 tiles over some 100 square kilometres, on one core: 33 seconds and 5 MB packed in all, 56 ms for a middling tile and 143 ms for the slowest. A server that had handed out 480 of them held 57 MB of memory. In a browser a tile takes about three times as long, on up to four cores, and the WebAssembly is a download of 190 KB that only a map without the server's tiles makes.

### Bridges

The basemap says that a street is on a bridge, but not how high. What it keeps is where lines meet: two bridges that cross without a shared point are over each other. The one on top is the one with the higher `layer`, where that is known, and otherwise a ramp, then the higher class of road. Each bridge has an edge down both sides, open where another bridge joins it and fading out where it comes down to the ground. A bridge of streets mapped as an outline ends square where a street leaves it, so none of the outline lies over the approach. A footbridge (a bridge with only paths) is its path. Without an outline on the map, its paths are marked `rail` in the `walkway` layer and the map draws a thin railing along each side; with one, the outline is filled like a path and edged the same way. An outline that its path mostly runs past is left out, so it never shows as a slab on one stretch of the bridge. Where a whole bridge runs along a building's wall it has no edge or shadow there, so it meets the building plainly. An entrance to a garage under a bridge isn't shown. Where a bridge hides a street or path on the ground, the `name_clear` layer holds the map's names off it, and places the bridges' own names and arrows first. A footbridge has a shadow only where it passes over a road, rails or water (the `walkway_shade` layer for one drawn as its paths). One with no other path beside its ends ends square (`flat`).

What the data leaves uneven on a bridge is mended (`mend.rs`): jogs where two tiles cut an outline differently are smoothed, a change of width eases along the narrower road, the ground between roads that are close is paved (and a narrow slot between them filled), a strip too thin to be a sidewalk is road, and an arm of an outline that only a sidewalk shows had a road is left off, with the sidewalk drawn as a footbridge. The road itself is never made up.

### Paved squares

Paths across a paved square are for routing only, so none is drawn on it: they are cut at its edge, with any piece shorter than 1.5 m left beside it. A footpath that the markings say is made of something else than the square is written in `square_path`, and drawn over it. Each path's name is written only along what is drawn, from the `path_name` layer. A footpath or trail that the markings say is made of something says so in `surface` on its own line in `path`, which is cut where that changes; the map colours that shape, and draws no second line. Below zoom 17 the paths come from the basemap, which is not cut: the squares are filled over its paths, but the dashes of a bike path still cross them, as they lie over the roads. A bike path says `lane` only where it is a lane of a street: beside one, not split or shared with people on foot, of asphalt or of nothing said, and with no name of its own. The map draws the rest as paths by their `surface`. The bikes painted along bike paths are placed on `path_paint`, which has each stretch once: two basemap tiles both carry what lies near the edge between them. The `cycle` layer holds the dashed middle lines and, as `split`, `split_bridge` and `split_low`, the one line down each split path.

### Entrances to parking garages

A street or lane on the ground that runs into a building is in the `passage` layer where it is inside, so it shows faintly over the building; one that only ends there, as a driveway into a garage does, is not. The `arrow_clear` layer marks where the map holds one-way arrows off: over a building or a bridge that their road runs under.

The street markings give each entrance to an underground or multi-storey car park (`amenity=parking_entrance`) and the nodes next to it on the lane through it. The lane is followed from the wall for 4.5 m, or straight in where there is none, in the `garage_fade` layer: nine slices, each with its `step`, which the map draws from the road's colour to almost nothing. The `garage` layer has a short line at each entrance, and the map puts its sign at the line's start. A car park with a name within 40 m has a sign of its own on the map, so no second one is drawn.

### Railway tracks

Where the street markings give the tracks' tags, a tile has a gravel bed under them (`rail_bed`, one for tracks side by side, `rail_yard` for sidings), two rails a track at their gauge (`rail_line`, `rail_bridge_line`), the slopes of embankments and cuttings (`rail_bank`, their shaded sides in `rail_shade`; a cutting's reach further, tracks in one of them share its gravel, and a slope ends square where its track does), and dashes for tunnels (`rail_tunnel`). A railway bridge (`rail_bridge`) takes the outline mapped for it (`rail_bridge_side`) unless a street is on it too, and paths under it are not drawn. A footbridge that goes over a railway bridge is cut there as well, as nothing says which is on top. Trams and other tracks set into a street have no bed. Without the tags, `rail_plain` is the basemap's line over the roads it crosses.

### Passages

The map marks a way through a building as a tunnel. A tunnel of at most 60 metres that is mostly inside a building, with a way on the ground at both mouths, is drawn on the ground up to the walls and faintly over the building, bending into the way at each mouth, with the square ends of the map's own lines painted over. Other tunnels are left as they are.

## Where things are

- `lib.rs`: what goes in, what comes out, and the steps between
- `bends.rs`: curves where lines were mapped with corners
- `roadbed.rs`: the streets as one shape, with round corners
- `curb.rs`: which stretches of curb have a sidewalk
- `slab.rs`: the lines between slabs
- `kerb.rs`: kerbs lowered for lanes, and for people where that is mapped
- `junction.rs`: what is painted where crossings meet
- `crossing.rs`: crosswalks
- `deck.rs`: bridges
- `mend.rs`: what the data leaves uneven on bridges
- `joint.rs`: where one piece of a bridge meets the next: a lane that ends beside another, a change of width, two halves that part
- `passage.rs`: lanes and streets through buildings
- `rooftop.rs`: stairs and short walks that stay inside one building, which aren't drawn
- `under.rs`: streets that run into a building, where no one-way arrow goes, and where a bridge's path stops at its road
- `walkway.rs`: the paths on bridges
- `plane.rs`: polygons and lines in metres, on `i_overlay`
- `tile.rs`: reading the basemap's tiles at zoom 15 and writing tiles at zoom 16
- `markings.rs`: reading the street markings
- `garage.rs`: the entrances to parking garages
- `source.rs`: a tile from the files a server has, and the tiles kept
- `mvt.rs`: the vector tile format

## Not done

Lane lines and bike lanes cut to the roadbed, `layer` from the street markings, and a street that changes width for a few metres.

## See it on real streets

```
cargo run --release -p wayline-streets --example tiles -- map.pmtiles street-markings/ west,south,east,north build/maps/streets
```

It says how long the tiles of an area take and how big they are. For pictures of them, point `scripts/street-pictures.mjs --site` at a `wayline serve` of your own.

## Depends on

`i_overlay` joins, grows and cuts the polygons. It's pure Rust, `wayline-basemap` reads the archive, `serde_json` the markings, and `flate2` packs the tiles.

## Tests

`cargo test -p wayline-streets`. Each test is a fault seen on a real street.
