# Specifications

Read [Service A](domains/service-a.md) for the living contract.
Run `vasco spec check --strict` from this Git repository.
The TypeScript metadata is inert: the `"vasco/dsl"` helper import is parsed
by Vasco without installing or executing a module.
Tool B intentionally has no Living Spec (see `areas` in `vasco-spec.ts`).
