# wayline-streets

Works out what lies on the ground of a street from its centre lines: the roadbed with rounded corners, sidewalks along the curb, lowered kerbs where lanes cross them, the lines between slabs, and crosswalks from curb to curb, and the edges of bridges. Layer 1.

Nothing serves its tiles yet, and the web app draws them only when it's built with `WAYLINE_STREET_TILES=server`.

## How it works

1. **The roadbed is one shape.** Every street is drawn at its width and the drawings are joined, so it doesn't matter how the basemap's tiles cut the lines or whether some come twice. Growing the shape by the corner radius and shrinking it back rounds every corner, whatever the junction looks like.
2. **The curb is that shape's edge, and a sidewalk is something a stretch of curb has.** Mapped sidewalks only say which stretches. A corner has a sidewalk when the curb on both sides of it does. One mapped too far off for the curb is drawn where it is.
3. **Each bit of ground is one thing.** Sidewalks are cut by the roadbed, lowered kerbs are cut out of sidewalks along the lane's own sides, and crosswalks end at the curb. No two areas overlap, so the order they're drawn in can't change the picture.
4. **Only the ground is joined.** A bridge or a tunnel is no part of the roadbed, but its first metres count as road while the corners and curbs are worked out, so no sidewalk runs across the start of a bridge.

A tile's shapes depend only on the streets within 60 metres of it, never on what someone is looking at.

### Bridges

The basemap says that a street is on a bridge, but not how high. What it keeps is where lines meet: two bridges that cross without a shared point are over each other. The one on top is the one with the higher `layer`, where that is known, and otherwise a ramp, then the higher class of road. Each bridge has an edge down both sides, open where another bridge joins it and fading out where it comes down to the ground.

## Where things are

- `lib.rs`: what goes in, what comes out, and the steps between
- `roadbed.rs`: the streets as one shape, with round corners
- `curb.rs`: which stretches of curb have a sidewalk
- `slab.rs`: the lines between slabs
- `kerb.rs`: kerbs lowered for lanes, and for people where that is mapped
- `crossing.rs`: crosswalks
- `deck.rs`: bridges
- `plane.rs`: polygons and lines in metres, on `i_overlay`
- `tile.rs`: reading the basemap's tiles at zoom 15 and writing tiles at zoom 16
- `mvt.rs`: the vector tile format

## Not done

Lane lines and bike lanes cut to the roadbed, `layer` from the street markings, and a street that changes width for a few metres.

## See it on real streets

```
cargo run --release -p wayline-streets --example tiles -- basemap-tiles/ build/maps/streets [markings.json]
```

`basemap-tiles/` holds unpacked basemap tiles named `15-x-y.mvt`. With the tiles inside a web build made with `WAYLINE_STREET_TILES=server`, `scripts/street-pictures.mjs --after build` draws them.

## Depends on

`i_overlay` joins, grows and cuts the polygons. It's pure Rust, and `anyhow` carries errors.

## Tests

`cargo test -p wayline-streets`. Each test is a fault seen on a real street.
