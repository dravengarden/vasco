// Single canonicalizer for both the pure evaluator and Git-backed lifecycle.
import { createHash } from "node:crypto";
import type { SpecChange } from "../dsl/spec-contracts.ts";
import type { DerivedState } from "./model.ts";

/** Strict UTF-8 decode without losing the original byte-order mark. */
export function decodeSpecText(bytes: string | Uint8Array): string {
  const text =
    typeof bytes === "string"
      ? bytes
      : new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  // JSON strings supplied by a bundle producer must also be losslessly encodable.
  if (/[\uD800-\uDFFF]/u.test(text)) throw new Error("Invalid UTF-8 text (unpaired surrogate).");
  return text;
}

/** Normalize only the specified byte/line-ending/ASCII whitespace conventions. */
export function normalizeSpecMarkdown(bytes: string | Uint8Array): string {
  return decodeSpecText(bytes)
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .replace(/\n*$/, "\n");
}

/** SHA-256 of canonical governance JSON and canonical Markdown, domain-separated. */
export function canonicalSpecDigest(
  specMdBytes: string | Uint8Array,
  meta: Pick<SpecChange, "id" | "kind" | "areas" | "targets" | "refs">,
): string {
  const governance = JSON.stringify({
    id: meta.id,
    kind: meta.kind,
    areas: [...meta.areas].toSorted(),
    targets: [...meta.targets].toSorted(),
    refs: [...(meta.refs ?? [])].toSorted(),
  });
  const digest = createHash("sha256")
    .update("vasco-spec-v1\0")
    .update(governance)
    .update("\0")
    .update(normalizeSpecMarkdown(specMdBytes))
    .digest("hex");
  return `sha256:${digest}`;
}

/** Prefix stored in MODIFIED/REMOVED headings, calculated over the full requirement block. */
export function canonicalRequirementHash(reqMarkdown: string | Uint8Array): string {
  return createHash("sha256").update(normalizeSpecMarkdown(reqMarkdown)).digest("hex").slice(0, 12);
}

/**
 * Amendment intent after the approval supersedes it even if the text has not yet
 * changed (or is later restored). A fresh approval must be newer than the log.
 */
export function deriveSpecState(meta: SpecChange, digest: string): DerivedState {
  if (meta.approved === undefined) return "Draft";
  if (meta.approved.digest !== digest) return "Amended";
  const approvedAt = Date.parse(meta.approved.at);
  if (meta.amendments?.some((entry) => Date.parse(entry.at) >= approvedAt) === true)
    return "Amended";
  return "Approved";
}
