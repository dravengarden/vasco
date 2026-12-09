// Non-destructive Markdown edits and snapshot-checked multi-file replacements.
import { readRepoText, replaceRepoText } from "./filesystem.ts";
import { markdownLines, scanMarkdown } from "./markdown.ts";

export interface TextEdit {
  readonly path: string;
  readonly before: string;
  readonly after: string;
}

export interface LineEdit {
  /** Zero-based start and exclusive end line in the original document. */
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

interface PhysicalLine {
  readonly text: string;
  readonly eol: string;
}

/** Preserve untouched lines' exact BOM and line endings. */
export function editMarkdown(text: string, edits: readonly LineEdit[]): string {
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const source = text.slice(bom.length);
  const parts = source.split(/(\r\n|\r|\n)/);
  const lines: PhysicalLine[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i] ?? "";
    if (i === parts.length - 1 && line === "") break;
    lines.push({ text: line, eol: parts[i + 1] ?? "" });
  }
  const eol = source.match(/\r\n|\r|\n/)?.[0] ?? "\n";
  let before = lines.length;
  for (const edit of [...edits].toSorted((a, b) => b.start - a.start || b.end - a.end)) {
    if (edit.start < 0 || edit.end < edit.start || edit.end > before)
      throw new Error("Overlapping or invalid Markdown edits.");
    const replacement = markdownLines(edit.replacement).map((line) => ({ text: line, eol }));
    const previous = lines[edit.start - 1];
    if (replacement.length > 0 && previous !== undefined && previous.eol === "") {
      lines[edit.start - 1] = { ...previous, eol };
    }
    lines.splice(edit.start, edit.end - edit.start, ...replacement);
    before = edit.start;
  }
  return bom + lines.map((line) => line.text + line.eol).join("");
}

/** Insert new delta blocks in the Delta section, or append a new Delta section. */
export function appendDeltaBlocks(text: string, blocks: readonly string[]): string {
  const lines = scanMarkdown(text);
  const delta = lines.findIndex(
    (line) => line.heading?.level === 2 && line.heading.text === "Delta",
  );
  let end = lines.length;
  if (delta >= 0) {
    for (let i = delta + 1; i < lines.length; i++) {
      const heading = lines[i]?.heading;
      if (heading !== undefined && heading.level <= 2) {
        end = i;
        break;
      }
    }
  }
  const prefix = delta < 0 ? "\n## Delta\n\n" : "\n";
  const replacement = prefix + blocks.map((block) => block.replace(/\n*$/, "\n")).join("\n") + "\n";
  return editMarkdown(text, [{ start: end, end, replacement }]);
}

export function assertSnapshots(root: string, edits: readonly TextEdit[]): void {
  for (const edit of edits) {
    if (readRepoText(root, edit.path) !== edit.before)
      throw new Error(`Spec file changed since inspection: ${edit.path}.`);
  }
}

/** Roll back only our still-identical edits on failure, never concurrent user edits. */
export function rollbackEdits(root: string, applied: readonly TextEdit[]): void {
  for (const edit of [...applied].toReversed()) {
    replaceRepoText(root, edit.path, edit.after, edit.before);
  }
}

export function applyTextEdits(root: string, edits: readonly TextEdit[]): readonly TextEdit[] {
  assertSnapshots(root, edits);
  const applied: TextEdit[] = [];
  try {
    for (const edit of edits) {
      if (edit.before === edit.after) continue;
      replaceRepoText(root, edit.path, edit.before, edit.after);
      applied.push(edit);
    }
    return applied;
  } catch (error) {
    rollbackEdits(root, applied);
    throw error;
  }
}
