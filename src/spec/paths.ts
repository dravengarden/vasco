// Shared path policy for index, validation, lifecycle and historical write barrier.
import {
  isSpecChangePath,
  SPEC_CHANGE_ID_PATTERN,
  type SpecConfig,
} from "../dsl/spec-contracts.ts";

export const SPEC_ROOT = "specs";
export const SPEC_CONFIG_PATH = "specs/vasco-spec.ts";
export const SPEC_CHANGES_DIR = "specs/changes";
export const DEFAULT_CONFIG: SpecConfig = Object.freeze({ version: 1 });
export const DEFAULT_PROTECTED_PATHS = [
  "specs/architecture",
  "specs/domains",
  "specs/ui",
  "specs/decisions",
] as const;

export function changeDirectoryId(dir: string): string | undefined {
  if (!dir.startsWith(`${SPEC_CHANGES_DIR}/`)) return undefined;
  const name = dir.slice(SPEC_CHANGES_DIR.length + 1);
  const id = name.slice(0, 10);
  return SPEC_CHANGE_ID_PATTERN.test(id) && /^-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name.slice(10))
    ? id
    : undefined;
}

export function pathWithin(path: string, prefix: string): boolean {
  const clean = prefix.replace(/\/$/, "");
  return path === clean || path.startsWith(`${clean}/`);
}

export function protectedSpecPaths(config: SpecConfig): readonly string[] {
  const configured = Object.values(config.areas ?? {}).flatMap((area) => area.specs);
  return [
    ...new Set(
      (configured.length === 0 ? DEFAULT_PROTECTED_PATHS : configured).map((path) =>
        path.replace(/\/$/, ""),
      ),
    ),
  ].toSorted();
}

export function isLivingSpecPath(path: string, config: SpecConfig): boolean {
  return (
    path.endsWith(".md") &&
    path !== "specs/README.md" &&
    !isSpecChangePath(path) &&
    !Object.values(config.kinds ?? {}).some((kind) => kind.template === path) &&
    (path.startsWith("specs/") ||
      protectedSpecPaths(config).some((prefix) => pathWithin(path, prefix)))
  );
}

export function areasForSpec(path: string, config: SpecConfig): readonly string[] {
  const configured = Object.entries(config.areas ?? {})
    .filter(([, area]) => area.specs.some((prefix) => pathWithin(path, prefix)))
    .map(([name]) => name)
    .toSorted();
  if (configured.length > 0) return configured;
  const parts = path.split("/");
  return parts[0] === "specs" && parts.length > 2 && parts[1] !== undefined ? [parts[1]] : [];
}

function escapeRegex(char: string): string {
  return char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Repo-relative glob matching: *, ** (including zero directories), ?, character classes. */
export function matchSpecGlob(path: string, glob: string): boolean {
  if (glob.endsWith("/")) return pathWithin(path, glob);
  let expression = "^";
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i] ?? "";
    if (ch === "*") {
      if (glob[i + 1] === "*") {
        i++;
        if (glob[i + 1] === "/") {
          i++;
          expression += "(?:.*/)?";
        } else expression += ".*";
      } else expression += "[^/]*";
    } else if (ch === "?") expression += "[^/]";
    else if (ch === "[") {
      const end = glob.indexOf("]", i + 1);
      const chars = end > i + 1 ? glob.slice(i + 1, end) : "";
      if (chars.length > 0 && /^[!^a-zA-Z0-9_.-]+$/.test(chars)) {
        expression += `[${chars.startsWith("!") ? `^${chars.slice(1)}` : chars}]`;
        i = end;
      } else expression += "\\[";
    } else expression += escapeRegex(ch);
  }
  try {
    return new RegExp(`${expression}$`).test(path);
  } catch {
    return false;
  }
}

export function requireApproval(config: SpecConfig, kind: string): boolean {
  return (
    !Object.hasOwn(config.kinds ?? {}, kind) || config.kinds?.[kind]?.requireApproval !== false
  );
}

export function requireLivingSpecDelta(config: SpecConfig, kind: string): boolean {
  const override = Object.hasOwn(config.kinds ?? {}, kind)
    ? config.kinds?.[kind]?.requireLivingSpecDelta
    : undefined;
  return override ?? (kind === "feature" || kind === "architecture");
}
