# The `wayline` program, built from server/ with nixpkgs' Rust and the locked dependencies
# in server/Cargo.lock.
#
# Outside crates are built in a derivation of their own, which changes only with the lock file
# and the manifests, so a change to Wayline's code builds only Wayline's crates again.
#
# A host's build runs no tests. With `runTests`, which the flake's `tests` check sets, the
# workspace is built without optimisation and its tests are run.
{
  lib,
  rustPlatform,
  rustc,
  cacert,
  pkg-config,
  sqlite,
  zstd,
  runTests ? false,
}:

let
  manifest = (lib.importTOML ../server/Cargo.toml).workspace.package;

  # The workspace's members, as paths under server/. Each is named after its package.
  members =
    map (name: "crates/${name}") (builtins.attrNames (builtins.readDir ../server/crates))
    ++ [ "xtask" ];

  common = {
    inherit (manifest) version;
    cargoDeps = rustPlatform.importCargoLock { lockFile = ../server/Cargo.lock; };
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
    # Accounts keep their data in SQLite; the build links nixpkgs' library.
    nativeBuildInputs = [
      pkg-config
      zstd
    ];
    buildInputs = [ sqlite ];
  };

  # The outside crates alone, compiled against empty stand-ins for Wayline's own.
  dependencies = rustPlatform.buildRustPackage (
    common
    // {
      pname = "wayline-dependencies";
      src = lib.fileset.toSource {
        root = ../server;
        fileset = lib.fileset.unions (
          [
            ../server/Cargo.toml
            ../server/Cargo.lock
          ]
          ++ map (member: ../server + "/${member}/Cargo.toml") members
        );
      };
      postPatch = lib.concatMapStrings (
        member:
        lib.optionalString (builtins.pathExists (../server + "/${member}/src/lib.rs")) ''
          mkdir -p ${member}/src
          touch ${member}/src/lib.rs
        ''
        + lib.optionalString (builtins.pathExists (../server + "/${member}/src/main.rs")) ''
          mkdir -p ${member}/src
          echo 'fn main() {}' > ${member}/src/main.rs
        ''
      ) members;
      doCheck = false;
      # The stand-ins' output is removed, so the real crates are always compiled.
      installPhase = ''
        cargo clean --offline --release --target ${rustc.stdenv.hostPlatform.rust.rustcTargetSpec} \
          ${lib.concatMapStringsSep " " (member: "--package ${baseNameOf member}") members}
        mkdir $out
        tar -cf - target | zstd -o $out/target.tar.zst
      '';
      dontFixup = true;
    }
  );
in
assert lib.assertMsg (lib.versionAtLeast rustc.version manifest.rust-version)
  "Wayline needs Rust ${manifest.rust-version} or newer; this nixpkgs has ${rustc.version}.";
rustPlatform.buildRustPackage (
  common
  // {
    pname = "wayline";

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

    doCheck = runTests;

    meta = {
      description = "Wayline server: search, places, routing and transit for Wayline map apps";
      homepage = "https://github.com/Bishop-V/Wayline";
      license = lib.licenses.gpl3Plus;
      mainProgram = "wayline";
      platforms = lib.platforms.linux;
    };
  }
  // (
    if runTests then
      {
        buildType = "debug";
        checkType = "debug";
        cargoTestFlags = [ "--workspace" ];
        # The outbound HTTP client loads the system's certificate authorities when it is
        # built, and the build sandbox has none, so the tests get nixpkgs' bundle.
        nativeCheckInputs = [ cacert ];
      }
    else
      {
        # The vendored sources are copied afresh for each build. Cargo would take their new times
        # for a change and build again every crate that has a build script, and all that use it.
        preBuild = ''
          find "$NIX_BUILD_TOP/$(stripHash "$cargoDeps")" -exec touch -h -d @1 {} +
          zstd -dc ${dependencies}/target.tar.zst | tar -xf -
        '';
        passthru = { inherit dependencies; };
      }
  )
)
