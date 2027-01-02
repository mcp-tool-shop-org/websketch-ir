import { describe, it, expect } from "vitest";
import {
  hashSync,
  hashNodeShallow,
  hashNodeDeep,
  fingerprintCapture,
  fingerprintLayout,
  nodeSimilarity,
  prepareDiff,
  diff,
  formatDiffForLLM,
} from "../src/index.js";
import type { PreparedCapture, UINode } from "../src/index.js";
import { analyzeCaptureTree } from "../src/hash.js";
import { makeCapture, makeNode, makeText } from "./fixtures/index.js";
import { loginPage, loginPageModified, minimal } from "./fixtures/captures.js";

/** Reference BigInt FNV-1a 64-bit over UTF-16 code units for exactness checks. */
function referenceBigIntFnv1a64(text: string): string {
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < text.length; i++) {
    hash ^= BigInt(text.charCodeAt(i));
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash.toString(16).padStart(16, "0");
}

describe("fnv1a64 16-bit limb implementation exactness", () => {
  it("matches BigInt FNV-1a 64-bit bit-for-bit across diverse UTF-16 inputs", () => {
    const samples = [
      "",
      "a",
      "foobar",
      "r:BUTTON\0b:0.100,0.200,0.300,0.050\0i:1\0v:1",
      "\u0000\u00ff\u0100\u7fff\u8000\uffff",
      "Hello 世界 🚀✨ — café naïve",
      "x".repeat(4096),
    ];
    for (const s of samples) {
      expect(hashSync(s)).toBe(referenceBigIntFnv1a64(s));
    }
  });
});

describe("hashNodeDeep tied-sibling stability and depth cap", () => {
  it("is order-independent across 200 tied siblings with identical bboxes", () => {
    const children: UINode[] = [];
    for (let i = 0; i < 200; i++) {
      children.push(
        makeNode("CARD", [0.1, 0.1, 0.2, 0.1] as const, {
          semantic: `item_${i}`,
          text: makeText("short", { hash: `h_${i}`, len: 5 }),
        })
      );
    }
    const fwd = makeNode("LIST", [0, 0, 1, 1] as const, { children });
    const rev = makeNode("LIST", [0, 0, 1, 1] as const, {
      children: [...children].reverse(),
    });
    expect(hashNodeDeep(fwd)).toBe(hashNodeDeep(rev));
  });

  it("handles single-child nodes identically with explicit options", () => {
    const child = makeNode("BUTTON", [0.2, 0.3, 0.1, 0.05] as const, {
      interactive: true,
      text: makeText("short", { hash: "abc", len: 3 }),
    });
    const parent = makeNode("FORM", [0, 0, 1, 1] as const, { children: [child] });
    const expected = hashSync(`${hashNodeShallow(parent)}|c:[${hashNodeShallow(child)}]`);
    expect(hashNodeDeep(parent)).toBe(expected);
    expect(hashNodeDeep(parent, { includeText: false })).toBe(
      hashSync(
        `${hashNodeShallow(parent, { includeText: false })}|c:[${hashNodeShallow(child, { includeText: false })}]`
      )
    );
  });

  it("caps deep hashing past MAX_HASH_DEPTH without overflowing", () => {
    let node = makeNode("TEXT", [0, 0, 1, 1] as const, { semantic: "leaf" });
    for (let d = 0; d < 1005; d++) {
      node = makeNode("SECTION", [0, 0, 1, 1] as const, { children: [node] });
    }
    const capture = makeCapture(node);
    const analysis = analyzeCaptureTree(capture);
    expect(analysis.flat).toHaveLength(1006);
    expect(analysis.fingerprint).toBe(fingerprintCapture(capture));
    expect(analysis.layoutFingerprint).toBe(fingerprintLayout(capture));
  });
});

describe("nodeSimilarity optional-field fast paths", () => {
  it("scores handlers, state, and style tokens consistently without regressions", () => {
    const base = makeNode("BUTTON", [0.1, 0.1, 0.2, 0.1] as const, { interactive: true });
    const singleHandlerA = makeNode("BUTTON", [0.1, 0.1, 0.2, 0.1] as const, {
      interactive: true,
      handlers: [{ event: "click", intent: "submit" }],
    });
    const singleHandlerB = makeNode("BUTTON", [0.1, 0.1, 0.2, 0.1] as const, {
      interactive: true,
      handlers: [{ event: "focus", intent: "highlight" }],
    });
    const multiHandlerA = makeNode("BUTTON", [0.1, 0.1, 0.2, 0.1] as const, {
      interactive: true,
      handlers: [
        { event: "focus", intent: "highlight" },
        { event: "click", intent: "submit" },
      ],
    });
    const multiHandlerB = makeNode("BUTTON", [0.1, 0.1, 0.2, 0.1] as const, {
      interactive: true,
      handlers: [
        { event: "click", intent: "submit" },
        { event: "focus", intent: "highlight" },
      ],
    });
    const multiHandlerC = makeNode("BUTTON", [0.1, 0.1, 0.2, 0.1] as const, {
      interactive: true,
      handlers: [
        { event: "click", intent: "submit" },
        { event: "blur", intent: "clear" },
      ],
    });

    // Single handler match > single handler mismatch > one-sided handler
    expect(nodeSimilarity(singleHandlerA, singleHandlerA)).toBeGreaterThan(
      nodeSimilarity(singleHandlerA, singleHandlerB)
    );
    expect(nodeSimilarity(singleHandlerA, base)).toBeLessThan(
      nodeSimilarity(singleHandlerA, singleHandlerA)
    );
    // Multi-handler set match independent of order
    expect(nodeSimilarity(multiHandlerA, multiHandlerB)).toBeCloseTo(
      nodeSimilarity(multiHandlerA, multiHandlerA),
      10
    );
    expect(nodeSimilarity(multiHandlerA, multiHandlerC)).toBeLessThan(
      nodeSimilarity(multiHandlerA, multiHandlerB)
    );

    // State key and style token Jaccard overlap
    const richA = makeNode("CARD", [0, 0, 0.5, 0.5] as const, {
      state: [
        { key: "user", access: "read" },
        { key: "theme", access: "read" },
      ],
      style: { tokens: ["elevated", "primary"] },
    });
    const richB = makeNode("CARD", [0, 0, 0.5, 0.5] as const, {
      state: [
        { key: "user", access: "read" },
        { key: "cart", access: "write" },
      ],
      style: { tokens: ["elevated", "muted"] },
    });
    const richSim = nodeSimilarity(richA, richB);
    expect(richSim).toBeGreaterThan(0.5);
    expect(richSim).toBeLessThan(nodeSimilarity(richA, richA));
  });
});

describe("single-pass analyzeCaptureTree and prepareDiff layoutFingerprint", () => {
  it("matches standalone fingerprintCapture and fingerprintLayout even with tied text-differing siblings", () => {
    const capture = makeCapture(
      makeNode("PAGE", [0, 0, 1, 1] as const, {
        children: [
          makeNode("TEXT", [0.1, 0.1, 0.3, 0.1] as const, {
            semantic: "b",
            text: makeText("short", { hash: "zzz", len: 3 }),
          }),
          makeNode("TEXT", [0.1, 0.1, 0.3, 0.1] as const, {
            semantic: "a",
            text: makeText("short", { hash: "aaa", len: 3 }),
          }),
        ],
      })
    );

    const prepared = prepareDiff(capture);
    expect(prepared.fingerprint).toBe(fingerprintCapture(capture));
    expect(prepared.layoutFingerprint).toBe(fingerprintLayout(capture));

    // Legacy PreparedCapture objects omitting layoutFingerprint remain supported
    const legacyPrepared: PreparedCapture = {
      capture: loginPage,
      flat: prepareDiff(loginPage).flat,
      fingerprint: fingerprintCapture(loginPage),
    };
    const res = diff(legacyPrepared, prepareDiff(loginPageModified));
    const rawRes = diff(loginPage, loginPageModified);
    expect(res.summary).toEqual(rawRes.summary);
    expect(res.changes).toEqual(rawRes.changes);
  });

  it("preserves full node counts under maxDiffNodes truncation and formats LLM notice", () => {
    const res = diff(loginPage, loginPageModified, { maxDiffNodes: 2 });
    expect(res.summary.nodeCountA).toBe(prepareDiff(loginPage).flat.length);
    expect(res.summary.nodeCountB).toBe(prepareDiff(loginPageModified).flat.length);
    expect(res.truncation?.limit).toBe(2);
    expect(formatDiffForLLM(res)).toContain("(truncated at 2 nodes)");
  });

  it("matches identical 2,500-node captures in O(N) without budget exhaustion", () => {
    const children: UINode[] = [];
    for (let i = 0; i < 2500; i++) {
      children.push(
        makeNode("CARD", [(i % 50) * 0.02, Math.floor(i / 50) * 0.02, 0.015, 0.015] as const, {
          semantic: `cell_${i}`,
          style: { tokens: ["primary"] },
        })
      );
    }
    const capA = makeCapture(makeNode("PAGE", [0, 0, 1, 1] as const, { children }));
    const capB = makeCapture(
      makeNode("PAGE", [0, 0, 1, 1] as const, {
        children: children.map((c) => ({ ...c, bbox: [...c.bbox] as [number, number, number, number] })),
      })
    );

    const result = diff(capA, capB);
    expect(result.summary.identical).toBe(true);
    expect(result.summary.fingerprintsMatch).toBe(true);
    expect(result.summary.layoutFingerprintsMatch).toBe(true);
    expect(result.changes).toHaveLength(0);
    expect(result.truncation).toBeUndefined();
  });

  it("detects isolated edits in a 2,500-node capture without spurious diffs", () => {
    const makeGrid = (tweakedIndex?: number) => {
      const children: UINode[] = [];
      for (let i = 0; i < 2500; i++) {
        children.push(
          makeNode("CARD", [(i % 50) * 0.02, Math.floor(i / 50) * 0.02, 0.015, 0.015] as const, {
            semantic: `cell_${i}`,
            text: makeText("short", {
              hash: i === tweakedIndex ? "changed_hash" : `h_${i}`,
              len: 5,
            }),
          })
        );
      }
      return makeCapture(makeNode("PAGE", [0, 0, 1, 1] as const, { children }));
    };

    const result = diff(makeGrid(), makeGrid(1234));
    expect(result.summary.identical).toBe(false);
    expect(result.summary.counts.text_changed).toBe(1);
    expect(result.summary.counts.added).toBe(0);
    expect(result.summary.counts.removed).toBe(0);
    expect(result.truncation).toBeUndefined();
  });

  it("handles non-finite bboxes safely and reports budget exhaustion cleanly in formatDiffForLLM", () => {
    const nanCap = makeCapture(
      makeNode("PAGE", [0, 0, 1, 1] as const, {
        children: [makeNode("BUTTON", [NaN, 0.1, 0.2, 0.1] as const, { interactive: true })],
      })
    );
    const nanDiff = diff(nanCap, minimal);
    expect(nanDiff.summary.counts.removed).toBe(1);

    // 2,010 distinct unmatched CARD nodes on each side exceed BUCKET_CANDIDATE_BUDGET (2,000,000)
    const makeDistinctCards = (offsetX: number) =>
      makeCapture(
        makeNode("PAGE", [0, 0, 1, 1] as const, {
          children: Array.from({ length: 2010 }, (_, i) =>
            makeNode("CARD", [offsetX + (i % 100) * 0.004, Math.floor(i / 100) * 0.04, 0.003, 0.03] as const, {
              semantic: `s_${offsetX}_${i}`,
            })
          ),
        })
      );

    const exhausted = diff(makeDistinctCards(0), makeDistinctCards(0.5));
    expect(exhausted.truncation?.matchBudgetExhausted).toBe(true);
    const llm = formatDiffForLLM(exhausted);
    expect(llm).toContain("match candidate budget exhausted");
    expect(llm).not.toContain("Infinity");
  });
});
