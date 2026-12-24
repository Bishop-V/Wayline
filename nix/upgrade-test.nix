# A NixOS virtual machine that starts as a host on the last release, set up like Wayline's own
# server (routing and transit services serving a data release, accounts, an older basemap served
# as a fallback), and checks the move to this version through Nix with the steps in
# docs/migration.md: the switch, the settings file, routing and transit staying up, trips and
# live vehicles through the server's transit and live modules, the way back to the last
# release's system, and a later version arriving with the flake. Run with
# `nix build .#checks.x86_64-linux.upgrade`.
{
  module,
  package,
  webApp,
}:
let
  # The last release's module, as hosts that are moving have it.
  lastRelease = builtins.fetchTarball {
    url = "https://github.com/Bishop-V/Wayline/archive/refs/tags/v0.4.0.tar.gz";
    sha256 = "0gkmsb23dclgn74d6ii01733x6iml5yfzz5d53f2kl4m08ma9zsl";
  };
  lastModule = "${lastRelease}/nix/module.nix";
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
      # Stands in for MOTIS: its health check, and a recorded trip plan for any plan asked for.
      motisAnswers = pkgs.runCommand "motis-answers" { } ''
        mkdir -p "$out/api/v1" "$out/api/v6"
        echo '{}' > "$out/api/v1/health"
        cp ${../server/crates/wayline-transit/tests/fixtures/plan-cross-tz-denver-chicago.json} "$out/api/v6/plan"
      '';
      # Stands in for an agency's GTFS-Realtime feed; its log shows each time it is read.
      feeds = pkgs.runCommand "feeds" { } ''
        mkdir -p "$out"
        cp ${../server/crates/wayline-live/tests/fixtures/city.pb} "$out/city.pb"
      '';
      motis = pkgs.writeShellScript "motis" ''
        exec ${pkgs.python3}/bin/python3 -m http.server 8097 --bind 127.0.0.1 --directory ${motisAnswers}
      '';
      # The last release's server, built from its tag, as hosts that are moving run it.
      # Without its tests, which ran when it was released.
      lastPackage = (pkgs.callPackage "${lastRelease}/nix/package.nix" { }).overrideAttrs {
        doCheck = false;
      };
      # What the host's configuration has whatever the version.
      common = {
        services.wayline = {
          enable = true;
          # Above the module's own default, below a plain setting.
          package = lib.mkOverride 900 lastPackage;
          inherit webApp;
          roles = [ "accounts" ];
          routing.enable = true;
          transit.enable = true;
          transit.motis = "${motis}";
          settings.server.identity = identity;
          settings.data.folder = "/var/lib/wayline-data";
          settings.web.fallback = [ "/srv/wayline-basemap" ];
        };
      };
      # The same host on this version, from the flake, with the changes the migration guide
      # lists for it.
      upgraded = {
        disabledModules = [ lastModule ];
        imports = [ module ];
        services.wayline.package = package;
        services.wayline.roles = [
          "transit"
          "live"
        ];
        services.wayline.settings.modules.transit = {
          mode = "local";
          motis_url = "http://127.0.0.1:8097";
        };
        # Named after the timetable, as MOTIS names its stops, routes and trips.
        services.wayline.settings.modules.live.feeds.city = {
          name = "City Transit";
          website = "https://transit.example.org/open-data";
          vehicles = "http://127.0.0.1:8096/city.pb";
          alerts = "http://127.0.0.1:8096/city.pb";
        };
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
        lastModule
        common
      ];
      system.switch.enable = true;
      specialisation.upgraded.configuration = upgraded;
      specialisation.later.configuration = {
        imports = [ upgraded ];
        services.wayline.package = lib.mkForce later;
      };
      systemd.services.test-feed = {
        wantedBy = [ "multi-user.target" ];
        serviceConfig.ExecStart = "${pkgs.python3}/bin/python3 -m http.server 8096 --bind 127.0.0.1 --directory ${feeds}";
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
        machine.wait_until_succeeds("curl --fail -s http://127.0.0.1:8097/api/v1/health")
        machine.succeed("systemctl is-active wayline-routing wayline-transit")
        print(f"{name}: wayline, routing and transit answer")

    def trips():
        return machine.succeed(
            "curl -s -o /dev/stderr -w '%{http_code}' http://127.0.0.1:8100/api/wayline/v1/trips"
            " -H 'content-type: application/json'"
            " -d '{\"from\": [0.2, 0.2], \"to\": [0.8, 0.8]}' 2>/tmp/trips.json"
        )

    # The last release as the host has it after a sync: a data release that routing and transit
    # serve, and the web app asking MOTIS for trips itself.
    machine.wait_for_unit("multi-user.target")
    machine.succeed("install -d -m 0755 /srv/wayline-basemap /var/lib/wayline-data/current/routing/tiles /var/lib/wayline-data/current/transit")
    machine.succeed("install -m 0644 /etc/wayline-test/valhalla.json /var/lib/wayline-data/current/routing/valhalla.json")
    machine.succeed("touch /var/lib/wayline-data/current/transit/config.yml && chmod a+r /var/lib/wayline-data/current/transit/config.yml")
    machine.succeed("systemctl start wayline-routing wayline-transit")
    serving("the last release")
    machine.fail("grep -q 'modules.transit' /etc/wayline/wayline.toml")
    status = trips()
    assert status != "200", status
    # The accounts database, copied as the migration guide says before the switch.
    machine.succeed("test -f /var/lib/wayline/.data/accounts.db")
    machine.succeed("systemctl stop wayline")
    machine.succeed("cp -p /var/lib/wayline/.data/accounts.db /var/lib/wayline/.data/accounts.db.0.4.0")

    # The switch to this version, with the transit and live modules switched on.
    machine.succeed("/run/booted-system/specialisation/upgraded/bin/switch-to-configuration test")
    machine.succeed("systemctl start wayline")
    machine.succeed("readlink /etc/wayline/wayline.toml | grep -q '^/etc/static/wayline/wayline.toml$'")
    machine.succeed("grep -q 'motis_url = \"http://127.0.0.1:8097\"' /etc/wayline/wayline.toml")
    machine.succeed("grep -q '/srv/wayline-basemap' /etc/wayline/wayline.toml")
    serving("this version")
    status = trips()
    assert status == "200", status
    machine.succeed("grep -q '\"answered_by\":\"local\"' /tmp/trips.json")
    machine.succeed("grep -q '\"trips\"' /tmp/trips.json")
    # Live vehicles: the feed is read once someone asks for a view, and the answer names it.
    live = machine.succeed("curl --fail -s 'http://127.0.0.1:8100/api/wayline/v1/live/vehicles?bbox=-10,38,-9,39'")
    assert '"city"' in live, live
    machine.wait_until_succeeds("journalctl -u test-feed | grep -q 'GET /city.pb'")
    machine.succeed("curl --fail -s http://127.0.0.1:8100/api/wayline/v1/transit/alerts")
    machine.succeed("wayline check")
    said = machine.fail("wayline update 2>&1")
    assert "installed by Nix" in said, said

    # Back to the last release's system. It won't open the accounts database this version moved
    # on, until the copy from before the switch is back, as the migration guide says. So the
    # switch itself reports that wayline didn't start.
    machine.execute("/run/booted-system/bin/switch-to-configuration test")
    machine.fail("grep -q 'modules.transit' /etc/wayline/wayline.toml")
    machine.wait_until_succeeds("journalctl -u wayline | grep -q 'made by a newer wayline'")
    machine.succeed("systemctl stop wayline")
    machine.succeed("rm -f /var/lib/wayline/.data/accounts.db-wal /var/lib/wayline/.data/accounts.db-shm")
    machine.succeed("cp -p /var/lib/wayline/.data/accounts.db.0.4.0 /var/lib/wayline/.data/accounts.db")
    machine.succeed("systemctl reset-failed wayline")
    machine.succeed("systemctl start wayline")
    serving("back on the last release")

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
