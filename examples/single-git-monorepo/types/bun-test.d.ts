// Minimal offline declarations for the Bun test APIs used here.
// Runtime implementations are provided by Bun. Expand deliberately as needed.
declare module "bun:test" {
  export function test(name: string, fn: () => void): void;
  export function expect<T>(actual: T): { toBe(expected: T): void };
}
