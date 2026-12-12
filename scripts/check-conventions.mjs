// Use Bun's built-in Markdown parser for inline links, images, and reference
// links (including titles, escaped punctuation, and fenced examples).
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const root = realpathSync(process.argv[2]);
const conventions = join(root, "conventions");
const conventionLinks = new Map();
const markdownPath = /\.(?:md|markdown|mdown|mkd)$/i;
const binaryPath =
  /\.(?:png|jpe?g|gif|webp|avif|bmp|ico|tiff?|pdf|zip|gz|tgz|tar|bz2|xz|zst|7z|rar|bin|exe|dll|so|dylib|o|a|class|jar|wasm|woff2?|ttf|otf|mp[34]|m4[av]|wav|ogg|webm|mov|flac|db|sqlite3?|docx?|xlsx?|pptx?)$/i;
const statuses = new Set(["draft", "current", "deprecated", "historical"]);
const forbidden = [
  [
    "private repository or fleet identifier",
    // Qualified phrases such as compatibility matrix are ordinary prose.
    /(?<![a-z0-9])(?:columbus|carrack|suger|zion|cowboy|vasco-harness|(?<!\b(?:compatibility|support|build|test|feature|runtime|ci)[ \t]+)matrix)(?![a-z0-9])/i,
  ],
  ["internal requirement alias", /\bCR-\d+\b/i],
  [
    "legacy private environment",
    /\b(?:COLUMBUS|LATTICE|LASSO)_(?:ROOT|WORKTREE_ROOT|SESSION_WORKTREE_ROOT|CONFIG|MACHINE_ID|DEPLOYMENT_REVISION_FILE)\b/i,
  ],
  ["private infrastructure path", /(?:\/home\/|\/Users\/|\/srv\/storage\/|machines\/<id>\/nixos)/],
  ["private hostname", /\b[a-z0-9-]+\.(?:local|lan|internal|corp|home\.arpa)\b/i],
  [
    "private network address",
    /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/,
  ],
  [
    "host-specific interaction primitive",
    /\b(?:AskUserQuestion|RequestUserInput|request_user_input|CreateSessionDialog|DesktopArtifactBrowser|DesktopDocReview|useReviewTarget|SpecMetadataCard|Cockpit v4)\b/i,
  ],
];
const legacyRootEnvironment =
  /\b(?:COLUMBUS|LATTICE|LASSO)_(?:ROOT|WORKTREE_ROOT|SESSION_WORKTREE_ROOT)\b/g;
// Preserve existing regression inputs, not entire files or diagnostic categories.
// These fixtures deliberately exercise legacy identifiers, aliases and host paths.
const legacyAliasFixture = /\(CR-13\)|"CR-13"/g;
const hygieneExceptions = new Map([
  // Name the affected downstream consumer only in the release migration note.
  ["CHANGELOG.md", [/^  Matrix workspace discovery, the Controller spec-review decoder/m]],
  [
    "tests/dsl.test.ts",
    [
      /\["matrix", "vasco"\]/g,
      /"columbus:chg-invalid!"/g,
      /name: "columbus", runtimes: \["codex"\], spec: \{ version: 1 \}/g,
    ],
  ],
  [
    "tests/examples.test.ts",
    [
      /^  "(?:COLUMBUS|LATTICE|LASSO)_ROOT",$/gm,
      /"Matrix workspace discovery"/,
      /"Private alias: CR-7\\n"/g,
    ],
  ],
  ["tests/spec-cli.test.ts", [legacyAliasFixture]],
  ["tests/workspace-and-cli.test.ts", [legacyRootEnvironment]],
  ["tests/spec-core.test.ts", [legacyAliasFixture]],
  [
    "tests/unified-check.test.ts",
    [
      /"\[web\]\(https:\/\/example\.invalid\/home\/help#fragment\)"/g,
      /"User directory: \/Users\/sample-user\/work"/g,
    ],
  ],
]);
let failed = false;
let fileCount = 0;
let linkCount = 0;

function issue(file, message) {
  console.error(`conventions-check: ${relative(root, file)}: ${message}`);
  failed = true;
}

function checkHygiene(file, source) {
  // The workspace CLI names the retired root variables it rejects, and its
  // tests exercise them. Never allow them in packaged guidance.
  const path = relative(root, file);
  if (path === "src/core/root.ts" || path === "src/core/worktree.ts") {
    source = source.replace(legacyRootEnvironment, "");
  }
  for (const fixture of hygieneExceptions.get(path) ?? []) {
    source = source.replace(fixture, "");
  }
  if (path === "scripts/check-conventions.mjs") {
    // Scan this script too, excluding only its own exact pattern definitions.
    const definitions = new Set([
      ...forbidden.map(([, pattern]) => pattern),
      legacyRootEnvironment,
      ...[...hygieneExceptions.values()].flat(),
    ]);
    for (const pattern of definitions) source = source.replace(pattern.toString(), "");
  }
  for (const [category, pattern] of forbidden) {
    if (pattern.test(source)) issue(file, category);
  }
}

function checkTarget(tree, file, destination) {
  if (/^file:/i.test(destination)) {
    issue(file, "local file URL is not a portable relative link");
    return;
  }
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(destination)) return;
  const raw = destination.split(/[?#]/, 1)[0];
  if (!raw) return; // intra-document anchor
  linkCount++;
  try {
    const path = decodeURIComponent(raw.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\]^`_{|}~])/g, "$1"));
    if (isAbsolute(path) || path.includes("\\") || path.includes("\0"))
      throw new Error("not a relative path");
    const target = realpathSync(resolve(dirname(file), path));
    const inside = relative(tree, target);
    if (isAbsolute(inside) || inside === ".." || inside.startsWith(".." + sep))
      throw new Error("link escapes knowledge-base tree");
    if (!lstatSync(target).isFile()) throw new Error("not a regular file");
    return target;
  } catch {
    issue(file, `broken or escaping relative Markdown link: ${JSON.stringify(destination)}`);
  }
}

function checkFrontmatter(file, source) {
  const lines = source.split(/\r\n|\n|\r/);
  const end = lines.findIndex((line, i) => i > 0 && /^(?:---|\.\.\.)[ \t]*$/.test(line));
  if (!/^---[ \t]*$/.test(lines[0]) || end < 0) {
    issue(file, "missing or unterminated YAML frontmatter (expected a description)");
    return source;
  }
  try {
    // Keep the packaged checker independent of src/ and Git. Bun provides
    // both YAML and Markdown parsers in the same pinned runtime.
    const fields = Bun.YAML.parse(lines.slice(1, end).join("\n"));
    if (
      fields === null ||
      typeof fields !== "object" ||
      Array.isArray(fields) ||
      !Object.hasOwn(fields, "description") ||
      typeof fields.description !== "string" ||
      fields.description.trim() === ""
    )
      issue(file, "frontmatter requires a non-empty description string scalar");
    if (fields && Object.hasOwn(fields, "status") && !statuses.has(fields.status))
      issue(file, "frontmatter status must be draft, current, deprecated, or historical");
  } catch {
    issue(file, "invalid YAML frontmatter");
  }
  // Metadata is not navigation: link-looking descriptions are not edges.
  return lines.slice(end + 1).join("\n");
}

function checkConventionIndex() {
  const index = join(conventions, "INDEX.md");
  if (!conventionLinks.has(index)) {
    issue(index, "missing conventions/INDEX.md");
    return;
  }
  const seen = new Set();
  const pending = [index];
  while (pending.length > 0) {
    const file = pending.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const target of conventionLinks.get(file) ?? []) pending.push(target);
  }
  for (const file of conventionLinks.keys()) {
    if (!seen.has(file)) issue(file, "Markdown file is unreachable from conventions/INDEX.md");
  }
}

function inspect(file, tree) {
  fileCount++;
  const bytes = readFileSync(file);
  const isConvention = tree === conventions;
  let source;
  if (isConvention) {
    if (binaryPath.test(file) || bytes.includes(0)) {
      issue(file, "binary file is not allowed in conventions/ (expected plain text)");
      return;
    }
    try {
      source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      issue(file, "conventions/ requires valid UTF-8 plain text");
      return;
    }
  } else source = bytes.toString("utf8");
  checkHygiene(file, relative(root, file) + "\n" + source);
  if (tree && markdownPath.test(file)) {
    const edges = isConvention ? new Set() : undefined;
    if (edges) {
      conventionLinks.set(file, edges);
      source = checkFrontmatter(file, source);
    }
    Bun.markdown.render(source, {
      link: (_text, { href }) => {
        const target = checkTarget(tree, file, href);
        if (target !== undefined && markdownPath.test(target)) edges?.add(target);
        return "";
      },
      image: (_text, { src }) => {
        checkTarget(tree, file, src);
        return "";
      },
    });
  }
}

function walk(dir, tree) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isSymbolicLink()) issue(file, "symlinks are not portable reference material");
    else if (entry.isDirectory()) walk(file, tree);
    else if (entry.isFile()) inspect(file, tree);
    else issue(file, "expected a regular file or directory");
  }
}

for (const name of ["conventions", "examples"]) {
  const tree = join(root, name);
  if (!existsSync(tree) || !lstatSync(tree).isDirectory())
    issue(tree, "missing knowledge-base directory");
  else walk(tree, tree);
}
checkConventionIndex();
// The wrapped share directory contains only the two knowledge-base trees.
// At source verification time also enforce hygiene in product guidance,
// specs, plugins, implementation, tests, and repository tooling.
for (const name of ["plugins", "docs", "src", "specs", "tests", "site", "scripts", ".github"]) {
  const tree = join(root, name);
  if (existsSync(tree)) {
    if (lstatSync(tree).isDirectory()) walk(tree, undefined);
    else issue(tree, "expected a regular directory");
  }
}
for (const name of ["README.md", "AGENTS.md", "SECURITY.md", "CHANGELOG.md", "CONTRIBUTING.md"]) {
  const file = join(root, name);
  if (existsSync(file)) {
    if (lstatSync(file).isFile()) inspect(file, undefined);
    else issue(file, "expected a regular file");
  }
}
if (!failed) console.log(`conventions-check ok (${fileCount} files, ${linkCount} relative links)`);
process.exitCode = failed ? 1 : 0;
