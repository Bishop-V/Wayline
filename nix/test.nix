# NixOS virtual machines that run the module with its defaults plus a test identity and the
# web app, and check that the server starts and answers, that a host the `wayline` command used
# to look after goes back to Nix, and that the routing service runs under its sandbox. Run with `nix flake check` or
# `nix build .#checks.x86_64-linux.nixos`.
{
  module,
  package,
  webApp,
}:
let
  identity = {
    id = "maps.example.org";
    name = "Example Maps";
    coverage = [
      [
        [
          0
          0
        ]
        [
          1
          0
        ]
        [
          1
          1
        ]
        [
          0
          1
        ]
        [
          0
          0
        ]
      ]
    ];
  };
in
{
  name = "wayline";

  nodes.machine = {
    imports = [ module ];
    services.wayline = {
      enable = true;
      inherit package webApp;
      roles = [ "accounts" ];
      settings.server.identity = identity;
    };
  };

  nodes.data =
    { pkgs, ... }:
    {
      imports = [ module ];
      services.wayline = {
        enable = true;
        inherit package webApp;
        routing.enable = true;
        transit.enable = true;
        transit.motis = "/run/motis/motis";
        settings.server.identity = identity;
        settings.data.folder = "/var/lib/wayline-data";
      };
      # Valhalla's settings for an empty graph, as the routing stage would write them, so the
      # test can start `wayline-routing` without building one.
      environment.etc."wayline-test/valhalla.json".source =
        pkgs.runCommand "valhalla.json" { nativeBuildInputs = [ pkgs.valhalla ]; }
          ''
            valhalla_build_config \
              --mjolnir-tile-dir /var/lib/wayline-data/current/routing/tiles \
              --mjolnir-tile-extract /var/lib/wayline-data/current/routing/tiles.tar \
              --httpd-service-listen tcp://127.0.0.1:8002 > "$out"
          '';
    };

  # A host that follows its flake input. The update and build steps, which need the network,
  # are stood in for: the "new version" is whichever specialisation the test names.
  nodes.follower =
    { lib, pkgs, ... }:
    let
      # A version whose server stops as soon as it starts, though its settings check passes.
      broken = pkgs.writeShellScriptBin "wayline" ''
        [ "$1" = serve ] && exit 1
        exec ${lib.getExe package} "$@"
      '';
      later = pkgs.symlinkJoin {
        name = "wayline-later";
        paths = [ package ];
        meta.mainProgram = "wayline";
      };
    in
    {
      imports = [ module ];
      system.switch.enable = true;
      services.wayline = {
        enable = true;
        # Above the module's own default, below the specialisations' plain settings.
        package = lib.mkOverride 900 package;
        roles = [ "accounts" ];
        settings.server.identity = identity;
        follow = {
          enable = true;
          readySeconds = 30;
          updateCommand = ''cp /var/lib/wayline-test-lock "$dir/flake.lock"'';
          buildCommand = "readlink -f /var/lib/wayline-test-next";
        };
      };
      specialisation.later.configuration.services.wayline.package = later;
      specialisation.broken.configuration.services.wayline.package = broken;
    };

  testScript = ''
    def offer(name):
        follower.succeed(f"echo {name} > /var/lib/wayline-test-lock")
        follower.succeed(f"ln -sfn /run/booted-system/specialisation/{name} /var/lib/wayline-test-next")

    def program():
        return follower.succeed("systemctl show -p ExecStart --value wayline")

    follower.wait_for_unit("wayline.service")
    follower.wait_until_succeeds("curl --fail -s http://127.0.0.1:8100/readyz")
    follower.succeed("systemctl is-active wayline-follow.timer")
    follower.succeed("mkdir -p /etc/nixos && touch /etc/nixos/flake.nix && echo old > /etc/nixos/flake.lock")

    # A good version is switched to and kept, with the accounts database copied first.
    offer("later")
    follower.succeed("systemctl start wayline-follow")
    assert "wayline-later" in program(), program()
    follower.succeed("grep -q later /etc/nixos/flake.lock")
    follower.succeed("test -s /var/lib/wayline-follow/accounts.db.before")
    follower.succeed("curl --fail -s http://127.0.0.1:8100/readyz")

    # One that doesn't answer is rolled back, and the lock with it.
    offer("broken")
    follower.fail("systemctl start wayline-follow")
    assert "wayline-later" in program(), program()
    follower.succeed("grep -q later /etc/nixos/flake.lock")
    follower.succeed("curl --fail -s http://127.0.0.1:8100/readyz")
    follower.succeed("systemctl is-failed wayline-follow")
    follower.succeed("journalctl -u wayline-follow | grep -q 'FAILED: rolled back; the version from before is serving again'")

    # The same broken version isn't switched to again.
    offer("broken")
    follower.fail("systemctl start wayline-follow")
    follower.succeed("journalctl -u wayline-follow | grep -q \"isn't tried again\"")
    assert "wayline-later" in program(), program()

    machine.wait_for_unit("wayline.service")
    machine.wait_for_open_port(8100)
    machine.succeed("curl --fail -s http://127.0.0.1:8100/healthz")
    machine.succeed("curl --fail -s http://127.0.0.1:8100/readyz")
    # The accounts database lands in the service's own folder, the only place it can write.
    machine.succeed("test -s /var/lib/wayline/.data/accounts.db")
    known = machine.succeed("curl --fail -s http://127.0.0.1:8100/.well-known/wayline-server")
    assert "maps.example.org" in known, known
    machine.succeed("curl --fail -s http://127.0.0.1:8101/metrics | grep -q wayline_")
    machine.succeed("wayline check --config /etc/wayline/wayline.toml")
    page = machine.succeed("curl --fail -s http://127.0.0.1:8100/")
    assert "<title>Wayline" in page, page
    machine.succeed("wayline-build --version")

    # Nix owns the program, so `wayline update` changes nothing and says how to update.
    said = machine.fail("wayline update 2>&1")
    assert "installed by Nix" in said, said
    machine.succeed("systemctl show -p ExecStart wayline | grep -q /nix/store/")

    # A host the `wayline` command looked after (0.3.0's manageWithCli) has an ordinary settings
    # file. The next switch (here, running the system's activation again) moves it aside, Nix's
    # link takes its place, and the server goes on.
    machine.succeed("cp --remove-destination /etc/static/wayline/wayline.toml /etc/wayline/wayline.toml")
    machine.succeed("echo '# edited on the host' >> /etc/wayline/wayline.toml")
    machine.succeed("test -f /etc/wayline/wayline.toml && test ! -L /etc/wayline/wayline.toml")
    machine.succeed("/run/current-system/activate")
    machine.succeed("test -L /etc/wayline/wayline.toml")
    machine.fail("grep -q 'edited on the host' /etc/wayline/wayline.toml")
    machine.succeed("grep -q 'edited on the host' /etc/wayline/wayline.toml.before-nix")
    machine.succeed("systemctl restart wayline")
    machine.wait_for_unit("wayline.service")
    machine.wait_until_succeeds("curl --fail -s http://127.0.0.1:8100/readyz")
    machine.succeed("wayline check")

    # Routing and transit wait for the data a sync builds, which then restarts them.
    data.wait_for_unit("wayline.service")
    data.succeed("grep -q 'wayline-routing' /etc/wayline/wayline.toml")
    data.succeed("grep -q 'wayline-transit' /etc/wayline/wayline.toml")
    data.fail("systemctl is-active wayline-routing")
    data.succeed("systemctl show -p ConditionResult wayline-transit | grep -q no")
    data.succeed("command -v valhalla_service")
    # With a graph in place, Valhalla starts under the service's own sandbox and answers.
    data.succeed("install -d -m 0755 /var/lib/wayline-data/current/routing/tiles")
    data.succeed("install -m 0644 /etc/wayline-test/valhalla.json /var/lib/wayline-data/current/routing/valhalla.json")
    data.succeed("systemctl start wayline-routing")
    data.wait_for_open_port(8002)
    status = data.succeed("curl --fail -s http://127.0.0.1:8002/status")
    assert "version" in status, status
    data.succeed("systemctl is-active wayline-routing")
  '';
}
