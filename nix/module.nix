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
# Nix installs the program, the web app and /etc/wayline/wayline.toml, so a new Wayline version
# comes with a flake update and a rebuild, which `follow` (follow.nix) can do from the
# machine that deploys the server.
# `wayline data sync` refreshes the map data.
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
  # The web app's folder, when the module is given one; `settings.web.root` still wins.
  webSettings = lib.optionalAttrs (cfg.webApp != null) { web.root = "${cfg.webApp}"; };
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
  imports = [
    ./follow.nix
    (lib.mkRemovedOptionModule [ "services" "wayline" "manageWithCli" ] ''
      Wayline on NixOS is updated through Nix: update the flake input that provides it and
      rebuild. Remove `manageWithCli` from the configuration; the next switch puts the program,
      the web app and /etc/wayline/wayline.toml back under Nix (an ordinary settings file left by
      the `wayline` command is kept beside it as wayline.toml.before-nix).
    '')
  ];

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
      default = lib.optionals ((cfg.settings.data.release_url or "") == "") [ pkgs.pmtiles ];
      defaultText = lib.literalExpression ''lib.optionals ((cfg.settings.data.release_url or "") == "") [ pkgs.pmtiles ]'';
      description = ''
        Programs on the PATH for the `wayline` command, such as `pmtiles` for the basemap
        stage of `wayline data sync`. Empty by default when `settings.data.release_url` is set,
        since remote sync downloads pre-built releases instead of building locally.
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

    environment.systemPackages = [
      cfg.package
    ]
    ++ cfg.tools
    ++ lib.optional cfg.routing.enable pkgs.valhalla
    # `wayline data sync` joins and cuts the areas with it.
    ++ lib.optional ((cfg.settings.data.areas or [ ]) != [ ]) pkgs.osmium-tool;
    environment.etc."wayline/wayline.toml".source = configFile;

    # A host the `wayline` command looked after (0.3.0's `manageWithCli`) has an ordinary
    # settings file where Nix puts its link. Moving it aside first lets Nix's link take its
    # place, and keeps the host's edits to compare.
    system.activationScripts.wayline-settings = ''
      settings=/etc/wayline/wayline.toml
      if [ -f "$settings" ] && [ ! -L "$settings" ]; then
        mv -f "$settings" "$settings.before-nix"
      fi
    '';
    system.activationScripts.etc = lib.mkIf (!(config.system.etc.overlay.enable or false)) {
      deps = [ "wayline-settings" ];
    };

    systemd.services.wayline = {
      description = "Wayline server";
      wantedBy = [ "multi-user.target" ];
      wants = [ "network-online.target" ];
      after = [ "network-online.target" ];
      restartTriggers = [ configFile ];
      environment.WAYLINE_LOG = cfg.logLevel;

      serviceConfig = {
        ExecStart = "${lib.getExe cfg.package} serve --config /etc/wayline/wayline.toml";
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
        # Valhalla reads the host's network interfaces when it starts, which takes a netlink socket.
        RestrictAddressFamilies = dataServiceConfig.RestrictAddressFamilies ++ [ "AF_NETLINK" ];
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
