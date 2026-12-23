# Fixtures

`city.pb` is a made-up GTFS-Realtime feed, encoded with the official JavaScript bindings (`gtfs-realtime-bindings`), so the message types in `src/gtfs.rs` are checked against another implementation. It holds a tram with every field agencies send, a trip update and a withdrawn vehicle, which this module skips, and an alert in two languages.
