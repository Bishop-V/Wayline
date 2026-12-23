# A NixOS virtual machine that starts as a host the `wayline` command looked after in 0.3.0
# (`manageWithCli`, a host-side netlink fix for routing, routing and transit from the data
# release, an older basemap served as a fallback) and checks the move to this version through
# Nix: the switch, the settings file going back to Nix, routing and transit staying up, the way
# back to the 0.3.0 system, and a later version arriving with the flake. Run with
# `nix build .#checks.x86_64-linux.upgrade`.
{
  module,
  package,
  webApp,
}:
let
  # The 0.3.0 module, as hosts that are moving have it.
  release030 = builtins.fetchTarball {
    url = "https://github.com/Bishop-V/Wayline/archive/refs/tags/v0.3.0.tar.gz";
    sha256 = "18dx7jclamvkvvbqd9v1kx1830qjlj9zyxxd0dg5q9ak8i7mp6q6";
  };
  module030 = "${release030}/nix/module.nix";
  identity = {
    id = "maps.example.org";
    name = "Example Maps";
    coverage = [
      [
        [ 0 0 ]
        [ 1 0 ]
        [ 1 1 ]
        [ 0 1 ]
        [ 0 0 ]
      ]
    ];
  };
in
{
  name = "wayline-upgrade";

  nodes.machine =
    { lib, pkgs, ... }:
    let
      # Stands in for MOTIS: answers on its port from the transit folder.
      motis = pkgs.writeShellScript "motis" ''
        exec ${pkgs.python3}/bin/python3 -m http.server 8097 --bind 127.0.0.1
      '';
      # What the host's configuration has whatever the version.
      common = {
        services.wayline = {
          enable = true;
          inherit package webApp;
          roles = [ "accounts" ];
          routing.enable = true;
          transit.enable = true;
          transit.motis = "${motis}";
          settings.server.identity = identity;
          settings.data.folder = "/var/lib/wayline-data";
          settings.web.fallback = [ "/srv/wayline-basemap" ];
        };
      };
      # The lines a 0.3.0 host added that 0.4.0's steps take out.
      only030 = {
        key = "wayline-0.3.0-host-lines";
        services.wayline.manageWithCli = true;
        services.wayline.settings.update.web = "north-america";
        systemd.services.wayline-routing.serviceConfig.RestrictAddressFamilies = [
          "AF_INET"
          "AF_INET6"
          "AF_UNIX"
          "AF_NETLINK"
        ];
      };
      # The same host on this version, from the flake.
      upgraded = {
        disabledModules = [
          module030
          { key = only030.key; }
        ];
        imports = [ module ];
      };
      # A later version arriving with a flake update: another package in the store.
      later = pkgs.symlinkJoin {
        name = "wayline-later";
        paths = [ package ];
        meta.mainProgram = "wayline";
      };
    in
    {
      imports = [
        module030
        common
        only030
      ];
      system.switch.enable = true;
      specialisation.upgraded.configuration = upgraded;
      specialisation.later.configuration = {
        imports = [ upgraded ];
        services.wayline.package = lib.mkForce later;
      };
      # Valhalla's settings for an empty graph, as the routing stage would write them.
      environment.etc."wayline-test/valhalla.json".source =
        pkgs.runCommand "valhalla.json" { nativeBuildInputs = [ pkgs.valhalla ]; }
          ''
            valhalla_build_config \
              --mjolnir-tile-dir /var/lib/wayline-data/current/routing/tiles \
              --mjolnir-tile-extract /var/lib/wayline-data/current/routing/tiles.tar \
              --httpd-service-listen tcp://127.0.0.1:8002 > "$out"
          '';
    };

  testScript = ''
    def serving(name):
        machine.wait_for_unit("wayline.service")
        machine.wait_until_succeeds("curl --fail -s http://127.0.0.1:8100/readyz")
        machine.wait_until_succeeds("curl --fail -s http://127.0.0.1:8002/status")
        machine.wait_until_succeeds("curl --fail -s http://127.0.0.1:8097/")
        machine.succeed("systemctl is-active wayline-routing wayline-transit")
        print(f"{name}: wayline, routing and transit answer")

    # 0.3.0 as a host has it after its first sync: the CLI's release in /opt/wayline, an
    # ordinary settings file, and a data release that routing and transit serve.
    machine.wait_for_unit("multi-user.target")
    machine.succeed("install -d -m 0755 /srv/wayline-basemap /var/lib/wayline-data/current/routing/tiles /var/lib/wayline-data/current/transit")
    machine.succeed("install -m 0644 /etc/wayline-test/valhalla.json /var/lib/wayline-data/current/routing/valhalla.json")
    machine.succeed("touch /var/lib/wayline-data/current/transit/config.yml && chmod a+r /var/lib/wayline-data/current/transit/config.yml")
    machine.succeed("systemctl start wayline-routing wayline-transit")
    serving("0.3.0")
    machine.succeed("systemctl show -p ExecStart wayline | grep -q /opt/wayline/current/wayline")
    machine.succeed("test -f /etc/wayline/wayline.toml && test ! -L /etc/wayline/wayline.toml")
    machine.succeed("grep -q 'folder = \"/opt/wayline\"' /etc/wayline/wayline.toml")
    # An edit made on the host, which the steps say to carry into the configuration first.
    machine.succeed("echo '# edited on the host' >> /etc/wayline/wayline.toml")

    # The switch to this version.
    machine.succeed("/run/booted-system/specialisation/upgraded/bin/switch-to-configuration test")
    machine.succeed("readlink /etc/wayline/wayline.toml | grep -q '^/etc/static/wayline/wayline.toml$'")
    machine.fail("grep -q 'edited on the host' /etc/wayline/wayline.toml")
    machine.fail("grep -q '/opt/wayline' /etc/wayline/wayline.toml")
    machine.succeed("grep -q 'edited on the host' /etc/wayline/wayline.toml.before-nix")
    machine.succeed("grep -q '/srv/wayline-basemap' /etc/wayline/wayline.toml")
    machine.succeed("systemctl show -p ExecStart wayline | grep -q 'path=/nix/store/'")
    machine.succeed("systemctl show -p RestrictAddressFamilies wayline-routing | grep -q AF_NETLINK")
    machine.fail("systemctl show -p RestrictAddressFamilies wayline | grep -q AF_NETLINK")
    serving("this version")
    said = machine.fail("wayline update 2>&1")
    assert "installed by Nix" in said, said
    machine.succeed("wayline check")

    # Back to the 0.3.0 system: the CLI's release and an ordinary settings file again.
    machine.succeed("/run/booted-system/bin/switch-to-configuration test")
    machine.succeed("test -f /etc/wayline/wayline.toml && test ! -L /etc/wayline/wayline.toml")
    machine.succeed("systemctl show -p ExecStart wayline | grep -q /opt/wayline/current/wayline")
    serving("back on 0.3.0")

    # Forward again, then a later version from the flake: the server runs the new package.
    machine.succeed("/run/booted-system/specialisation/upgraded/bin/switch-to-configuration test")
    serving("this version again")
    before = machine.succeed("systemctl show -p ExecStart --value wayline")
    machine.succeed("/run/booted-system/specialisation/later/bin/switch-to-configuration test")
    serving("the later version")
    after = machine.succeed("systemctl show -p ExecStart --value wayline")
    assert "wayline-later" in after and "wayline-later" not in before, (before, after)
  '';
}
