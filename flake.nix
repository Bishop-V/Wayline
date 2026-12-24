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
      packages = forAllSystems (pkgs: rec {
        wayline = pkgs.callPackage ./nix/package.nix { };
        wayline-web = pkgs.callPackage ./nix/web.nix { };
        default = wayline;
      });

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
