# The web app, built for a Wayline server that serves the map data itself (`WAYLINE_DATA=server`):
# the `dist` folder, for `services.wayline.webApp` or the `web.root` setting. It holds no map
# files; `wayline data sync` builds those, and `web.fallback` serves any it doesn't build yet.
#
# `basemap` names a file in config/basemaps/ (such as "north-america") whose archive the app
# draws; the server's `[data.basemap]` stage cuts it. Null uses the regional archive named in
# config/region.json.
{
  lib,
  buildNpmPackage,
  callPackage,
  nodejs_22,
  streetsWasm ? callPackage ./streets-wasm.nix { },
  basemap ? null,
}:

let
  manifest = (lib.importTOML ../server/Cargo.toml).workspace.package;
in
buildNpmPackage {
  pname = "wayline-web";
  inherit (manifest) version;

  src = lib.fileset.toSource {
    root = ../.;
    fileset = lib.fileset.unions [
      ../package.json
      ../package-lock.json
      ../tsconfig.json
      ../vite.config.mjs
      ../index.html
      ../embed.html
      ../osm-login.html
      ../LICENSE
      ../licenses
      ../config
      ../public
      ../scripts
      ../src
      ../clients
    ];
  };

  nodejs = nodejs_22;
  # Update with `prefetch-npm-deps package-lock.json` whenever package-lock.json changes.
  npmDepsHash = "sha256-MtYvBNSduio75r8KLFaAGwg8fPSMOTeQORlH8jlCSWU=";

  env = {
    WAYLINE_DATA = "server";
    WAYLINE_STREETS_WASM = "${streetsWasm}/streets.wasm";
  }
  // lib.optionalAttrs (basemap != null) { WAYLINE_BASEMAP = basemap; };

  installPhase = ''
    runHook preInstall
    cp -r dist "$out"
    runHook postInstall
  '';

  meta = {
    description = "Wayline web app, built to be served by the Wayline server";
    homepage = "https://github.com/Bishop-V/Wayline";
    license = lib.licenses.gpl3Plus;
    platforms = lib.platforms.all;
  };
}
