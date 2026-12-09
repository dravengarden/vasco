import { describe, expect, test } from "bun:test";
import { markdownSlice, parseLineAnchor, scanMarkdown } from "../src/doc/scanner.ts";

describe("independent documentation Markdown scanner", () => {
  test("line-1 YAML frontmatter has exact spans, scalar values and string lists", () => {
    const source =
      "\uFEFF" +
      [
        "---",
        'description: "A # useful: description" # comment',
        "status: current",
        "category: guide",
        "title: 'Reader''s guide'",
        "areas: [core, 'ui, display', \"with spaces\"] # list",
        "tags:",
        '  - "one # two"',
        "  - three # comment",
        "flags: []",
        "summary: >-",
        "  A folded",
        "  description.",
        "# ignored [not a link](no.md)",
        "...",
        "Heading",
        "=======",
        "",
        "Second heading",
        "--------------",
        "Text",
      ].join("\r\n");
    const doc = scanMarkdown(source);
    expect(doc.lineCount).toBe(21);
    expect(doc.frontmatter).toEqual({
      startLine: 1,
      endLine: 15,
      fields: {
        description: "A # useful: description",
        status: "current",
        category: "guide",
        title: "Reader's guide",
        areas: ["core", "ui, display", "with spaces"],
        tags: ["one # two", "three"],
        flags: [],
        summary: "A folded description.",
      },
    });
    expect(doc.headings).toEqual([
      { level: 1, text: "Heading", slug: "heading", startLine: 16, endLine: 21, lineCount: 6 },
      {
        level: 2,
        text: "Second heading",
        slug: "second-heading",
        startLine: 19,
        endLine: 21,
        lineCount: 3,
      },
    ]);
    expect(doc.links).toEqual([]);
    expect(markdownSlice(source, doc, { startLine: 1, endLine: 15 })).toBe(
      source.slice(0, source.indexOf("Heading")),
    );
    expect(markdownSlice(source, doc, { startLine: 20, endLine: 21 })).toBe(
      "--------------\r\nText",
    );
  });

  test("closing --- is metadata, not a setext heading; noninitial and unclosed delimiters are Markdown", () => {
    const yaml = scanMarkdown("---\nstatus: draft\n---\n# Actual\n");
    expect(yaml.frontmatter?.endLine).toBe(3);
    expect(yaml.headings.map((heading) => heading.text)).toEqual(["Actual"]);
    expect(scanMarkdown("---\n# Actual\n").frontmatter).toBe(undefined);
    expect(scanMarkdown("---\n# Actual\n").headings[0]?.startLine).toBe(2);
    const plain = scanMarkdown("\nTitle\n---\ntext\n");
    expect(plain.frontmatter).toBe(undefined);
    expect(plain.headings[0]?.level).toBe(2);
    const multi = scanMarkdown("A multi-line\nsetext heading\n===\ntext\n");
    expect(multi.headings[0]?.text).toBe("A multi-line setext heading");
    expect(multi.headings[0]?.startLine).toBe(1);
    expect(multi.headings[0]?.endLine).toBe(4);
    expect(scanMarkdown("").lineCount).toBe(0);
    expect(scanMarkdown("x\n\n").lineCount).toBe(2);
  });

  test("section hierarchy and GitHub slugs retain Unicode/underscores, strip formatting and deduplicate", () => {
    const doc = scanMarkdown(
      [
        "# **Café** _Über_ 中文 42 😄!",
        "## A [linked](some.md) `code_name` &amp; ~~old~~ ##",
        "### Repeat",
        "four",
        "## Repeat-1",
        "## Repeat",
        "## Repeat",
        "## Emoji 👩‍💻 heading  with spaces",
        "## foo_bar __bold__ `_literal_`",
        "## [Reference *label*][ref]",
        "",
        "[ref]: <path.md>",
        "# Next",
      ].join("\n"),
    );
    expect(doc.headings.map(({ slug }) => slug)).toEqual([
      "café-über-中文-42-",
      "a-linked-code_name--old",
      "repeat",
      "repeat-1",
      "repeat-2",
      "repeat-3",
      "emoji--heading--with-spaces",
      "foo_bar-bold-_literal_",
      "reference-label",
      "next",
    ]);
    expect(doc.headings[0]?.endLine).toBe(12);
    expect(doc.headings[1]?.endLine).toBe(4);
    expect(doc.headings[2]?.lineCount).toBe(2);
    expect(doc.headings[9]?.lineCount).toBe(1);
    expect(doc.links.map(({ target }) => target)).toEqual(["some.md", "path.md"]);
    const collision = scanMarkdown("# a\n# a\n# a-1\n# a\n");
    expect(collision.headings.map(({ slug }) => slug)).toEqual(["a", "a-1", "a-1-1", "a-2"]);
  });

  test("literal fenced/indented blocks, including nested list and quote fences, cannot create headings or links", () => {
    const doc = scanMarkdown(
      [
        "# Real",
        "",
        "````md",
        "### fake",
        "```",
        "[bad](one.md)",
        "~~~~",
        "````not-a-close",
        "[bad](two.md)",
        "`````",
        "",
        "~~~ js",
        "### fake",
        "```",
        "[bad](three.md)",
        "~~~~",
        "",
        "    # hidden",
        "    [bad](four.md)",
        "",
        "\t[bad](five.md)",
        "",
        "1. item",
        "2. ```",
        "   [bad](six.md)",
        "   ```",
        "   [good](ordered.md)",
        "",
        "- > ````",
        "  > ### fake",
        "  > [bad](seven.md)",
        "  > ```",
        "  > [bad](eight.md)",
        "  > ````",
        "  > [good](nested.md)",
        "",
        "> ~~~",
        "> [bad](nine.md)",
        "# Unquoted",
        "",
        "[good](last.md)",
        "",
        "    <!-- vasco:auto-index:start -->",
        "    <a id='hidden'></a>",
        "",
        "```",
        "[bad](unterminated.md)",
      ].join("\n"),
    );
    expect(doc.headings.map(({ text }) => text)).toEqual(["Real", "Unquoted"]);
    expect(doc.links.map(({ target }) => target)).toEqual(["ordered.md", "nested.md", "last.md"]);
    expect(doc.anchors).toEqual([]);
    expect(doc.autoIndexSpans).toEqual([]);
    // Four spaces cannot start a code block in the middle of a paragraph.
    expect(scanMarkdown("paragraph\n    [still prose](visible.md)\n").links[0]?.target).toBe(
      "visible.md",
    );
  });

  test("all seven CommonMark HTML block classes suppress Markdown; type 7 does not interrupt paragraphs", () => {
    const blocks = [
      ["<script>", "</script>"],
      ["<textarea>", "</textarea>"],
      ["<!-- comment", "-->"],
      ["<?instruction", "?>"],
      ["<!DOCTYPE", ">"],
      ["<!doctype", ">"],
      ["<![CDATA[", "]]>"],
      ["<div class='sample'>", "</div>"],
      ['<custom-element data-x="y">', "</custom-element>"],
    ] as const;
    for (const [open, close] of blocks) {
      const doc = scanMarkdown(
        [
          "# Before",
          "",
          open,
          "### hidden",
          "[bad](hidden.md)",
          "<a id='inside'></a>",
          close,
          "",
          "# After",
          "[good](visible.md)",
        ].join("\n"),
      );
      expect(doc.headings.map(({ text }) => text)).toEqual(["Before", "After"]);
      expect(doc.links.map(({ target }) => target)).toEqual(["visible.md"]);
      expect(doc.anchors).toEqual(
        open.startsWith("<div") || open.startsWith("<custom")
          ? [{ name: "inside", startLine: 6, endLine: 6 }]
          : [],
      );
    }
    for (const open of ["<div>", "<custom>"]) {
      const doc = scanMarkdown(
        open + "\n</" + open.slice(1) + "\n[bad](not-until-blank.md)\n\n[good](ok.md)",
      );
      expect(doc.links.map(({ target }) => target)).toEqual(["ok.md"]);
    }
    const paragraph = scanMarkdown("Paragraph\n<custom>\n[good](ok.md)\n");
    expect(paragraph.links[0]?.target).toBe("ok.md");
    const interrupted = scanMarkdown("Paragraph\n<div>\n[bad](hidden.md)\n");
    expect(interrupted.links).toEqual([]);
    const inline = scanMarkdown(
      'text <!-- [bad](hidden.md) --> <span title="[bad](attr.md)">text</span> [good](ok.md)',
    );
    expect(inline.links.map(({ target }) => target)).toEqual(["ok.md"]);
    const raw = scanMarkdown(
      [
        "<div>",
        "<!-- <a id='comment'></a> -->",
        "<script>const value = \"<a id='script'>\";</script>",
        "<a",
        "  name='explicit'></a>",
        "[bad](not-markdown.md)",
        "</div>",
      ].join("\n"),
    );
    expect(raw.anchors).toEqual([{ name: "explicit", startLine: 4, endLine: 5 }]);
    expect(raw.links).toEqual([]);
  });

  test("inline and forward reference links handle titles, nested/escaped parentheses, angles, percent decoding and source lines", () => {
    const source = [
      "[balanced](a(b(c)d).md \"A title\") [escape](a\\(b\\).md 'Another title')",
      "[angle](<a path (one).md#L10-L20>) [encoded](file%20name.md#caf%C3%A9)",
      "[multi](",
      "  <second%20path.md>",
      '  "On another line")',
      "[ref][Mixed CASE] [collapsed][] [shortcut] [Straße]",
      "[duplicate][Mixed case]",
      "",
      "> [!NOTE]",
      "> [quoted][mixed case]",
      "> [inline](quote.md)",
      "lazy [continued](lazy.md)",
      "",
      "[mixed case]: <ref%20file.md>",
      '  "Reference title"',
      "[MIXED CASE]: wrong.md",
      "[collapsed]: collapsed.md",
      "[shortcut]: shortcut.md",
      "[STRASSE]: unicode.md",
      "",
      "[escaped \\[bracket\\]](escaped.md)",
      "[nested [brackets]](nested.md)",
      "[outer [inner](inner.md)](not-a-link.md)",
      "[![image](image.png)](outer.md)",
      "[external](https://example.invalid/guide)",
      "",
      "[missing][undefined] \\[escape](not-a-link.md)",
    ].join("\n");
    const doc = scanMarkdown(source);
    expect(doc.links.map(({ target }) => target)).toEqual([
      "a(b(c)d).md",
      "a(b).md",
      "a path (one).md#L10-L20",
      "file name.md#café",
      "second path.md",
      "ref file.md",
      "collapsed.md",
      "shortcut.md",
      "unicode.md",
      "ref file.md",
      "ref file.md",
      "quote.md",
      "lazy.md",
      "escaped.md",
      "nested.md",
      "inner.md",
      "outer.md",
      "image.png",
      "https://example.invalid/guide",
    ]);
    expect(doc.links[0]?.title).toBe("A title");
    expect(doc.links[1]?.title).toBe("Another title");
    expect(doc.links[4]).toEqual({
      label: "multi",
      destination: "second%20path.md",
      title: "On another line",
      kind: "inline",
      target: "second path.md",
      startLine: 3,
      endLine: 5,
    });
    expect(doc.links[5]?.title).toBe("Reference title");
    expect(doc.links[10]?.startLine).toBe(10);
    expect(doc.links[12]?.startLine).toBe(12);
    expect(doc.links[13]?.label).toBe("escaped [bracket]");
    expect(doc.links[17]?.image).toBe(true);
    expect(doc.body.some(({ text }) => text.includes("wrong.md"))).toBe(false);
  });

  test("balanced inline backtick spans of any length suppress links/anchors even across lines", () => {
    const doc = scanMarkdown(
      [
        "before `` [bad](one.md) ` [bad](two.md) `` [good](one.md)",
        "triple ``` [bad](three.md) <a id='bad'>",
        "continued `` [bad](four.md) ``` [good](two.md)",
        "Unclosed ```` [good](three.md)",
        "Also \\`` [good](four.md)", // escaped first tick, remaining one has no close
        "",
        "[`code label`](five.md)",
      ].join("\n"),
    );
    expect(doc.links.map(({ target }) => target)).toEqual([
      "one.md",
      "two.md",
      "three.md",
      "four.md",
      "five.md",
    ]);
    expect(doc.anchors).toEqual([]);
    expect(doc.links[4]?.label).toBe("code label");
  });

  test("explicit HTML anchors and managed marker spans, but not literal imitations", () => {
    const doc = scanMarkdown(
      [
        "# Heading",
        '<a id="custom"></a>',
        "<a NAME='legacy' id=both></a>",
        '<a title="id=not-a-name" name="real">',
        "",
        "<!-- vasco:auto-index:start -->",
        "- [Heading](#heading)",
        "<!-- vasco:auto-index:end -->",
        "",
        "```",
        "<a id='fake'></a>",
        "<!-- vasco:auto-index:start -->",
        "<!-- vasco:auto-index:end -->",
        "```",
        "",
        "<!-- vasco:auto-index:start -->",
        "[a](#legacy)",
        "<!-- vasco:auto-index:end -->",
        "<!-- vasco:auto-index:start -->", // no matching end
      ].join("\n"),
    );
    expect(doc.anchors).toEqual([
      { name: "custom", startLine: 2, endLine: 2 },
      { name: "legacy", startLine: 3, endLine: 3 },
      { name: "both", startLine: 3, endLine: 3 },
      { name: "real", startLine: 4, endLine: 4 },
    ]);
    expect(doc.autoIndexSpans).toEqual([
      { startLine: 6, endLine: 8 },
      { startLine: 16, endLine: 18 },
    ]);
    expect(doc.links.map(({ target }) => target)).toEqual(["#heading", "#legacy"]);
    const standalone = scanMarkdown('\n<a id="standalone">\n</a>\n\n# Title\n');
    expect(standalone.anchors).toEqual([{ name: "standalone", startLine: 2, endLine: 2 }]);
    expect(standalone.headings.map(({ slug }) => slug)).toEqual(["title"]);
    expect(parseLineAnchor("L10")).toEqual({ startLine: 10, endLine: 10 });
    expect(parseLineAnchor("L10-L20")).toEqual({ startLine: 10, endLine: 20 });
    for (const invalid of ["l10", "L0", "L1-L0", "L20-L10", "L1-10", "L1-L9007199254740992", "L01"])
      expect(parseLineAnchor(invalid)).toBe(undefined);
  });
});
