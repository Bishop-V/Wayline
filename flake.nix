{
  description = "Wayline: the wayline server and its web app as Nix packages, and a NixOS module";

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
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forAllSystems (
        pkgs:
        let
          wayline = pkgs.callPackage ./nix/package.nix { };
          wayline-web = pkgs.callPackage ./nix/web.nix { };
          # The web app for each basemap in config/basemaps, such as `wayline-web-world`: the
          # same build as `wayline-web.override { basemap = "world"; }`, named so that the
          # binary cache workflow builds it.
          basemaps = map (nixpkgs.lib.removeSuffix ".json") (
            builtins.filter (nixpkgs.lib.hasSuffix ".json") (
              builtins.attrNames (builtins.readDir ./config/basemaps)
            )
          );
        in
        {
          inherit wayline wayline-web;
          default = wayline;
        }
        // nixpkgs.lib.listToAttrs (
          map (basemap: {
            name = "wayline-web-${basemap}";
            value = wayline-web.override { inherit basemap; };
          }) basemaps
        )
      );

      nixosModules = rec {
        wayline = {
          key = "github:Bishop-V/Wayline#nixosModules.wayline";
          imports = [ ./nix/module.nix ];
          # Lets `services.wayline.follow` see which version a server runs.
          services.wayline.revision = nixpkgs.lib.mkDefault (self.rev or null);
        };
        default = wayline;
      };

      overlays.default = final: _prev: {
        wayline = self.packages.${final.stdenv.hostPlatform.system}.wayline;
        wayline-web = self.packages.${final.stdenv.hostPlatform.system}.wayline-web;
      };

      checks = forAllSystems (pkgs: {
        wayline = self.packages.${pkgs.stdenv.hostPlatform.system}.wayline;
        wayline-web = self.packages.${pkgs.stdenv.hostPlatform.system}.wayline-web;
        # The server's tests, which a host's build leaves out.
        tests = pkgs.callPackage ./nix/package.nix { runTests = true; };
        nixos = pkgs.testers.runNixOSTest (
          import ./nix/test.nix {
            module = self.nixosModules.wayline;
            package = self.packages.${pkgs.stdenv.hostPlatform.system}.wayline;
            webApp = self.packages.${pkgs.stdenv.hostPlatform.system}.wayline-web;
          }
        );
        upgrade = pkgs.testers.runNixOSTest (
          import ./nix/upgrade-test.nix {
            module = self.nixosModules.wayline;
            package = self.packages.${pkgs.stdenv.hostPlatform.system}.wayline;
            webApp = self.packages.${pkgs.stdenv.hostPlatform.system}.wayline-web;
          }
        );
      });

      formatter = forAllSystems (pkgs: pkgs.nixfmt-rfc-style);
    };
}
