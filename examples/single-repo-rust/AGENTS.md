# Rust repository

- Use `nix develop` for the pinned Cargo, rustc, rustfmt, Clippy and just.
- Run `just check` (format, Clippy, offline locked tests); `just fmt` repairs formatting.
- This library uses only the standard library. Commit the lockfile.
- Read [specs/README.md](specs/README.md); run `vasco spec check --strict`
  with an installed Vasco when changing the contract.
