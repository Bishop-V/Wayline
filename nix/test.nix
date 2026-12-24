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

  # A server and the machine that deploys it (services.wayline.follow). Finding and building
  # a new version need the network, so both are stood in for: the "new version" is whichever
  # of the server's specialisations the test names.
  nodes.server =
    { lib, pkgs, ... }:
    let
      keys = import "${pkgs.path}/nixos/tests/ssh-keys.nix" pkgs;
      # A version of the server that does `first` before serving.
      version =
        name: first:
        let
          program = pkgs.writeShellScriptBin "wayline" ''
            if [ "$1" = serve ]; then ${first}; fi
            exec ${lib.getExe package} "$@"
          '';
        in
        {
          services.wayline.package = program;
          services.wayline.revision = name;
        };
    in
    {
      imports = [ module ];
      system.switch.enable = true;
      # The test boots its kernel directly, so there is no boot loader to write.
      boot.loader.grub.enable = false;
      services.openssh.enable = true;
      users.users.root.openssh.authorizedKeys.keys = [ keys.snakeOilEd25519PublicKey ];
      services.wayline = {
        enable = true;
        # Above the module's own default, below the specialisations' plain settings.
        package = lib.mkOverride 900 package;
        roles = [ "accounts" ];
        settings.server.identity = identity;
      };
      specialisation.later.configuration = version "later" ":";
      specialisation.broken.configuration = version "broken" "exit 1";
      # Slow to start, which leaves time to pull the network cable.
      specialisation.slow.configuration = version "slow" "sleep 30";
    };

  nodes.deployer =
    { nodes, pkgs, ... }:
    {
      imports = [ module ];
      # What a build would have made, already here.
      virtualisation.additionalPaths = [
        nodes.server.system.build.toplevel
        nodes.server.system.build.waylineApply
      ];
      users.users.ops.isNormalUser = true;
      services.wayline.follow = {
        enable = true;
        flake = "/home/ops/config";
        configuration = "maps";
        host = "root@server";
        user = "ops";
        readySeconds = 60;
        latestCommand = "cat /home/ops/offered";
        buildCommand = "cat /home/ops/built";
      };
    };

  testScript =
    { nodes, ... }:
    let
      keys = "${nodes.deployer.nixpkgs.pkgs.path}/nixos/tests/ssh-keys.nix";
      privateKey = (import keys nodes.deployer.nixpkgs.pkgs).snakeOilEd25519PrivateKey;
      apply = nodes.server.system.build.waylineApply;
      system = name: nodes.server.specialisation.${name}.configuration.system.build.toplevel;
    in
    ''
      def offer(name, system):
          deployer.succeed(f"echo {name} > /home/ops/offered")
          deployer.succeed(f"printf '%s\\n' {system} ${apply} > /home/ops/built")

      def running():
          return server.succeed("cat /etc/wayline/revision 2>/dev/null || true").strip()

      def follow_log(text):
          deployer.succeed(f'journalctl -u wayline-follow | grep -qF "{text}"')

      server.wait_for_unit("wayline.service")
      server.wait_for_unit("sshd.service")
      server.wait_until_succeeds("curl --fail -s http://127.0.0.1:8100/readyz")
      deployer.wait_for_unit("multi-user.target")
      deployer.succeed("systemctl is-active wayline-follow.timer")
      deployer.succeed("install -d -o ops -m 700 /home/ops/.ssh /home/ops/config")
      deployer.succeed("install -o ops -m 600 ${privateKey} /home/ops/.ssh/id_ed25519")
      deployer.succeed("echo 'StrictHostKeyChecking accept-new' > /home/ops/.ssh/config && chown ops /home/ops/.ssh/config")

      # A good version is switched to and kept, with the accounts database copied first.
      offer("later", "${system "later"}")
      deployer.succeed("systemctl start wayline-follow")
      assert running() == "later", running()
      server.succeed("test -s /var/lib/wayline-follow/accounts.db.before")
      server.succeed("curl --fail -s http://127.0.0.1:8100/readyz")
      server.succeed("test \"$(readlink -f /nix/var/nix/profiles/system)\" = ${system "later"}")

      # A second run finds the server has it.
      deployer.succeed("systemctl start wayline-follow")
      follow_log("already has later")

      # One that doesn't answer is rolled back.
      offer("broken", "${system "broken"}")
      deployer.fail("systemctl start wayline-follow")
      assert running() == "later", running()
      server.succeed("curl --fail -s http://127.0.0.1:8100/readyz")
      server.succeed("journalctl -u wayline-follow-apply | grep -q 'FAILED: rolled back; the version from before is serving again'")

      # The same broken version isn't switched to again.
      deployer.fail("systemctl start wayline-follow")
      server.succeed("journalctl -u wayline-follow-apply | grep -q \"isn't tried again\"")
      assert running() == "later", running()

      # The connection goes part way through; the server finishes by itself.
      offer("slow", "${system "slow"}")
      deployer.succeed("systemctl start --no-block wayline-follow")
      server.wait_until_succeeds("systemctl show -p ActiveState --value wayline-follow-apply | grep -qx activating")
      deployer.block()
      server.wait_until_succeeds("systemctl is-active wayline-follow-apply", timeout=180)
      assert running() == "slow", running()
      server.succeed("curl --fail -s http://127.0.0.1:8100/readyz")
      deployer.unblock()
      deployer.wait_until_succeeds("systemctl show -p ActiveState --value wayline-follow | grep -qxE 'inactive|failed'", timeout=600)
      deployer.succeed("systemctl reset-failed; systemctl start wayline-follow")
      follow_log("already has slow")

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
