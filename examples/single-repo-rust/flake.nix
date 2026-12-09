{
  description = "Minimal repository development shell";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { nixpkgs, ... }: {
    devShells =
      nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" "x86_64-darwin" "aarch64-darwin" ]
        (system: {
          default = import ./nix/shell.nix { pkgs = nixpkgs.legacyPackages.${system}; };
        });
  };
}
