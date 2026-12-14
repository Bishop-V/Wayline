# Cyrus: runs Claude Code on Linear issues assigned to it or that mention it.
#
# Import this from almaz's NixOS configuration (on warp) and add the Caddy
# block from docs/migration.md, "Running Cyrus for Linear". Secrets never go
# in this file: they live in /var/lib/cyrus/.cyrus/.env on almaz, which only
# the cyrus user can read.
{ lib, pkgs, ... }:

let
  # Pinned npm release of Cyrus. To update, change it and switch again.
  cyrusVersion = "0.2.86";

  home = "/var/lib/cyrus";
  prefix = "${home}/npm";

  # Programs Cyrus and Claude Code call while they work.
  runtimePath = with pkgs; [
    nodejs_22
    git
    gh
    jq
    openssh
    bash
    coreutils
    findutils
    gnugrep
    gnused
    gawk
    ripgrep
    bubblewrap
    socat
  ];

  # Installs the pinned Cyrus release into the cyrus user's home, once per version.
  installCyrus = pkgs.writeShellScript "cyrus-install" ''
    set -eu
    if [ "$(cat ${prefix}/.cyrus-version 2>/dev/null || true)" != "${cyrusVersion}" ]; then
      npm install --global --prefix ${prefix} cyrus-ai@${cyrusVersion}
      echo ${cyrusVersion} > ${prefix}/.cyrus-version
    fi
  '';

  # `cyrus-cli <command>` runs the cyrus command as the cyrus user, for the
  # one-off setup steps (self-auth-linear, self-add-repo, check-tokens).
  cyrusCli = pkgs.writeShellScriptBin "cyrus-cli" ''
    exec sudo -u cyrus -H ${pkgs.coreutils}/bin/env \
      PATH=${lib.makeBinPath runtimePath} \
      ${prefix}/bin/cyrus "$@"
  '';
in
{
  # Claude Code ships inside Cyrus as a prebuilt Linux binary. NixOS needs
  # nix-ld to run binaries like that.
  programs.nix-ld.enable = true;

  users.users.cyrus = {
    isSystemUser = true;
    group = "cyrus";
    home = home;
    createHome = true;
    homeMode = "700";
    shell = pkgs.bashInteractive;
  };
  users.groups.cyrus = { };

  systemd.services.cyrus = {
    description = "Cyrus: Claude Code agent for Linear";
    wantedBy = [ "multi-user.target" ];
    wants = [ "network-online.target" ];
    after = [ "network-online.target" ];
    path = runtimePath;
    environment = {
      HOME = home;
      # Git pushes through gh, which reads GH_TOKEN from ~/.cyrus/.env.
      GIT_CONFIG_COUNT = "3";
      GIT_CONFIG_KEY_0 = "credential.https://github.com.helper";
      GIT_CONFIG_VALUE_0 = "!gh auth git-credential";
      GIT_CONFIG_KEY_1 = "user.name";
      GIT_CONFIG_VALUE_1 = "Cyrus (Wayline)";
      GIT_CONFIG_KEY_2 = "user.email";
      GIT_CONFIG_VALUE_2 = "cyrus@phobos-station.uk";
    };
    serviceConfig = {
      User = "cyrus";
      Group = "cyrus";
      WorkingDirectory = home;
      ExecStartPre = installCyrus;
      ExecStart = "${prefix}/bin/cyrus";
      Restart = "on-failure";
      RestartSec = 10;
      TimeoutStartSec = 300;
    };
  };

  environment.systemPackages = [ cyrusCli ];
}
