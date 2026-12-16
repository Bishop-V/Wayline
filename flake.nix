{
  description = "Wayline: the wayline server as a Nix package and a NixOS module";

  inputs = {
    # The nixos-unstable channel. flake.lock pins the exact release, and
    # `nix flake update` moves it on.
    nixpkgs.url = "https://channels.nixos.org/nixos-unstable/nixexprs.tar.xz";
  };

  outputs =
    { self, nixpkgs }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      forAllSystems =
        f:
        nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forAllSystems (pkgs: rec {
        wayline = pkgs.callPackage ./nix/package.nix { };
        default = wayline;
      });

      nixosModules = rec {
        wayline = import ./nix/module.nix;
        default = wayline;
      };

      overlays.default = final: _prev: {
        wayline = self.packages.${final.stdenv.hostPlatform.system}.wayline;
      };

      checks = forAllSystems (pkgs: {
        wayline = self.packages.${pkgs.stdenv.hostPlatform.system}.wayline;
        nixos = pkgs.testers.runNixOSTest (
          import ./nix/test.nix {
            module = self.nixosModules.wayline;
            package = self.packages.${pkgs.stdenv.hostPlatform.system}.wayline;
          }
        );
      });

      formatter = forAllSystems (pkgs: pkgs.nixfmt-rfc-style);
    };
}
