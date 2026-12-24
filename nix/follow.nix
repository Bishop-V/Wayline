# services.wayline.follow: a server that follows its Wayline flake input by itself. A timer
# updates the input in the system's flake, builds, switches, runs a data sync and checks
# /readyz, and goes back to the system from before when that fails. Off by default.
{
  config,
  lib,
  pkgs,
  ...
}:

let
  cfg = config.services.wayline;
  follow = cfg.follow;

  # The settings the server runs with, as far as this needs them.
  dataFolder = cfg.settings.data.folder or "";
  accounts = (lib.elem "accounts" cfg.roles) || (cfg.settings.modules.accounts.enabled or false);
  databaseSetting = cfg.settings.modules.accounts.database or ".data/accounts.db";
  database =
    if lib.hasPrefix "/" databaseSetting then
      databaseSetting
    else
      "/var/lib/wayline/${databaseSetting}";
  listen = cfg.settings.server.listen or "127.0.0.1:8100";
  # An address that means "every address" is asked on this host.
  ready = "http://${
    builtins.replaceStrings [ "0.0.0.0:" "[::]:" ] [ "127.0.0.1:" "[::1]:" ] listen
  }/readyz";

  script = pkgs.writeShellApplication {
    name = "wayline-follow";
    # The trap calls `restore_lock`, which shellcheck takes for never called.
    excludeShellChecks = [ "SC2329" ];
    runtimeInputs = [
      config.nix.package
      config.system.build.nixos-rebuild
      config.systemd.package
      pkgs.coreutils
      pkgs.curl
      pkgs.gitMinimal
      pkgs.sqlite
    ]
    ++ cfg.tools
    ++ lib.optional cfg.routing.enable pkgs.valhalla;
    text = ''
      flake=${lib.escapeShellArg follow.flake}
      dir=''${flake%%#*}
      data=${lib.escapeShellArg dataFolder}
      database=${lib.escapeShellArg (lib.optionalString accounts database)}
      state=/var/lib/wayline-follow
      cd "$state"

      say() { echo "wayline-follow: $*"; }

      [ -f "$dir/flake.nix" ] || {
        say "$dir has no flake.nix. services.wayline.follow needs the system's flake on this server."
        exit 1
      }

      cp "$dir/flake.lock" flake.lock.before
      ${follow.updateCommand}
      if cmp -s flake.lock.before "$dir/flake.lock"; then
        say "no new version"
        exit 0
      fi
      # Until the new system is kept, any way out puts the old lock back.
      restore_lock() { cp flake.lock.before "$dir/flake.lock"; }
      trap restore_lock EXIT

      say "building the new version"
      new=$(${follow.buildCommand})
      previous=$(readlink -f /run/current-system)
      if [ "$new" = "$previous" ]; then
        trap - EXIT
        say "the new input builds the system already running"
        exit 0
      fi
      if [ -f failed ] && [ "$(cat failed)" = "$new" ]; then
        say "FAILED: $new was rolled back before and isn't tried again. A newer version is, or delete $state/failed."
        exit 1
      fi

      # A newer server may upgrade the accounts database when it starts, which the older one
      # then can't open.
      schema=""
      if [ -n "$database" ] && [ -f "$database" ]; then
        schema=$(sqlite3 "$database" 'PRAGMA user_version')
        sqlite3 "$database" ".timeout 10000" ".backup 'accounts.db.before'"
        say "copied the accounts database to $state/accounts.db.before"
      fi
      release=""
      if [ -n "$data" ] && [ -L "$data/current" ]; then
        release=$(readlink "$data/current")
      fi

      activate() {
        nix-env --profile /nix/var/nix/profiles/system --set "$1" || return 1
        "$1/bin/switch-to-configuration" switch \
          || say "switching to $1 reported a failed unit"
      }

      healthy() {
        for _ in $(seq ${toString follow.readySeconds}); do
          curl --fail --silent --max-time 5 --output /dev/null ${lib.escapeShellArg ready} && return 0
          sleep 1
        done
        return 1
      }

      update() {
        activate "$new" || return 1
        # Rebuilds only what the new version changed; one with no new data publishes nothing.
        if [ -n "$release" ]; then
          say "running wayline data sync"
          /run/current-system/sw/bin/wayline data sync --config /etc/wayline/wayline.toml || return 1
        fi
        systemctl reset-failed wayline.service || true
        systemctl start wayline.service || return 1
        healthy
      }

      if update; then
        trap - EXIT
        rm -f failed
        say "now running $new"
        exit 0
      fi

      say "the new version failed; going back to $previous"
      echo "$new" > failed
      systemctl stop wayline.service
      if [ -n "$schema" ] && [ "$(sqlite3 "$database" 'PRAGMA user_version')" != "$schema" ]; then
        # Written in place, so the file keeps its owner. Changes made since the switch are lost.
        rm -f "$database-wal" "$database-shm"
        cat accounts.db.before > "$database"
        say "put the accounts database back as it was before the switch"
      fi
      if [ -n "$release" ] && [ "$(readlink "$data/current")" != "$release" ]; then
        if [ -d "$data/$release" ]; then
          ln -sfn "$release" "$data/current.follow"
          mv -T "$data/current.follow" "$data/current"
          say "pointed the data back at $release"
        else
          say "the data release from before, $release, is gone; keep data.keep_releases at 2 or more"
        fi
      fi
      activate "$previous" || say "couldn't make $previous the system to boot"
      systemctl reset-failed wayline.service || true
      systemctl restart wayline.service
      for unit in wayline-routing wayline-transit; do
        systemctl try-restart "$unit.service" || true
      done
      if healthy; then
        say "FAILED: rolled back; the version from before is serving again"
      else
        say "FAILED: rolled back, but the server still doesn't answer ${ready}"
      fi
      exit 1
    '';
  };
in
{
  options.services.wayline.follow = {
    enable = lib.mkEnableOption ''
      updates that follow the Wayline flake input: a timer updates it, builds, switches, runs
      `wayline data sync` and rolls back when `/readyz` then fails. The system's flake must be
      on this server
    '';

    flake = lib.mkOption {
      type = lib.types.str;
      default = "/etc/nixos";
      example = "/srv/config#maps";
      description = ''
        The folder of the system's flake on this server, with `#name` when its configuration
        isn't named after the host. Its `flake.lock` is rewritten by each update.
      '';
    };

    input = lib.mkOption {
      type = lib.types.str;
      default = "wayline";
      description = "The name of the Wayline input in that flake.";
    };

    dates = lib.mkOption {
      type = lib.types.str;
      default = "hourly";
      example = "04:00";
      description = "When to look for a new version, as a systemd calendar event.";
    };

    readySeconds = lib.mkOption {
      type = lib.types.ints.positive;
      default = 300;
      description = "How long the new version has to answer `/readyz` before it is rolled back.";
    };

    # The two steps that need the network, apart so the module's test can stand in for them.
    updateCommand = lib.mkOption {
      type = lib.types.str;
      internal = true;
      default = ''nix --extra-experimental-features "nix-command flakes" flake update ${lib.escapeShellArg follow.input} --flake "$dir"'';
    };
    buildCommand = lib.mkOption {
      type = lib.types.str;
      internal = true;
      default = ''nixos-rebuild build --flake "$flake" >&2 && readlink -f result'';
    };
  };

  config = lib.mkIf (cfg.enable && follow.enable) {
    systemd.services.wayline-follow = {
      description = "Update Wayline from its flake input";
      wants = [ "network-online.target" ];
      after = [ "network-online.target" ];
      # The switch this service makes must not stop it part way.
      restartIfChanged = false;
      unitConfig.X-StopOnRemoval = false;
      serviceConfig = {
        Type = "oneshot";
        ExecStart = lib.getExe script;
        StateDirectory = "wayline-follow";
        StateDirectoryMode = "0700";
        UMask = "0022";
      };
      environment.HOME = "/root";
    };

    systemd.timers.wayline-follow = {
      wantedBy = [ "timers.target" ];
      timerConfig = {
        OnCalendar = follow.dates;
        RandomizedDelaySec = "10min";
        Persistent = true;
      };
    };
  };
}
