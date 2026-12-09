// Use Bun's built-in Markdown parser for inline links, images, and reference
// links (including titles, escaped punctuation, and fenced examples).
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const root = realpathSync(process.argv[2]);
const forbidden = [
  [
    "private repository or fleet identifier",
    /(?<![a-z0-9])(?:columbus|carrack|suger|zion|cowboy|matrix|vasco-harness)(?![a-z0-9])/i,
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
let failed = false;
let fileCount = 0;
let linkCount = 0;

function issue(file, message) {
  console.error(`conventions-check: ${relative(root, file)}: ${message}`);
  failed = true;
}

function checkHygiene(file, source) {
  // Only the already-supported workspace CLI root environment fallbacks are
  // allowed to retain legacy names. Never leak them into packaged guidance.
  const path = relative(root, file);
  if (path === "src/core/root.ts" || path === "src/core/worktree.ts") {
    source = source.replace(
      /\b(?:COLUMBUS|LATTICE|LASSO)_(?:ROOT|WORKTREE_ROOT|SESSION_WORKTREE_ROOT)\b/g,
      "",
    );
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
  } catch {
    issue(file, `broken or escaping relative Markdown link: ${JSON.stringify(destination)}`);
  }
}

function inspect(file, tree) {
  fileCount++;
  const source = readFileSync(file, "utf8");
  checkHygiene(file, relative(root, file) + "\n" + source);
  if (tree && file.endsWith(".md")) {
    Bun.markdown.render(source, {
      link: (_text, { href }) => {
        checkTarget(tree, file, href);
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
// The wrapped share directory contains only the two knowledge-base trees.
// At source verification time also enforce hygiene in the published product
// guidance, plugins, and implementation.
for (const name of ["plugins", "docs", "src"]) {
  const tree = join(root, name);
  if (existsSync(tree)) {
    if (lstatSync(tree).isDirectory()) walk(tree, undefined);
    else issue(tree, "expected a regular directory");
  }
}
for (const name of ["README.md", "AGENTS.md", "SECURITY.md"]) {
  const file = join(root, name);
  if (existsSync(file)) {
    if (lstatSync(file).isFile()) inspect(file, undefined);
    else issue(file, "expected a regular file");
  }
}
if (!failed) console.log(`conventions-check ok (${fileCount} files, ${linkCount} relative links)`);
process.exitCode = failed ? 1 : 0;
