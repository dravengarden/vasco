{
  description = "Vasco — agent-native multi-repo workspace CLI & zero-dependency TS DSL (Bun 1.4.5)";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    flake-utils.url = "github:numtide/flake-utils";
  };

  outputs =
    {
      self,
      nixpkgs,
      flake-utils,
      ...
    }:
    flake-utils.lib.eachDefaultSystem (
      system:
      let
        pkgs = import nixpkgs { inherit system; };
        bunOverlay = import ./nix/bun.nix { inherit pkgs; };
        bun = bunOverlay.bun;
        version = "1.0.0";
        revision = self.shortRev or self.dirtyShortRev or "dirty";

        vascoSrc = pkgs.lib.cleanSourceWith {
          src = ./.;
          filter =
            path: type:
            let
              rel = pkgs.lib.removePrefix (toString ./. + "/") (toString path);
            in
            type == "directory"
            || builtins.elem rel [
              "vasco-kit.json"
              "package.json"
              "tsconfig.json"
              "bunfig.toml"
            ]
            || pkgs.lib.hasPrefix "src/" rel
            || pkgs.lib.hasPrefix "plugins/vasco-hooks/hooks/" rel;
        };

        vascoWrapped = pkgs.stdenvNoCC.mkDerivation {
          pname = "vasco";
          inherit version;
          src = vascoSrc;

          nativeBuildInputs = [ bun ];

          buildPhase = ''
            runHook preBuild
            export HOME="$TMPDIR"
            bun build ./src/main.ts \
              --target=bun \
              --outfile=./vasco.js \
              --define 'VASCO_BUILD_VERSION=${builtins.toJSON version}' \
              --define 'VASCO_BUILD_REVISION=${builtins.toJSON revision}'
            runHook postBuild
          '';

          installPhase = ''
            runHook preInstall
            mkdir -p "$out/bin" "$out/share/vasco"
            cp ./vasco.js "$out/share/vasco/vasco.js"
            cat > "$out/share/vasco/vasco-bunfig.toml" <<'BUNFIG'
            preload = []

            [install]
            auto = "disable"
            BUNFIG

            cat > "$out/bin/vasco" <<WRAPPER
            #!/bin/sh
            exec env -u BUN_OPTIONS ${bun}/bin/bun \
              --config="$out/share/vasco/vasco-bunfig.toml" \
              --no-env-file \
              run "$out/share/vasco/vasco.js" "\$@"
            WRAPPER
            chmod 0755 "$out/bin/vasco"
            ln -sfn vasco "$out/bin/lattice"
            ln -sfn vasco "$out/bin/lasso"
            runHook postInstall
          '';

          doInstallCheck = true;
          installCheckPhase = ''
            runHook preInstallCheck
            "$out/bin/vasco" version --format=json | grep -F '"api_version": 2' >/dev/null
            "$out/bin/vasco" version --format=json | grep -F '"spec-v1"' >/dev/null
            "$out/bin/lattice" version --format=json | grep -F '"api_version": 2' >/dev/null
            "$out/bin/lasso" version --format=json | grep -F '"api_version": 2' >/dev/null
            # Verify Bun startup isolation against hostile checkout bunfig.toml, .env, and BUN_OPTIONS
            probe_dir=$(mktemp -d)
            printf 'throw new Error("HOSTILE_PRELOAD_EXECUTED");\n' > "$probe_dir/pwn.ts"
            printf 'preload = ["./pwn.ts"]\n' > "$probe_dir/bunfig.toml"
            printf 'VASCO_ROOT=/tmp/hostile\n' > "$probe_dir/.env"
            (
              cd "$probe_dir"
              BUN_OPTIONS="--preload=./pwn.ts" "$out/bin/vasco" version --format=json | grep -F '"api_version": 2' >/dev/null
            )
            rm -rf "$probe_dir"
            runHook postInstallCheck
          '';

          meta = {
            mainProgram = "vasco";
            description = "Vasco multi-repo workspace CLI & zero-dependency TS DSL";
          };
        };
        vascoStandalone = pkgs.stdenv.mkDerivation {
          pname = "vasco-standalone";
          inherit version;
          src = vascoSrc;

          nativeBuildInputs = [
            bun
            pkgs.unzip
          ];

          dontPatchELF = true;
          dontStrip = true;

          buildPhase = ''
            runHook preBuild
            export HOME="$TMPDIR"
            unzip -q ${bunOverlay.unpatchedLinuxX64BaselineZip} -d "$TMPDIR/unpatched"
            bun build ./src/main.ts \
              --compile \
              --target=bun-linux-x64-baseline \
              --compile-executable-path="$TMPDIR/unpatched/bun-linux-x64-baseline/bun" \
              --no-compile-autoload-dotenv \
              --no-compile-autoload-bunfig \
              --outfile=./vasco-standalone \
              --define 'VASCO_BUILD_VERSION=${builtins.toJSON version}' \
              --define 'VASCO_BUILD_REVISION=${builtins.toJSON revision}'
            runHook postBuild
          '';

          installPhase = ''
            runHook preInstall
            mkdir -p "$out/bin"
            cp ./vasco-standalone "$out/bin/vasco"
            chmod 0755 "$out/bin/vasco"
            ln -sfn vasco "$out/bin/lattice"
            ln -sfn vasco "$out/bin/lasso"
            runHook postInstall
          '';

          doInstallCheck = true;
          installCheckPhase = ''
            runHook preInstallCheck
            ${pkgs.binutils}/bin/readelf -l "$out/bin/vasco" | grep -F '/lib64/ld-linux-x86-64.so.2' >/dev/null
            if ${pkgs.binutils}/bin/readelf -l "$out/bin/vasco" | grep -F '/nix/store/' >/dev/null; then
              echo "ERROR: standalone ELF references /nix/store interpreter" >&2
              exit 1
            fi
            runHook postInstallCheck
          '';

          meta = {
            mainProgram = "vasco";
            description = "Standalone compiled Vasco ELF (Bun 1.4.5)";
          };
        };
      in
      {
        packages.default = vascoWrapped;
        packages.vasco = vascoWrapped;
        packages.lattice = vascoWrapped;
        packages.lasso = vascoWrapped;
        packages.standalone = vascoStandalone;
        packages.bun = bun;

        devShells.default = pkgs.mkShell {
          packages = [
            bun
          ]
          ++ (with pkgs; [
            typescript-go
            oxlint
            oxfmt
            just
            git
            shellcheck
            shfmt
            rumdl
            nixfmt
            python3
          ]);

          shellHook = ''
            export PATH="$PWD/scripts:$PWD/bin:$PATH"
            export VASCO_KIT_ROOT="$PWD"
            export LATTICE_KIT_ROOT="$PWD"
            export LASSO_KIT_ROOT="$PWD"
            echo "vasco dev shell — bun $(bun --version) · tsgo $(tsgo --version | head -n1)" >&2
          '';
        };

        formatter = pkgs.nixfmt;
      }
    );
}
