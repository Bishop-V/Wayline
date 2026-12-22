# services.wayline: runs a Wayline server as a locked-down systemd service, with its
# settings written from Nix and checked at build time, and an optional Caddy site in front.
#
#   services.wayline = {
#     enable = true;
#     settings.server.identity = {
#       id = "maps.example.org";
#       name = "Example Maps";
#       operator = "Example";
#       contact = "maps@example.org";
#     };
#     roles = [ "search" ];
#     webApp = pkgs.wayline-web;
#     caddy.virtualHost = "maps.example.org";
#   };
#
# `settings` takes every key of server/config/wayline.example.toml.
#
# With `manageWithCli = true`, Nix sets the host up once and the `wayline` command looks after
# it from then on: `wayline update` installs new releases into /opt/wayline, and the settings
# file /etc/wayline/wayline.toml belongs to the host, written from `settings` only when it
# doesn't exist yet.
{
  config,
  lib,
  pkgs,
  ...
}:

let
  cfg = config.services.wayline;
  toml = pkgs.formats.toml { };

  roleSettings = lib.genAttrs cfg.roles (_: {
    enabled = true;
  });
  cli = cfg.manageWithCli;
  programFolder = "/opt/wayline";
  # The web app's folder, when the module is given one; `settings.web.root` still wins. Managed
  # by the CLI, the server serves whatever release `current` points at.
  webSettings = lib.optionalAttrs (cfg.webApp != null) {
    web.root = if cli then "${programFolder}/current/web" else "${cfg.webApp}";
  };
  updateSettings = lib.optionalAttrs cli {
    update = {
      folder = programFolder;
      service = "wayline";
    };
  };
  dataFolder = cfg.settings.data.folder or "";
  # The routing and transit services serve the data release `wayline data sync` built, which
  # restarts them after each new one.
  serviceSettings = {
    data = lib.foldl' lib.recursiveUpdate { } [
      (lib.optionalAttrs cfg.routing.enable { routing.enabled = true; })
      (lib.optionalAttrs cfg.transit.enable {
        transit = {
          enabled = true;
          motis = cfg.transit.motis;
        };
      })
      {
        restart =
          lib.optional cfg.routing.enable "wayline-routing"
          ++ lib.optional cfg.transit.enable "wayline-transit";
      }
    ];
  };
  defaults = lib.foldl' lib.recursiveUpdate { modules = roleSettings; } [
    webSettings
    updateSettings
    (lib.optionalAttrs (cfg.routing.enable || cfg.transit.enable) serviceSettings)
  ];

  # The lockdown the data services share: they only read the data folder.
  dataServiceConfig = {
    Restart = "on-failure";
    DynamicUser = true;
    NoNewPrivileges = true;
    ProtectSystem = "strict";
    ProtectHome = true;
    PrivateTmp = true;
    PrivateDevices = true;
    ProtectKernelTunables = true;
    ProtectKernelModules = true;
    ProtectControlGroups = true;
    RestrictNamespaces = true;
    RestrictSUIDSGID = true;
    LockPersonality = true;
    RestrictAddressFamilies = [
      "AF_INET"
      "AF_INET6"
      "AF_UNIX"
    ];
  };
  settings = lib.recursiveUpdate defaults cfg.settings;

  # The release the host starts with, laid out as `wayline update` lays out the ones it
  # installs, until the first update replaces it.
  firstRelease = pkgs.runCommand "wayline-first-release" { } (
    ''
      mkdir -p "$out"
      ln -s ${lib.getExe cfg.package} "$out/wayline"
      echo ${lib.escapeShellArg (cfg.package.version or "0.0.0")} > "$out/VERSION"
    ''
    + lib.optionalString (cfg.webApp != null) ''
      ln -s ${cfg.webApp} "$out/web"
    ''
  );

  # `wayline` on the PATH: the release in use, so every command matches the running server.
  wrapper = pkgs.writeShellScriptBin "wayline" ''
    if [ -x ${programFolder}/current/wayline ]; then
      exec ${programFolder}/current/wayline "$@"
    fi
    exec ${lib.getExe cfg.package} "$@"
  '';

  # The settings file, checked by the same `wayline check` the server runs at start, so a
  # wrong key or value fails the build rather than the service.
  configFile =
    pkgs.runCommand "wayline.toml"
      {
        nativeBuildInputs = [ cfg.package ];
        unchecked = toml.generate "wayline-unchecked.toml" settings;
      }
      ''
        wayline check --config "$unchecked"
        cp "$unchecked" "$out"
      '';

  listen = cfg.settings.server.listen or "127.0.0.1:8100";
  # `listen` is an address and port, like "127.0.0.1:8100" or "[::]:8100".
  listenPortText = lib.last (lib.splitString ":" listen);
  listenHasPort = builtins.match "[0-9]+" listenPortText != null;
  listenPort = lib.toInt listenPortText;
in
{
  options.services.wayline = {
    enable = lib.mkEnableOption "the Wayline server";

    package = lib.mkOption {
      type = lib.types.package;
      description = "The package that provides the `wayline` program.";
    };

    webApp = lib.mkOption {
      type = lib.types.nullOr lib.types.package;
      default = null;
      example = lib.literalExpression ''pkgs.wayline-web.override { basemap = "north-america"; }'';
      description = ''
        The built web app for the server to serve beside the API, such as the flake's
        `wayline-web` package. It sets `settings.web.root`. Null serves only the API.
      '';
    };

    settings = lib.mkOption {
      type = toml.type;
      default = { };
      example = lib.literalExpression ''
        {
          server.identity = {
            id = "maps.example.org";
            name = "Example Maps";
            coverage = [ [ [ -1.5 50.2 ] [ -1.2 50.2 ] [ -1.2 50.5 ] [ -1.5 50.5 ] [ -1.5 50.2 ] ] ];
          };
          modules.search.http.timeout_ms = 3000;
        }
      '';
      description = ''
        Settings written to the server's TOML file, in the same form as
        `server/config/wayline.example.toml`. Values left out keep their defaults. The file
        is checked with `wayline check` when the system is built.
      '';
    };

    roles = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ ];
      example = [
        "search"
        "routing"
      ];
      description = ''
        The modules this host runs. Each name switches on `modules.<name>`, the same as
        setting `modules.<name>.enabled = true`. Other settings for a module still go in
        `settings.modules.<name>`.
      '';
    };

    logLevel = lib.mkOption {
      type = lib.types.str;
      default = "info";
      example = "wayline_server=debug,info";
      description = "The value of WAYLINE_LOG: a log level, or a filter by crate.";
    };

    readWritePaths = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ ];
      example = [ "/srv/wayline" ];
      description = ''
        Folders outside /var/lib/wayline that the server may write to. The service sees the
        rest of the system as read-only, so a database kept elsewhere needs its folder here.
      '';
    };

    memoryMax = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      example = "1G";
      description = "The most memory the service may use (systemd MemoryMax). Null means no limit.";
    };

    openFirewall = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = ''
        Open the API's listen port in the firewall. Leave this off when Caddy runs on the same
        host, which is the usual setup. The metrics port is never opened.
      '';
    };

    manageWithCli = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = ''
        Set the host up once and leave the rest to the `wayline` command. The server runs the
        release in /opt/wayline/current, which `wayline update` replaces (the package is the
        first one); /etc/wayline/wayline.toml is written from `settings` only when it is
        missing, and is then the host's to edit; `wayline` on the PATH is the release in use;
        and `tools` are on the PATH for `wayline data sync`. Later versions then arrive with
        `sudo wayline update`, with no change here.
      '';
    };

    routing.enable = lib.mkEnableOption ''
      the `wayline-routing` service: Valhalla's `valhalla_service`, serving the road graph that
      `wayline data sync` builds into `data.folder` (its `routing` stage, switched on with this).
      It starts once a sync has built the graph, and data sync restarts it after each new release
    '';

    transit.enable = lib.mkEnableOption ''
      the `wayline-transit` service: `motis server`, serving the transit data that
      `wayline data sync` builds into `data.folder` (its `transit` stage, switched on with this).
      It starts once a sync has built the data, and data sync restarts it after each new release
    '';

    transit.motis = lib.mkOption {
      type = lib.types.str;
      default = "";
      example = "/srv/motis/motis";
      description = ''
        The full path of the `motis` program, which nixpkgs doesn't package. Both the service
        and the `transit` stage of `wayline data sync` run it.
      '';
    };

    tools = lib.mkOption {
      type = lib.types.listOf lib.types.package;
      default = [ pkgs.pmtiles ];
      defaultText = lib.literalExpression "[ pkgs.pmtiles ]";
      description = ''
        Programs on the PATH for the `wayline` command, such as `pmtiles` for the basemap
        stage of `wayline data sync`.
      '';
    };

    caddy.virtualHost = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      example = "maps.example.org";
      description = ''
        A domain for Caddy to serve the API on over HTTPS. Caddy is switched on, gets the
        certificate itself and passes requests to the server. Metrics are not passed on.
        Null leaves Caddy alone, so another proxy can be used.
      '';
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = !(cfg.routing.enable || cfg.transit.enable) || dataFolder != "";
        message = "services.wayline.routing and services.wayline.transit serve data from settings.data.folder, which isn't set.";
      }
      {
        assertion = !cfg.transit.enable || lib.hasPrefix "/" cfg.transit.motis;
        message = "services.wayline.transit.motis must be the full path of the motis program.";
      }
      {
        assertion = listenHasPort;
        message = "services.wayline.settings.server.listen must be an address and port, like \"127.0.0.1:8100\"; got \"${listen}\".";
      }
    ];

    services.wayline.package = lib.mkDefault pkgs.wayline;

    environment.systemPackages =
      [ cfg.package ]
      ++ lib.optional cli (lib.hiPrio wrapper)
      ++ cfg.tools
      ++ lib.optional cfg.routing.enable pkgs.valhalla;
    environment.etc = lib.mkIf (!cli) { "wayline/wayline.toml".source = configFile; };

    # Managed by the CLI: /opt/wayline/current starts as the package, and the settings file is
    # written once. This runs on every boot and switch, also when a host moves over from Nix
    # managing it, and leaves what the CLI or the host's admin already put there alone: only a
    # missing file or a settings link into the Nix store is replaced.
    system.activationScripts.wayline = lib.mkIf cli {
      deps = [ "etc" ];
      text = ''
        mkdir -p ${programFolder}/releases /etc/wayline
        if [ ! -e ${programFolder}/current ] && [ ! -L ${programFolder}/current ]; then
          ln -s ${firstRelease} ${programFolder}/current
        fi
        settings=/etc/wayline/wayline.toml
        case "$(readlink "$settings" 2>/dev/null)" in
          /etc/static/* | /nix/store/*) rm -f "$settings" ;;
        esac
        if [ ! -e "$settings" ]; then
          install -m 0644 ${configFile} "$settings"
        fi
      '';
    };
    # Keeps the first release in the system, so it isn't collected while `current` may point at it.
    system.extraDependencies = lib.mkIf cli [ firstRelease ];

    systemd.services.wayline = {
      description = "Wayline server";
      wantedBy = [ "multi-user.target" ];
      wants = [ "network-online.target" ];
      after = [ "network-online.target" ];
      restartTriggers = lib.optional (!cli) configFile;
      environment.WAYLINE_LOG = cfg.logLevel;

      serviceConfig = {
        ExecStart =
          if cli then
            "${programFolder}/current/wayline serve --config /etc/wayline/wayline.toml"
          else
            "${lib.getExe cfg.package} serve --config /etc/wayline/wayline.toml";
        # `systemctl reload wayline` loads the newest data release without a restart.
        ExecReload = "${pkgs.coreutils}/bin/kill -HUP $MAINPID";
        Restart = "on-failure";
        DynamicUser = true;
        # The server's own writable folder, /var/lib/wayline, kept across restarts: the accounts
        # database goes here. Relative paths in the settings, such as the accounts module's
        # default `.data/accounts.db`, are read from it too.
        StateDirectory = "wayline";
        StateDirectoryMode = "0700";
        WorkingDirectory = "/var/lib/wayline";
        ReadWritePaths = cfg.readWritePaths;
        NoNewPrivileges = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        PrivateTmp = true;
        PrivateDevices = true;
        ProtectKernelTunables = true;
        ProtectKernelModules = true;
        ProtectKernelLogs = true;
        ProtectControlGroups = true;
        ProtectClock = true;
        ProtectHostname = true;
        ProtectProc = "invisible";
        RestrictNamespaces = true;
        RestrictRealtime = true;
        RestrictSUIDSGID = true;
        LockPersonality = true;
        MemoryDenyWriteExecute = true;
        RestrictAddressFamilies = [
          "AF_INET"
          "AF_INET6"
          "AF_UNIX"
        ];
        SystemCallArchitectures = "native";
        SystemCallFilter = [
          "@system-service"
          "~@privileged"
        ];
        CapabilityBoundingSet = "";
        UMask = "0077";
      }
      // lib.optionalAttrs (cfg.memoryMax != null) { MemoryMax = cfg.memoryMax; };
    };

    systemd.services.wayline-routing = lib.mkIf cfg.routing.enable {
      description = "Valhalla, serving Wayline's road graph";
      wantedBy = [ "multi-user.target" ];
      after = [ "network.target" ];
      unitConfig.ConditionPathExists = "${dataFolder}/current/routing/valhalla.json";
      serviceConfig = dataServiceConfig // {
        ExecStart = "${pkgs.valhalla}/bin/valhalla_service ${dataFolder}/current/routing/valhalla.json 1";
      };
    };

    systemd.services.wayline-transit = lib.mkIf cfg.transit.enable {
      description = "MOTIS, serving Wayline's transit data";
      wantedBy = [ "multi-user.target" ];
      after = [ "network.target" ];
      unitConfig.ConditionPathExists = "${dataFolder}/current/transit/config.yml";
      serviceConfig = dataServiceConfig // {
        ExecStart = "${cfg.transit.motis} server";
        WorkingDirectory = "${dataFolder}/current/transit";
      };
    };

    networking.firewall.allowedTCPPorts = lib.mkIf cfg.openFirewall [ listenPort ];

    services.caddy = lib.mkIf (cfg.caddy.virtualHost != null) {
      enable = true;
      virtualHosts.${cfg.caddy.virtualHost}.extraConfig = ''
        encode zstd gzip
        reverse_proxy ${listen}
      '';
    };
  };
}
