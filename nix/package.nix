# The `wayline` program, built from server/ with nixpkgs' Rust and the locked dependencies
# in server/Cargo.lock. The server's tests run in the check phase.
{
  lib,
  rustPlatform,
  rustc,
  cacert,
  pkg-config,
  sqlite,
}:

let
  manifest = (lib.importTOML ../server/Cargo.toml).workspace.package;
in
assert lib.assertMsg (lib.versionAtLeast rustc.version manifest.rust-version)
  "Wayline needs Rust ${manifest.rust-version} or newer; this nixpkgs has ${rustc.version}.";
rustPlatform.buildRustPackage {
  pname = "wayline";
  inherit (manifest) version;

  src = lib.fileset.toSource {
    root = ../server;
    fileset = lib.fileset.unions [
      ../server/Cargo.toml
      ../server/Cargo.lock
      ../server/crates
      ../server/xtask
      ../server/config
      ../server/openapi.json
      # The release tooling's tests read the changelog.
      ../server/CHANGELOG.md
    ];
  };

  cargoLock.lockFile = ../server/Cargo.lock;

  # The server, and the data builder that writes its search index and place store.
  cargoBuildFlags = [
    "--package"
    "wayline-server"
    "--bin"
    "wayline"
    "--package"
    "wayline-build"
    "--bin"
    "wayline-build"
  ];
  cargoTestFlags = [ "--workspace" ];
  # Accounts keep their data in SQLite; the build links nixpkgs' library.
  nativeBuildInputs = [ pkg-config ];
  buildInputs = [ sqlite ];
  # The outbound HTTP client loads the system's certificate authorities when it is built, and
  # the build sandbox has none, so the tests get nixpkgs' bundle.
  nativeCheckInputs = [ cacert ];

  meta = {
    description = "Wayline server: search, places, routing and transit for Wayline map apps";
    homepage = "https://github.com/Bishop-V/Wayline";
    license = lib.licenses.gpl3Plus;
    mainProgram = "wayline";
    platforms = lib.platforms.linux;
  };
}
