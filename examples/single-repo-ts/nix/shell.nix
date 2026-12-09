{ pkgs }:
pkgs.mkShell {
  packages = with pkgs; [
    bun
    oxfmt
    oxlint
    typescript-go
    just
    git
  ];
}
