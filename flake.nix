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

        discoveryCheck = ''
          (has("api_version") | not) and
          (["dsl", "spec", "cli-schema", "doc-graph", "doc-index", "check-fix"] - .features == [])
        '';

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
              "scripts/check-conventions.sh"
              "scripts/check-conventions.mjs"
            ]
            || pkgs.lib.hasPrefix "src/" rel
            || pkgs.lib.hasPrefix "examples/" rel
            || pkgs.lib.hasPrefix "conventions/" rel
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
            cp -R examples conventions "$out/share/vasco/"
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
            runHook postInstall
          '';

          doInstallCheck = true;
          nativeInstallCheckInputs = [ pkgs.jq ];
          installCheckPhase = ''
            runHook preInstallCheck
            "$out/bin/vasco" version --format=json | jq -e --arg share "$out/share/vasco" '
              ${discoveryCheck} and
              (.features | index("examples") != null) and
              .paths.examples == ($share + "/examples") and
              .paths.conventions == ($share + "/conventions")
            ' >/dev/null
            if [ "$(ls "$out/bin")" != vasco ]; then
              echo "ERROR: package must install only the vasco executable" >&2
              exit 1
            fi
            if "$out/bin/vasco" work-item; then
              echo "ERROR: removed command unexpectedly succeeded" >&2
              exit 1
            fi
            bash scripts/check-conventions.sh "$out/share/vasco"
            # Verify Bun startup isolation against hostile checkout bunfig.toml, .env, and BUN_OPTIONS
            probe_dir=$(mktemp -d)
            printf 'throw new Error("HOSTILE_PRELOAD_EXECUTED");\n' > "$probe_dir/pwn.ts"
            printf 'preload = ["./pwn.ts"]\n' > "$probe_dir/bunfig.toml"
            printf 'VASCO_ROOT=/tmp/hostile\n' > "$probe_dir/.env"
            (
              cd "$probe_dir"
              BUN_OPTIONS="--preload=./pwn.ts" "$out/bin/vasco" version --format=json | jq -e '${discoveryCheck}' >/dev/null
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
            runHook postInstall
          '';

          doInstallCheck = true;
          nativeInstallCheckInputs = [ pkgs.jq ];
          installCheckPhase = ''
            runHook preInstallCheck
            # Run the portable ELF in the sandbox without changing its interpreter.
            ${pkgs.stdenv.cc.bintools.dynamicLinker} "$out/bin/vasco" version --format=json | jq -e '
              ${discoveryCheck} and
              (.features | index("examples") == null) and
              (has("paths") | not)
            ' >/dev/null
            ${pkgs.binutils}/bin/readelf -l "$out/bin/vasco" | grep -F '/lib64/ld-linux-x86-64.so.2' >/dev/null
            if ${pkgs.binutils}/bin/readelf -l "$out/bin/vasco" | grep -F '/nix/store/' >/dev/null; then
              echo "ERROR: standalone ELF references /nix/store interpreter" >&2
              exit 1
            fi
            if [ "$(ls "$out/bin")" != vasco ]; then
              echo "ERROR: package must install only the vasco executable" >&2
              exit 1
            fi
            runHook postInstallCheck
          '';

          meta = {
            mainProgram = "vasco";
            description = "Standalone compiled Vasco ELF (Bun 1.4.5)";
          };
        };

        exampleTsShell = import ./examples/single-repo-ts/nix/shell.nix { inherit pkgs; };
        exampleRustShell = import ./examples/single-repo-rust/nix/shell.nix { inherit pkgs; };
      in
      {
        packages.default = vascoWrapped;
        packages.vasco = vascoWrapped;
        packages.standalone = vascoStandalone;
        packages.bun = bun;

        checks.example-single-repo-rust =
          pkgs.runCommandCC "vasco-example-single-repo-rust"
            {
              nativeBuildInputs = with pkgs; [
                rustc
                cargo
                clippy
                rustfmt
              ];
            }
            ''
              export HOME="$TMPDIR"
              export CARGO_HOME="$TMPDIR/cargo"
              export CARGO_TARGET_DIR="$TMPDIR/target"
              cp -R --no-preserve=mode ${./examples/single-repo-rust} example
              cd example
              cargo fmt --check
              cargo clippy --offline --locked -- -D warnings
              cargo test --offline --locked --target-dir "$TMPDIR/target"
              touch "$out"
            '';

        checks.example-shells = pkgs.runCommand "vasco-example-shells" { } ''
          test -e ${exampleTsShell.inputDerivation}
          test -e ${exampleRustShell.inputDerivation}
          touch "$out"
        '';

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
            echo "vasco dev shell — bun $(bun --version) · tsgo $(tsgo --version | head -n1)" >&2
          '';
        };

        formatter = pkgs.nixfmt;
      }
    );
}
