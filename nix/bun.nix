{ pkgs }:

# Pin official Bun 1.4.5 until nixpkgs catches up from 1.3.x.
# Exposes both the nixpkgs-packaged `bun` binary (for NixOS / Darwin devShell
# and wrapped CLI) and the raw unpatched release archives for building offline
# cross-platform standalone executables (Linux x64/arm64, macOS arm64/x64).
let
  version = "1.4.5";

  sources = {
    x86_64-linux = {
      url = "https://github.com/oven-sh/bun/releases/download/bun-v${version}/bun-linux-x64-baseline.zip";
      hash = "sha256-3LI6GKHC//EtV7zvaW27tC62f94p9DgW7LWVRZokxGM=";
      zipDir = "bun-linux-x64-baseline";
    };
    aarch64-linux = {
      url = "https://github.com/oven-sh/bun/releases/download/bun-v${version}/bun-linux-aarch64.zip";
      hash = "sha256-GGVqO/DqVkH1eWrkITt1JVV5pwoP3tLzN5M3hVaM34Q=";
      zipDir = "bun-linux-aarch64";
    };
    aarch64-darwin = {
      url = "https://github.com/oven-sh/bun/releases/download/bun-v${version}/bun-darwin-aarch64.zip";
      hash = "sha256-tda8LhPK8U5XyJZh6J79Bz/xYWW0G/5DiCYWQQYJzRA=";
      zipDir = "bun-darwin-aarch64";
    };
    x86_64-darwin = {
      url = "https://github.com/oven-sh/bun/releases/download/bun-v${version}/bun-darwin-x64-baseline.zip";
      hash = "sha256-+wEhc5p+gOdRG2v+TSEWQitIuhigE6yt7wxCU0jpWJE=";
      zipDir = "bun-darwin-x64-baseline";
    };
  };

  system = pkgs.stdenv.hostPlatform.system;
  selected =
    sources.${system} or (throw "nix/bun.nix: unsupported system ${system} for Bun ${version}");

  bunPkg = pkgs.bun.overrideAttrs (_: {
    inherit version;
    src = pkgs.fetchurl {
      inherit (selected) url hash;
    };
  });

  fetchUnpatched =
    spec:
    pkgs.fetchurl {
      inherit (spec) url hash;
    };

  unpatchedLinuxX64BaselineZip = fetchUnpatched sources.x86_64-linux;
  unpatchedStandaloneZips = {
    linux-x64 = {
      zip = unpatchedLinuxX64BaselineZip;
      inherit (sources.x86_64-linux) zipDir;
      bunTarget = "bun-linux-x64-baseline";
    };
    linux-arm64 = {
      zip = fetchUnpatched sources.aarch64-linux;
      inherit (sources.aarch64-linux) zipDir;
      bunTarget = "bun-linux-arm64";
    };
    darwin-arm64 = {
      zip = fetchUnpatched sources.aarch64-darwin;
      inherit (sources.aarch64-darwin) zipDir;
      bunTarget = "bun-darwin-arm64";
    };
    darwin-x64 = {
      zip = fetchUnpatched sources.x86_64-darwin;
      inherit (sources.x86_64-darwin) zipDir;
      bunTarget = "bun-darwin-x64-baseline";
    };
  };
in
{
  inherit version unpatchedLinuxX64BaselineZip unpatchedStandaloneZips;
  bun = bunPkg;
}
