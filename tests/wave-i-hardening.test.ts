/**
 * Wave I hardening regression tests.
 *
 * Covers:
 * - [c392cbe0] Markdown HTML angle-bracket escaping
 * - [641235b7] Markdown flat/jagged tables & nested PAGE maxDepth / cycle guard
 * - [8b78b1a7] Depth caps & cycle guards on assignNodeIds, diff/prepareDiff, emitHTML, renderAscii
 * - [ee170e38] validateCapture hardening, parseCapture non-string guard, ASCII viewport dimension safety
 * - [065cfb4e] Structural path alignment between diff, prepareDiff, renderJSON, and renderJSONFlat
 * - [f4ed43cf] formatDiffForLLM non-identical & truncation formatting
 */

import { describe, it, expect } from "vitest";
import {
  assignNodeIds,
  diff,
  emitHTML,
  emitNodeHTML,
  formatDiffForLLM,
  hashNodeDeep,
  isWebSketchException,
  parseCapture,
  prepareDiff,
  renderAscii,
  renderForLLM,
  renderJSON,
  renderJSONFlat,
  renderNodeAscii,
  renderStructure,
  VALID_TEXT_KINDS,
  validateCapture,
  WebSketchException,
} from "../src/index.js";
import type { DiffResult, UINode } from "../src/index.js";
import { renderMarkdown } from "../src/render/markdown.js";
import { makeCapture, makeNode, makeText } from "./fixtures/index.js";

// =============================================================================
// [c392cbe0] Markdown HTML angle-bracket escaping
// =============================================================================

describe("renderMarkdown HTML angle-bracket escaping", () => {
  it("escapes raw HTML tags in semantic labels", () => {
    const cap = makeCapture(
      makeNode("PAGE", [0, 0, 1, 1] as const, {
        children: [
          makeNode("TEXT", [0, 0, 1, 0.1] as const, {
            semantic: "<script>alert(1)</script>",
          }),
          makeNode("BUTTON", [0, 0.2, 0.3, 0.1] as const, {
            interactive: true,
            semantic: '<img src=x onerror="alert(1)">',
          }),
        ],
      }),
    );

    const md = renderMarkdown(cap);
    expect(md).not.toMatch(/(?<!\\)<script>/);
    expect(md).not.toMatch(/(?<!\\)<\/script>/);
    expect(md).not.toMatch(/(?<!\\)<img /);
    expect(md).toContain("\\<script\\>alert(1)\\</script\\>");
    expect(md).toContain('\\<img src=x onerror="alert(1)"\\>');
  });

  it("escapes raw HTML tags in URL metadata and guards out-of-range timestamps", () => {
    const cap = makeCapture(makeNode("PAGE", [0, 0, 1, 1] as const), {
      url: "https://example.com/?q=<b>xss</b>",
      timestamp_ms: 1e20,
    });

    const md = renderMarkdown(cap, { includeMetadata: true });
    expect(md).not.toContain("<b>xss</b>");
    expect(md).toContain("\\<b\\>xss\\</b\\>");
    expect(md).toContain("**Captured:** unknown");
  });

  it("strips leading blockquote marker while escaping inner angle brackets", () => {
    const cap = makeCapture(
      makeNode("PAGE", [0, 0, 1, 1] as const, {
        children: [
          makeNode("TEXT", [0, 0, 1, 0.1] as const, {
            semantic: "> quoted <span>tag</span>",
          }),
        ],
      }),
    );

    const md = renderMarkdown(cap);
    expect(md).toContain("quoted \\<span\\>tag\\</span\\>");
    expect(md).not.toContain("<span>");
  });
});

// =============================================================================
// [641235b7] Markdown flat/jagged tables & nested PAGE depth limit
// =============================================================================

describe("renderMarkdown flat and jagged tables", () => {
  it("preserves row content for flat tables whose children have no nested cells", () => {
    const cap = makeCapture(
      makeNode("PAGE", [0, 0, 1, 1] as const, {
        children: [
          makeNode("TABLE", [0, 0, 1, 0.5] as const, {
            semantic: "Users",
            children: [
              makeNode("TEXT", [0, 0.1, 1, 0.1] as const, { semantic: "Alice" }),
              makeNode("TEXT", [0, 0.2, 1, 0.1] as const, { semantic: "Bob" }),
              makeNode("TEXT", [0, 0.3, 1, 0.1] as const, { semantic: "Carol" }),
            ],
          }),
        ],
      }),
    );

    const md = renderMarkdown(cap);
    expect(md).toContain("| Column |");
    expect(md).toContain("| Alice |");
    expect(md).toContain("| Bob |");
    expect(md).toContain("| Carol |");
  });

  it("expands header width instead of truncating wider body rows in jagged tables", () => {
    const cap = makeCapture(
      makeNode("PAGE", [0, 0, 1, 1] as const, {
        children: [
          makeNode("TABLE", [0, 0, 1, 0.5] as const, {
            children: [
              makeNode("SECTION", [0, 0, 1, 0.1] as const, {
                children: [
                  makeNode("TEXT", [0, 0, 0.5, 0.1] as const, { semantic: "Name" }),
                  makeNode("TEXT", [0.5, 0, 0.5, 0.1] as const, { semantic: "Role" }),
                ],
              }),
              makeNode("SECTION", [0, 0.1, 1, 0.1] as const, {
                children: [
                  makeNode("TEXT", [0, 0.1, 0.3, 0.1] as const, { semantic: "Ada" }),
                  makeNode("TEXT", [0.3, 0.1, 0.3, 0.1] as const, { semantic: "Admin" }),
                  makeNode("TEXT", [0.6, 0.1, 0.4, 0.1] as const, { semantic: "Active" }),
                ],
              }),
            ],
          }),
        ],
      }),
    );

    const md = renderMarkdown(cap);
    expect(md).toContain("| Name | Role |  |");
    expect(md).toContain("| --- | --- | --- |");
    expect(md).toContain("| Ada | Admin | Active |");
  });

  it("preserves a flat first row when later rows have multiple cells", () => {
    const cap = makeCapture(
      makeNode("PAGE", [0, 0, 1, 1] as const, {
        children: [
          makeNode("TABLE", [0, 0, 1, 0.5] as const, {
            children: [
              makeNode("TEXT", [0, 0, 1, 0.1] as const, { semantic: "Summary Row" }),
              makeNode("SECTION", [0, 0.1, 1, 0.1] as const, {
                children: [
                  makeNode("TEXT", [0, 0.1, 0.5, 0.1] as const, { semantic: "Col A" }),
                  makeNode("TEXT", [0.5, 0.1, 0.5, 0.1] as const, { semantic: "Col B" }),
                ],
              }),
            ],
          }),
        ],
      }),
    );

    const md = renderMarkdown(cap);
    expect(md).toContain("| Column 1 | Column 2 |");
    expect(md).toContain("| Summary Row |  |");
    expect(md).toContain("| Col A | Col B |");
  });
});

describe("renderMarkdown nested PAGE depth limit and cycle guard", () => {
  it("enforces maxDepth across nested PAGE nodes without stack overflow", () => {
    let node: UINode = makeNode("TEXT", [0, 0, 1, 1] as const, { semantic: "Bottom" });
    for (let i = 0; i < 120; i++) {
      node = makeNode("PAGE", [0, 0, 1, 1] as const, { children: [node] });
    }
    const cap = makeCapture(node);

    const bounded = renderMarkdown(cap, { maxDepth: 10 });
    expect(bounded).not.toContain("Bottom");

    const defaultBounded = renderMarkdown(cap);
    expect(defaultBounded).not.toContain("Bottom");
  });

  it("terminates safely on cyclic trees", () => {
    const root = makeNode("PAGE", [0, 0, 1, 1] as const);
    const section = makeNode("SECTION", [0, 0, 1, 1] as const, {
      semantic: "Loop",
      children: [root],
    });
    root.children = [section];

    const md = renderMarkdown(makeCapture(root));
    expect(md).toContain("### Loop");
  });
});

// =============================================================================
// [8b78b1a7] Depth caps & cycle guards on the 4 recursive tree APIs
// =============================================================================

describe("depth caps and cycle guards across recursive tree APIs", () => {
  function makeCyclicPair(): { root: UINode; child: UINode } {
    const root = makeNode("PAGE", [0, 0, 1, 1] as const);
    const child = makeNode("SECTION", [0.1, 0.1, 0.8, 0.8] as const, {
      semantic: "cyclic_child",
      children: [root],
    });
    root.children = [child];
    return { root, child };
  }

  function makeDeepChain(depth: number, role: UINode["role"] = "SECTION"): UINode {
    let node = makeNode("BUTTON", [0.1, 0.1, 0.2, 0.1] as const, {
      interactive: true,
      semantic: "deep_leaf",
    });
    for (let i = 0; i < depth; i++) {
      node = makeNode(role, [0, 0, 1, 1] as const, { children: [node] });
    }
    return makeNode("PAGE", [0, 0, 1, 1] as const, { children: [node] });
  }

  it("assignNodeIds stops safely on cyclic graphs and very deep chains", () => {
    const { root, child } = makeCyclicPair();
    expect(() => assignNodeIds(root)).not.toThrow();
    expect(root.id.length).toBeGreaterThan(0);
    expect(child.id.length).toBeGreaterThan(0);

    const deep = makeDeepChain(700);
    expect(() => assignNodeIds(deep)).not.toThrow();
    expect(deep.id.length).toBeGreaterThan(0);
  });

  it("diff, prepareDiff, and hashNodeDeep stop safely on cyclic and very deep trees", () => {
    const { root } = makeCyclicPair();
    const cyclicCap = makeCapture(root);

    expect(() => hashNodeDeep(root)).not.toThrow();
    const prepared = prepareDiff(cyclicCap);
    expect(prepared.flat.length).toBe(2);
    const selfDiff = diff(cyclicCap, cyclicCap);
    expect(selfDiff.summary.identical).toBe(true);

    // Deeper than both MAX_HASH_DEPTH (1000) and MAX_DIFF_DEPTH (2000)
    const veryDeep = makeCapture(makeDeepChain(2500));
    const deepPrepared = prepareDiff(veryDeep);
    expect(deepPrepared.flat.length).toBeLessThanOrEqual(2001);
    expect(() => diff(veryDeep, veryDeep)).not.toThrow();
  });

  it("emitHTML and emitNodeHTML stop safely on cyclic trees, LIST/TABLE cycles, and deep trees", () => {
    const { root } = makeCyclicPair();
    const html = emitHTML(makeCapture(root));
    expect(html).toContain("<main");
    expect(html).toContain("</main>");

    // LIST and TABLE cycle branches
    const listRoot = makeNode("LIST", [0, 0, 1, 1] as const);
    listRoot.children = [listRoot];
    expect(() => emitNodeHTML(listRoot)).not.toThrow();

    const tableRoot = makeNode("TABLE", [0, 0, 1, 1] as const);
    tableRoot.children = [tableRoot];
    expect(() => emitNodeHTML(tableRoot)).not.toThrow();

    // Deep chain and explicit maxDepth
    const deep = makeDeepChain(700);
    expect(() => emitHTML(makeCapture(deep))).not.toThrow();
    const capped = emitNodeHTML(deep, { maxDepth: 2 });
    expect(capped).not.toContain("deep_leaf");
  });

  it("renderAscii and renderNodeAscii stop safely on cyclic and very deep trees", () => {
    const { root } = makeCyclicPair();
    expect(() => renderAscii(makeCapture(root))).not.toThrow();
    expect(() => renderNodeAscii(root)).not.toThrow();

    // Non-rendered role (TEXT) inside a cycle still unwinds cleanly
    const textA = makeNode("TEXT", [0, 0, 1, 1] as const);
    const textB = makeNode("TEXT", [0, 0, 1, 1] as const, { children: [textA] });
    textA.children = [textB];
    expect(() => renderNodeAscii(textA)).not.toThrow();

    const deep = makeDeepChain(700);
    expect(() => renderAscii(makeCapture(deep))).not.toThrow();
  });
});

// =============================================================================
// [ee170e38] validateCapture, parseCapture, and ASCII viewport hardening
// =============================================================================

describe("validateCapture hardening", () => {
  it("rejects negative, NaN, Infinity, and out-of-range timestamps", () => {
    for (const badTs of [-1, Number.NaN, Number.POSITIVE_INFINITY, 1e20]) {
      const cap = makeCapture(makeNode("PAGE", [0, 0, 1, 1] as const), {
        timestamp_ms: badTs,
      });
      const issues = validateCapture(cap);
      expect(issues.some((i) => i.path === "timestamp_ms")).toBe(true);
    }

    // Boundary 0 is valid
    const epoch = makeCapture(makeNode("PAGE", [0, 0, 1, 1] as const), {
      timestamp_ms: 0,
    });
    expect(validateCapture(epoch)).toHaveLength(0);
  });

  it("rejects negative bbox width or height", () => {
    const negW = makeCapture(makeNode("PAGE", [0, 0, -0.1, 1] as const));
    const issuesW = validateCapture(negW);
    expect(issuesW.some((i) => i.path === "root.bbox[2]")).toBe(true);

    const negH = makeCapture(makeNode("PAGE", [0, 0, 1, -0.5] as const));
    const issuesH = validateCapture(negH);
    expect(issuesH.some((i) => i.path === "root.bbox[3]")).toBe(true);
  });

  it("rejects invalid TextKind values and accepts all VALID_TEXT_KINDS", () => {
    const bad = makeCapture(
      makeNode("PAGE", [0, 0, 1, 1] as const, {
        children: [
          makeNode("TEXT", [0, 0, 0.5, 0.1] as const, {
            text: { kind: "heading" as unknown as "short", len: 5 },
          }),
        ],
      }),
    );
    const issues = validateCapture(bad);
    expect(issues.some((i) => i.path === "root.children[0].text.kind")).toBe(true);

    for (const kind of VALID_TEXT_KINDS) {
      const ok = makeCapture(
        makeNode("PAGE", [0, 0, 1, 1] as const, {
          children: [
            makeNode("TEXT", [0, 0, 0.5, 0.1] as const, {
              text: { kind: kind as "none" | "short" | "sentence" | "paragraph" | "mixed" },
            }),
          ],
        }),
      );
      expect(validateCapture(ok)).toHaveLength(0);
    }
  });
});

describe("parseCapture non-string input guard", () => {
  it("throws structured WebSketchException (WS_INVALID_JSON) instead of raw TypeError", () => {
    const badInputs: unknown[] = [null, undefined, 42, { version: "0.1" }, []];
    for (const input of badInputs) {
      try {
        parseCapture(input as unknown as string);
        expect.unreachable("should have thrown");
      } catch (err) {
        expect(isWebSketchException(err)).toBe(true);
        expect(err).toBeInstanceOf(WebSketchException);
        const ws = (err as WebSketchException).ws;
        expect(ws.code).toBe("WS_INVALID_JSON");
        expect(ws.expected).toBe("string");
      }
    }
  });
});

describe("ASCII renderers viewport dimension safety", () => {
  const cap = makeCapture(
    makeNode("PAGE", [0, 0, 1, 1] as const, {
      children: [makeNode("BUTTON", [0.1, 0.1, 0.3, 0.1] as const, { interactive: true })],
    }),
  );

  it("never throws RangeError on negative, zero, NaN, Infinity, or fractional dimensions", () => {
    const badDims: Array<[number, number]> = [
      [-10, 24],
      [80, -5],
      [0, 24],
      [Number.NaN, 24],
      [80, Number.NaN],
      [Number.POSITIVE_INFINITY, 24],
      [80, Number.NEGATIVE_INFINITY],
    ];

    for (const [width, height] of badDims) {
      expect(renderAscii(cap, { width, height, showLegend: true })).toContain("empty");
      expect(renderNodeAscii(cap.root, { width, height })).toContain("empty");
      expect(renderStructure(cap, width, height)).toContain("empty");
      expect(() => renderForLLM(cap, { width, height })).not.toThrow();
    }

    // Fractional positive dimensions floor cleanly
    const frac = renderAscii(cap, { width: 20.9, height: 6.7 });
    const lines = frac.split("\n");
    expect(lines).toHaveLength(6);
    expect(lines[0]).toHaveLength(20);
  });

  it("renderForLLM handles out-of-range finite timestamp_ms without throwing", () => {
    const badTsCap = makeCapture(cap.root, { timestamp_ms: 1e20 });
    const out = renderForLLM(badTsCap);
    expect(out).toContain("Captured: unknown");
  });
});

// =============================================================================
// [065cfb4e] Cross-module structural path alignment (diff <-> renderJSON)
// =============================================================================

describe("cross-module structural path alignment between diff and renderJSON", () => {
  function buildTree(btnY: number) {
    const input = makeNode("INPUT", [0.1, 0.2, 0.3, 0.05] as const, {
      id: "in-1",
      interactive: true,
      semantic: "email",
    });
    const button = makeNode("BUTTON", [0.1, btnY, 0.2, 0.05] as const, {
      id: "btn-1",
      interactive: true,
      semantic: "submit",
      text: makeText("short", { hash: "h_submit", len: 6 }),
    });
    const form = makeNode("FORM", [0.05, 0.1, 0.5, 0.4] as const, {
      id: "form-1",
      children: [input, button],
    });
    const nav = makeNode("NAV", [0, 0, 1, 0.08] as const, { id: "nav-1" });
    return makeCapture(
      makeNode("PAGE", [0, 0, 1, 1] as const, {
        id: "page-1",
        children: [nav, form],
      }),
    );
  }

  it("prepareDiff flat paths match renderJSON(includePath: true) and renderJSONFlat paths", () => {
    const cap = buildTree(0.3);
    const prepared = prepareDiff(cap);
    const flatPaths = prepared.flat.map((f) => f.path);

    // Collect paths from renderJSON tree in DFS pre-order
    const jsonTree = JSON.parse(renderJSON(cap, { includePath: true })) as {
      path: string;
      children?: Array<{ path: string; children?: Array<{ path: string }> }>;
    };
    const jsonPaths: string[] = [];
    const walk = (n: { path: string; children?: Array<{ path: string; children?: unknown[] }> }) => {
      jsonPaths.push(n.path);
      if (n.children) {
        for (const c of n.children) {
          walk(c as { path: string; children?: Array<{ path: string; children?: unknown[] }> });
        }
      }
    };
    walk(jsonTree);

    expect(flatPaths).toEqual([
      "PAGE",
      "PAGE/NAV[0]",
      "PAGE/FORM[1]",
      "PAGE/FORM[1]/INPUT[0]",
      "PAGE/FORM[1]/BUTTON[1]",
    ]);
    expect(flatPaths).toEqual(jsonPaths);

    // Every renderJSONFlat entry path matches a path in diff's flattened tree
    const flatMenu = renderJSONFlat(cap);
    for (const entry of flatMenu) {
      expect(flatPaths).toContain(entry.path);
    }
  });

  it("diff change paths correlate directly with renderJSONFlat paths", () => {
    const a = buildTree(0.3);
    const b = buildTree(0.6);
    const result = diff(a, b);
    const moved = result.changes.find((c) => c.type === "moved");
    expect(moved).toBeDefined();
    expect(moved!.path).toBe("PAGE/FORM[1]/BUTTON[1]");

    const menuB = renderJSONFlat(b);
    const correlated = menuB.find((e) => e.path === moved!.path);
    expect(correlated).toBeDefined();
    expect(correlated!.role).toBe("BUTTON");
  });
});

// =============================================================================
// [f4ed43cf] formatDiffForLLM non-identical & truncation formatting
// =============================================================================

describe("formatDiffForLLM formatting", () => {
  it("formats non-identical multi-change summaries cleanly", () => {
    const a = makeCapture(
      makeNode("PAGE", [0, 0, 1, 1] as const, {
        children: [
          makeNode("BUTTON", [0.1, 0.1, 0.2, 0.1] as const, {
            interactive: true,
            semantic: "save",
            text: makeText("short", { hash: "old", len: 4 }),
          }),
          makeNode("LINK", [0.5, 0.1, 0.2, 0.1] as const, { interactive: true }),
        ],
      }),
    );
    const b = makeCapture(
      makeNode("PAGE", [0, 0, 1, 1] as const, {
        children: [
          makeNode("BUTTON", [0.2, 0.2, 0.3, 0.15] as const, {
            interactive: false,
            semantic: "save",
            text: makeText("short", { hash: "new", len: 6 }),
          }),
          makeNode("TOAST", [0.7, 0.8, 0.25, 0.1] as const),
        ],
      }),
    );

    const res = diff(a, b);
    const summary = formatDiffForLLM(res);
    expect(summary).toContain("added");
    expect(summary).toContain("removed");
    expect(summary).toContain("moved");
    expect(summary).toContain("resized");
    expect(summary).toContain("text changed");
    expect(summary).toContain("interactive changed");
    expect(summary).toContain("Key changes:");
  });

  it("never emits Infinity when matchBudgetExhausted is set with infinite limit", () => {
    const synthetic: DiffResult = {
      summary: {
        counts: {
          added: 1,
          removed: 0,
          moved: 0,
          resized: 0,
          text_changed: 0,
          interactive_changed: 0,
          role_changed: 0,
          children_changed: 0,
        },
        identical: false,
        fingerprintsMatch: false,
        layoutFingerprintsMatch: false,
        nodeCountA: 2010,
        nodeCountB: 2011,
      },
      changes: [],
      topChanges: [],
      metadata: {
        urlChanged: false,
        viewportChanged: false,
        compilerVersionMatch: true,
      },
      truncation: {
        truncated: true,
        nodeCountA: 2010,
        nodeCountB: 2011,
        limit: Infinity,
        matchBudgetExhausted: true,
      },
    };

    const summary = formatDiffForLLM(synthetic);
    expect(summary).toContain("match candidate budget exhausted");
    expect(summary).not.toContain("Infinity");
  });
});
