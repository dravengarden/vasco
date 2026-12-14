// Minimal strict Node.js & Bun built-in declarations for zero-node_modules
// TypeScript compilation (`tsgo --noEmit` with `"types": []`).
// Mirrored alongside src/dsl/ into consuming workspaces (e.g. schema/vasco-dsl/).

interface ImportMeta {
  readonly url: string;
  readonly main?: boolean;
}

declare class URL {
  readonly href: string;
  readonly protocol: string;
  readonly hostname: string;
  readonly username: string;
  readonly password: string;
  readonly port: string;
  readonly pathname: string;
  constructor(input: string, base?: string | URL);
}

declare class TextEncoder {
  encode(input?: string): Uint8Array;
}

declare class TextDecoder {
  constructor(label?: string, options?: { readonly fatal?: boolean; readonly ignoreBOM?: boolean });
  decode(input?: Uint8Array, options?: { readonly stream?: boolean }): string;
}

declare interface ReadableStreamDefaultReader<R = Uint8Array> {
  read(): Promise<
    | { readonly done: true; readonly value?: undefined }
    | { readonly done: false; readonly value: R }
  >;
  cancel(reason?: string): Promise<void>;
  releaseLock(): void;
}

declare interface ReadableStream<R = Uint8Array> {
  getReader(): ReadableStreamDefaultReader<R>;
}

declare const console: {
  readonly error: (...args: readonly (string | number | boolean | Error)[]) => void;
  readonly log: (...args: readonly (string | number | boolean)[]) => void;
};

declare function setTimeout(callback: () => void, ms: number): number;
declare function clearTimeout(id: number): void;

declare namespace Bun {
  export const version: string;
  export const main: string;

  export interface SpawnOptions {
    readonly cwd?: string;
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly stdin?: "ignore" | "inherit" | "pipe" | Uint8Array;
    readonly stdout?: "ignore" | "inherit" | "pipe";
    readonly stderr?: "ignore" | "inherit" | "pipe";
  }

  export interface Subprocess {
    readonly pid: number;
    readonly stdout: ReadableStream<Uint8Array> | number | null | undefined;
    readonly stderr: ReadableStream<Uint8Array> | number | null | undefined;
    readonly exited: Promise<number>;
    kill(signal?: number | string): void;
  }

  export function spawn(cmd: readonly string[], options?: SpawnOptions): Subprocess;
  export function spawnSync(
    cmd: readonly string[],
    options?: SpawnOptions,
  ): { readonly exitCode: number; readonly stdout: Uint8Array; readonly stderr: Uint8Array };
}

declare module "node:fs" {
  export interface Dirent {
    readonly name: string;
    isDirectory(): boolean;
    isFile(): boolean;
    isSymbolicLink(): boolean;
  }

  export interface StatResult {
    readonly dev: number;
    readonly ino: number;
    readonly mode: number;
    readonly size: number;
    readonly mtimeMs: number;
    isDirectory(): boolean;
    isFile(): boolean;
    isSymbolicLink(): boolean;
  }

  export const constants: {
    readonly O_RDONLY: number;
    readonly O_WRONLY: number;
    readonly O_CREAT: number;
    readonly O_EXCL: number;
    readonly O_TRUNC: number;
    readonly O_NOFOLLOW: number;
  };

  export function chmodSync(path: string, mode: number): void;
  export function closeSync(fd: number): void;
  export function existsSync(path: string): boolean;
  export function fsyncSync(fd: number): void;
  export function lstatSync(path: string): StatResult;
  export function mkdirSync(
    path: string,
    options?: { readonly recursive?: boolean; readonly mode?: number },
  ): void;
  export function mkdtempSync(prefix: string): string;
  export function openSync(path: string, flags: number | string, mode?: number): number;
  export function readdirSync(path: string): readonly string[];
  export function readdirSync(
    path: string,
    options: { readonly withFileTypes: true },
  ): readonly Dirent[];
  export function readFileSync(path: string | number): Uint8Array;
  export function readFileSync(path: string | number, encoding: "utf8"): string;
  export function readlinkSync(path: string): string;
  export function realpathSync(path: string): string;
  export function renameSync(oldPath: string, newPath: string): void;
  export function rmSync(
    path: string,
    options?: { readonly recursive?: boolean; readonly force?: boolean },
  ): void;
  export function statSync(path: string): StatResult;
  export function symlinkSync(target: string, path: string): void;
  export function unlinkSync(path: string): void;
  export function utimesSync(path: string, atime: Date | number, mtime: Date | number): void;
  export function writeFileSync(
    path: string | number,
    data: string | Uint8Array,
    options?:
      | "utf8"
      | { readonly encoding?: "utf8"; readonly mode?: number; readonly flag?: string },
  ): void;
}

declare module "node:os" {
  export function homedir(): string;
  export function tmpdir(): string;
}

declare module "node:path" {
  export const sep: string;
  export const delimiter: string;
  export function basename(p: string, suffix?: string): string;
  export function dirname(p: string): string;
  export function extname(p: string): string;
  export function isAbsolute(p: string): boolean;
  export function join(...paths: readonly string[]): string;
  export function normalize(p: string): string;
  export function relative(from: string, to: string): string;
  export function resolve(...paths: readonly string[]): string;
}

declare module "node:crypto" {
  export interface Hash {
    update(data: string | Uint8Array): Hash;
    digest(): Uint8Array;
    digest(encoding: "hex"): string;
  }
  export function createHash(algorithm: "sha1" | "sha256"): Hash;
  export function randomUUID(): string;
}

declare module "node:url" {
  export function fileURLToPath(url: string | URL): string;
  export function pathToFileURL(path: string): URL;
}

declare module "node:process" {
  export interface WritableStreamLike {
    write(chunk: string): boolean;
  }

  export interface NodeProcess {
    readonly argv: readonly string[];
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly pid: number;
    readonly platform: string;
    readonly stdout: WritableStreamLike;
    readonly stderr: WritableStreamLike;
    cwd(): string;
    chdir(directory: string): void;
    exit(code?: number): never;
    kill(pid: number, signal?: number | string): boolean;
    exitCode?: number;
  }

  const proc: NodeProcess;
  export default proc;
}

declare module "bun:test" {
  export function describe(name: string, fn: () => void): void;
  export function test(name: string, fn: () => void | Promise<void>): void;
  export function it(name: string, fn: () => void | Promise<void>): void;
  export function expect<T>(actual: T): {
    toBe(expected: T): void;
    toEqual(expected: T): void;
    toContain(expected: string): void;
    toMatch(pattern: RegExp): void;
    toBeTruthy(): void;
    toBeFalsy(): void;
    toBeGreaterThan(n: number): void;
    toThrow(expected?: string | RegExp): void;
    readonly rejects: {
      toThrow(expected?: string | RegExp): Promise<void>;
    };
    readonly not: {
      toBe(expected: T): void;
      toEqual(expected: T): void;
      toContain(expected: string): void;
      toMatch(pattern: RegExp): void;
      toThrow(): void;
    };
  };
}
