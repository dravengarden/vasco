# Specifications

Read [Core](domains/core.md) for the living contract.
Run `vasco spec check --strict` from this Git repository.
The TypeScript metadata is inert: the `"vasco/dsl"` helper import is parsed
by Vasco without installing or executing a module.
Application typechecking includes only src, tests and local declarations.
