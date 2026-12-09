// Capture public observations; private anchor symbol tables are tested through
// their observable resolution API instead of exposing new production exports.
import type { SpecChange } from "../src/dsl/spec-contracts.ts";
import { isAnchorSource, validateAnchors } from "../src/spec/anchors.ts";
import {
  canonicalRequirementHash,
  canonicalSpecDigest,
  deriveSpecState,
  normalizeSpecMarkdown,
} from "../src/spec/digest.ts";
import { parseSpecMarkdown, scanMarkdown } from "../src/spec/markdown.ts";
import type { Anchor } from "../src/spec/model.ts";
import { parseChangeSpec } from "../src/spec/pure.ts";
import type { Files } from "./contract-freeze-support.ts";

export interface MarkdownCase {
  readonly name: string;
  readonly path: string;
  readonly mode: "living" | "change";
  readonly text: string;
}

export interface DigestCase {
  readonly name: string;
  readonly dir: string;
  readonly text: string;
  readonly meta: SpecChange;
  readonly metadata: string;
}

export interface AnchorCase {
  readonly name: string;
  readonly files: Files;
  readonly anchors: readonly Anchor[];
}

export type Frozen<T> = T & { readonly expected: unknown };

function json(value: unknown): unknown {
  // Freeze the serializable representation, including omission of undefined.
  return JSON.parse(JSON.stringify(value));
}

export function captureMarkdown(input: MarkdownCase): unknown {
  const { path, text, mode } = input;
  const parsed = parseSpecMarkdown(path, text, mode);
  return json({
    scan: scanMarkdown(text),
    parsed,
    normalized: normalizeSpecMarkdown(text),
    hashes: [...parsed.requirements, ...parsed.deltas].map((block) => ({
      id: block.id,
      hash: canonicalRequirementHash(block.markdown),
      byteHash: canonicalRequirementHash(new TextEncoder().encode(block.markdown)),
    })),
  });
}

export function captureDigest(input: DigestCase): unknown {
  const { dir, text, meta, metadata } = input;
  const digest = canonicalSpecDigest(text, meta);
  const parsed = parseChangeSpec(dir, text, metadata);
  return json({
    normalized: normalizeSpecMarkdown(text),
    digest,
    byteDigest: canonicalSpecDigest(new TextEncoder().encode(text), meta),
    requirementHash: canonicalRequirementHash(text),
    requirementByteHash: canonicalRequirementHash(new TextEncoder().encode(text)),
    state: deriveSpecState(meta, digest),
    parsedDigest: parsed.change?.digest,
    parsedState: parsed.change?.state,
    parsedMeta: parsed.change?.meta,
    parsedDeltas: parsed.change?.deltas,
    parsedAnchors: parsed.change?.anchors,
    diagnostics: parsed.diagnostics,
  });
}

export function captureAnchors(input: AnchorCase): unknown {
  const result = validateAnchors(input.anchors, input.files);
  return json({
    sources: Object.fromEntries(
      Object.keys(input.files).map((path) => [path, isAnchorSource(path)]),
    ),
    outcomes: input.anchors.map((anchor) => ({
      line: anchor.line,
      identity: `${anchor.kind}:${anchor.value}`,
      resolved: !result.diagnostics.some(
        (diagnostic) =>
          diagnostic.file === anchor.path && diagnostic.field === `line ${anchor.line}`,
      ),
    })),
    ...result,
  });
}
