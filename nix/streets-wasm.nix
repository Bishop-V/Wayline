# The street shapes for browsers, server/crates/wayline-streets-wasm, which the web app's build
# takes as WAYLINE_STREETS_WASM. nixpkgs' Rust comes with the WebAssembly target, but no linker.
{
  lib,
  rustPlatform,
  lld,
}:

let
  manifest = (lib.importTOML ../server/Cargo.toml).workspace.package;
in
rustPlatform.buildRustPackage {
  pname = "wayline-streets-wasm";
  inherit (manifest) version;

  # Every crate's manifest, as the workspace names them all, but only these three crates' code.
  src = lib.fileset.toSource {
    root = ../server;
    fileset = lib.fileset.unions [
      ../server/Cargo.toml
      ../server/Cargo.lock
      (lib.fileset.fileFilter (file: file.name == "Cargo.toml") ../server)
      ../server/crates/wayline-basemap/src
      ../server/crates/wayline-streets/src
      ../server/crates/wayline-streets-wasm/src
    ];
  };
  # Cargo reads no manifest of a crate without code.
  postPatch = ''
    for member in crates/* xtask; do
      [ -e $member/src ] && continue
      mkdir $member/src
      touch $member/src/lib.rs
      echo 'fn main() {}' > $member/src/main.rs
    done
  '';
  cargoDeps = rustPlatform.importCargoLock { lockFile = ../server/Cargo.lock; };

  nativeBuildInputs = [ lld ];
  env.CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_LINKER = "wasm-ld";

  buildPhase = ''
    runHook preBuild
    cargo build --offline --locked --package wayline-streets-wasm --profile browser \
      --target wasm32-unknown-unknown
    runHook postBuild
  '';
  doCheck = false;
  installPhase = ''
    runHook preInstall
    install -D -m 644 -t "$out" target/wasm32-unknown-unknown/browser/wayline_streets_wasm.wasm
    mv "$out"/*.wasm "$out/streets.wasm"
    runHook postInstall
  '';

  meta = {
    description = "Wayline's street shapes, for browsers";
    homepage = "https://github.com/Bishop-V/Wayline";
    license = lib.licenses.gpl3Plus;
    platforms = lib.platforms.all;
  };
}
