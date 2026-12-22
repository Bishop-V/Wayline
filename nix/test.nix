# NixOS virtual machines that run the module with its defaults plus a test identity and the
# web app, once as Nix manages it and once handed to the `wayline` command, and check that the
# server starts and answers. Run with `nix flake check` or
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
  name = "wayline";

  nodes.machine = {
    imports = [ module ];
    services.wayline = {
      enable = true;
      inherit package webApp;
      roles = [ "accounts" ];
      settings.server.identity = identity;
    };
    # The same host after the one change that hands it to the CLI.
    specialisation.cli.configuration.services.wayline.manageWithCli = true;
  };

  nodes.cli = {
    imports = [ module ];
    services.wayline = {
      enable = true;
      inherit package webApp;
      manageWithCli = true;
      routing.enable = true;
      transit.enable = true;
      transit.motis = "/run/motis/motis";
      settings.server.identity = identity;
      settings.data.folder = "/var/lib/wayline-data";
    };
  };

  testScript = ''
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

    # Moving the host over: the settings link into the Nix store becomes an ordinary file
    # written from the settings, and the server runs from /opt/wayline/current.
    machine.succeed("test -L /etc/wayline/wayline.toml")
    machine.succeed("/run/current-system/specialisation/cli/bin/switch-to-configuration test")
    machine.succeed("test -f /etc/wayline/wayline.toml && test ! -L /etc/wayline/wayline.toml")
    machine.succeed("grep -q 'folder = \"/opt/wayline\"' /etc/wayline/wayline.toml")
    machine.succeed("grep -q 'maps.example.org' /etc/wayline/wayline.toml")
    machine.succeed("test -x /opt/wayline/current/wayline")
    machine.wait_until_succeeds("systemctl show -p ExecStart wayline | grep -q /opt/wayline/current/wayline")
    machine.wait_for_unit("wayline.service")
    machine.wait_until_succeeds("curl --fail -s http://127.0.0.1:8100/readyz")
    machine.succeed("wayline check")

    # Handed to the CLI: the server runs the release in /opt/wayline/current, which starts as
    # the package, and the settings file is the host's own.
    cli.wait_for_unit("wayline.service")
    cli.wait_for_open_port(8100)
    cli.succeed("curl --fail -s http://127.0.0.1:8100/readyz")
    cli.succeed("systemctl show -p ExecStart wayline | grep -q /opt/wayline/current/wayline")
    cli.succeed("test -x /opt/wayline/current/wayline && test -f /opt/wayline/current/VERSION")
    cli.succeed("test -f /etc/wayline/wayline.toml && test ! -L /etc/wayline/wayline.toml")
    cli.succeed("grep -q 'folder = \"/opt/wayline\"' /etc/wayline/wayline.toml")
    page = cli.succeed("curl --fail -s http://127.0.0.1:8100/")
    assert "<title>Wayline" in page, page
    # `wayline` on the PATH is the release in use, and reads the host's settings by default.
    cli.succeed("wayline check")
    version = cli.succeed("cat /opt/wayline/current/VERSION").strip()
    cli.succeed(f"wayline version | grep -qx 'wayline {version}'")
    cli.succeed("wayline-build --version")
    # Routing and transit wait for the data a sync builds, which then restarts them.
    cli.succeed("grep -q 'wayline-routing' /etc/wayline/wayline.toml")
    cli.succeed("grep -q 'wayline-transit' /etc/wayline/wayline.toml")
    cli.fail("systemctl is-active wayline-routing")
    cli.succeed("systemctl show -p ConditionResult wayline-transit | grep -q no")
    cli.succeed("command -v valhalla_service")
  '';
}
