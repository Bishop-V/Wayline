# Updating a Wayline server from the machine that deploys it.
#
# `services.wayline.follow` goes on the deploying machine, which needn't run Wayline: a timer
# looks for a newer Wayline on the input's branch, builds the server's system from the last
# commit of its flake, copies it over SSH and starts `wayline-apply` there.
#
# `wayline-apply` is built from the server's own new configuration
# (`system.build.waylineApply`) and runs on the server as a unit of its own, so a lost
# connection can't leave the server half switched. It switches, runs `wayline data sync`,
# checks /readyz and goes back to the system from before when that fails.
{
  config,
  lib,
  pkgs,
  ...
}:

let
  cfg = config.services.wayline;
  follow = cfg.follow;

  # The server's settings, as far as `wayline-apply` needs them.
  dataFolder = cfg.settings.data.folder or "";
  accounts = (lib.elem "accounts" cfg.roles) || (cfg.settings.modules.accounts.enabled or false);
  databaseSetting = cfg.settings.modules.accounts.database or ".data/accounts.db";
  database =
    if lib.hasPrefix "/" databaseSetting then
      databaseSetting
    else
      "/var/lib/wayline/${databaseSetting}";
  listen = cfg.settings.server.listen or "127.0.0.1:8100";
  # An address that means "every address" is asked on the server itself.
  ready = "http://${
    builtins.replaceStrings [ "0.0.0.0:" "[::]:" ] [ "127.0.0.1:" "[::1]:" ] listen
  }/readyz";

  # Runs on the server, as root: `wayline-apply NEW-SYSTEM READY-SECONDS`.
  apply = pkgs.writeShellApplication {
    name = "wayline-apply";
    runtimeInputs = [
      config.nix.package
      config.systemd.package
      pkgs.coreutils
      pkgs.curl
      pkgs.sqlite
    ];
    text = ''
      new=$1
      wait_seconds=$2
      data=${lib.escapeShellArg dataFolder}
      database=${lib.escapeShellArg (lib.optionalString accounts database)}
      mkdir -p /var/lib/wayline-follow
      chmod 700 /var/lib/wayline-follow
      cd /var/lib/wayline-follow

      say() { echo "wayline-apply: $*"; }

      previous=$(readlink -f /run/current-system)
      if [ "$new" = "$previous" ] && [ "$(readlink -f /nix/var/nix/profiles/system)" = "$new" ]; then
        say "$new is already running"
        exit 0
      fi
      if [ -f failed ] && [ "$(cat failed)" = "$new" ]; then
        say "FAILED: $new was rolled back before and isn't tried again. A newer version is, or delete $PWD/failed."
        exit 1
      fi

      # A newer server may upgrade the accounts database when it starts, which the older one
      # then can't open.
      schema=""
      if [ -n "$database" ] && [ -f "$database" ]; then
        schema=$(sqlite3 "$database" 'PRAGMA user_version')
        sqlite3 "$database" ".timeout 10000" ".backup 'accounts.db.before'"
        say "copied the accounts database to $PWD/accounts.db.before"
      fi
      release=""
      if [ -n "$data" ] && [ -L "$data/current" ]; then
        release=$(readlink "$data/current")
      fi

      # `test` leaves the boot menu alone, so a restart before the new system is known to work
      # comes up as the old one.
      activate() {
        "$1/bin/switch-to-configuration" test || say "switching to $1 reported a failed unit"
      }

      healthy() {
        for _ in $(seq "$wait_seconds"); do
          curl --fail --silent --max-time 5 --output /dev/null ${lib.escapeShellArg ready} && return 0
          sleep 1
        done
        return 1
      }

      update() {
        activate "$new"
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
        rm -f failed
        nix-env --profile /nix/var/nix/profiles/system --set "$new"
        "$new/bin/switch-to-configuration" boot || {
          say "FAILED: $new is running, but couldn't be made the system to boot"
          exit 1
        }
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
      activate "$previous"
      systemctl reset-failed wayline.service || true
      systemctl restart wayline.service || true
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

  # Runs on the deploying machine.
  deploy = pkgs.writeShellApplication {
    name = "wayline-follow";
    runtimeInputs = [
      config.nix.package
      pkgs.coreutils
      pkgs.gitMinimal
      pkgs.jq
      pkgs.openssh
    ];
    # `flake`, `name` and `input` are only read by the two commands, which the test replaces.
    excludeShellChecks = [ "SC2034" ];
    text = ''
      flake=${lib.escapeShellArg follow.flake}
      name=${lib.escapeShellArg follow.configuration}
      input=${lib.escapeShellArg follow.input}
      host=${lib.escapeShellArg follow.host}
      unit=wayline-follow-apply
      cd "$STATE_DIRECTORY"

      say() { echo "wayline-follow: $*"; }

      nix_() { nix --extra-experimental-features "nix-command flakes" "$@"; }
      ssh_options=(-o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=15)
      on_server() { ssh "''${ssh_options[@]}" -- "$host" "$@"; }
      unit_state() { on_server systemctl show -p ActiveState --value "$unit"; }

      # Waits for the server to finish. It goes on by itself whether or not this can see it.
      follow_apply() {
        lost=0
        idle=0
        while true; do
          if now=$(unit_state); then
            lost=0
            case $now in
              activating) ;;
              active)
                say "$host now runs the new version"
                return 0
                ;;
              inactive)
                idle=$((idle + 1))
                [ "$idle" -lt 3 ] || {
                  say "FAILED: the update on $host stopped without finishing, as after a restart"
                  return 1
                }
                ;;
              *)
                on_server journalctl -u "$unit" -n 5 -o cat || true
                say "FAILED: see journalctl -u $unit on $host"
                return 1
                ;;
            esac
          else
            lost=$((lost + 1))
            [ "$lost" -lt 30 ] || {
              say "lost the connection to $host, which finishes by itself; the next run looks again"
              return 1
            }
          fi
          sleep 10
        done
      }

      state=$(unit_state) || {
        say "can't reach $host; the next run tries again"
        exit 1
      }
      if [ "$state" = activating ]; then
        say "$host is still applying an update"
        follow_apply
        exit
      fi

      latest=$(${follow.latestCommand})
      running=$(on_server 'cat /etc/wayline/revision 2>/dev/null || true')
      if [ "$latest" = "$running" ]; then
        say "$host already has $latest"
        exit 0
      fi

      say "building $latest"
      built=$(${follow.buildCommand})
      { read -r new && read -r apply; } <<< "$built"
      NIX_SSHOPTS="''${ssh_options[*]}" nix_ copy --no-check-sigs --to "ssh-ng://$host" "$new" "$apply"

      # A finished or failed run from before would keep the unit's name.
      on_server "systemctl stop $unit; systemctl reset-failed $unit" 2>/dev/null || true
      say "switching $host"
      on_server systemd-run --no-block --unit="$unit" --property=Type=oneshot \
        --property=RemainAfterExit=yes "$apply/bin/wayline-apply" "$new" ${toString follow.readySeconds}
      follow_apply
    '';
  };

  # The newest revision of the input's branch, read from where the flake's lock says it comes.
  latestCommand = pkgs.writeShellScript "wayline-latest" ''
    set -euo pipefail
    nix_() { nix --extra-experimental-features "nix-command flakes" "$@"; }
    jq --arg input "$2" '.nodes[.nodes[.root].inputs[$input]].original' "$1/flake.lock" > original.json
    ref=$(nix_ eval --raw --impure --expr \
      "builtins.flakeRefToString (builtins.fromJSON (builtins.readFile $PWD/original.json))")
    nix_ flake metadata --refresh --json "$ref" | jq -er .revision
  '';

  # Builds the server's system and `wayline-apply` from the flake's last commit, with the
  # Wayline input at the given revision. The working copy and its flake.lock aren't touched.
  buildCommand = pkgs.writeShellScript "wayline-build-server" ''
    set -euo pipefail
    nix_() { nix --extra-experimental-features "nix-command flakes" "$@"; }
    dir=$1 name=$2 input=$3 revision=$4
    top=$(git -C "$dir" rev-parse --show-toplevel)
    source="git+file://$top?rev=$(git -C "$dir" rev-parse HEAD)&dir=$(git -C "$dir" rev-parse --show-prefix)"
    jq --arg input "$input" --arg rev "$revision" \
      '.nodes[.nodes[.root].inputs[$input]].original
        | (if .type == "git" then . else del(.ref) end) | .rev = $rev' \
      "$dir/flake.lock" > pinned.json
    pinned=$(nix_ eval --raw --impure --expr \
      "builtins.flakeRefToString (builtins.fromJSON (builtins.readFile $PWD/pinned.json))")
    for output in toplevel waylineApply; do
      nix_ build "$source#nixosConfigurations.\"$name\".config.system.build.$output" \
        --override-input "$input" "$pinned" --no-write-lock-file \
        --out-link "$PWD/$output" --print-out-paths
    done
    # The server's outside crates are no part of the system, so a garbage collection here would
    # remove them and the next update would build them again. A link keeps them. A package of
    # your own may have none.
    nix_ build "$source#nixosConfigurations.\"$name\".config.services.wayline.package.dependencies" \
      --override-input "$input" "$pinned" --no-write-lock-file \
      --out-link "$PWD/dependencies" 2>/dev/null || true
  '';
in
{
  options.services.wayline.revision = lib.mkOption {
    type = lib.types.nullOr lib.types.str;
    default = null;
    internal = true;
    description = "The Wayline commit this module comes from; the flake sets it.";
  };

  options.services.wayline.follow = {
    enable = lib.mkEnableOption ''
      updating a Wayline server from this machine: a timer builds its system with the newest
      Wayline on the flake input's branch, switches it over SSH, and the server rolls back when
      `/readyz` then fails
    '';

    flake = lib.mkOption {
      type = lib.types.str;
      example = "/home/ops/config";
      description = ''
        The folder of the server's system flake on this machine, in a git repository. Its last
        commit is built; the working copy and its `flake.lock` are left alone.
      '';
    };

    configuration = lib.mkOption {
      type = lib.types.str;
      example = "maps";
      description = "The server's name under `nixosConfigurations` in that flake.";
    };

    input = lib.mkOption {
      type = lib.types.str;
      default = "wayline";
      description = "The name of the Wayline input in that flake.";
    };

    host = lib.mkOption {
      type = lib.types.str;
      example = "root@maps.example.org";
      description = "Where `ssh` reaches the server, as root and without a password prompt.";
    };

    user = lib.mkOption {
      type = lib.types.str;
      example = "ops";
      description = "The user on this machine who owns the flake and has the SSH key.";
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
    latestCommand = lib.mkOption {
      type = lib.types.str;
      internal = true;
      default = ''${latestCommand} "$flake" "$input"'';
    };
    buildCommand = lib.mkOption {
      type = lib.types.str;
      internal = true;
      default = ''${buildCommand} "$flake" "$name" "$input" "$latest"'';
    };
  };

  config = lib.mkMerge [
    # On the server.
    (lib.mkIf cfg.enable {
      system.build.waylineApply = apply;
      environment.etc."wayline/revision" = lib.mkIf (cfg.revision != null) { text = cfg.revision; };
    })
    # On the deploying machine.
    (lib.mkIf follow.enable {
      systemd.services.wayline-follow = {
        description = "Update the Wayline server ${follow.host}";
        wants = [ "network-online.target" ];
        after = [ "network-online.target" ];
        serviceConfig = {
          Type = "oneshot";
          ExecStart = lib.getExe deploy;
          User = follow.user;
          StateDirectory = "wayline-follow";
        };
      };

      systemd.timers.wayline-follow = {
        wantedBy = [ "timers.target" ];
        timerConfig = {
          OnCalendar = follow.dates;
          RandomizedDelaySec = "10min";
          # A run missed while the machine slept or was off happens when it is back.
          Persistent = true;
        };
      };
    })
  ];
}
