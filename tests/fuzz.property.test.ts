import { describe, it, expect } from "vitest";
import fc from "fast-check";
import {
  ROLES,
  BBOX_QUANT_STEP,
  VALID_EVENT_TYPES,
  VALID_STATE_ACCESS_KINDS,
  VALID_STATE_SCOPES,
  VALID_STYLE_INTENT_TOKENS,
  VALID_DENSITIES,
  VALID_SIZES,
  VALID_PATTERN_KINDS,
  normalizeText,
  hashSync,
  createTextSignalSync,
  quantizeBbox,
  bboxSimilarity,
  nodeSimilarity,
  hashNodeShallow,
  hashNodeDeep,
  fingerprintCapture,
  fingerprintLayout,
  assignNodeIds,
  findById,
  flattenNodes,
  getPath,
  getParent,
  validateCapture,
  isValidCapture,
  assertValidCapture,
  parseCapture,
  isWebSketchException,
  formatWebSketchError,
  diff,
  prepareDiff,
  formatDiff,
  formatDiffJson,
  formatDiffForLLM,
  renderAscii,
  renderForLLM,
  renderJSON,
  renderJSONFlat,
  emitHTML,
  type BBox01,
  type EventType,
  type HandlerSignal,
  type BindingSignal,
  type StateAccessKind,
  type StateSignal,
  type StyleIntentToken,
  type StyleIntent,
  type PatternKind,
  type PatternSignal,
  type TextSignal,
  type UINode,
  type UIRole,
  type WebSketchCapture,
} from "../src/index.js";
import { renderMarkdown } from "../src/codegen/index.js";

const SEED = 20261208;

// =============================================================================
// Arbitraries for valid WebSketch IR structures
// =============================================================================

const coord01Arb = fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true });

const bboxArb: fc.Arbitrary<BBox01> = fc
  .tuple(coord01Arb, coord01Arb, coord01Arb, coord01Arb)
  .map(([x, y, w, h]) => [x, y, w, h] as const);

const roleArb: fc.Arbitrary<UIRole> = fc.constantFrom(...ROLES);
const nonPageRoleArb: fc.Arbitrary<UIRole> = fc.constantFrom(
  ...ROLES.filter((r) => r !== "PAGE"),
);

const eventTypeArb: fc.Arbitrary<EventType> = fc.constantFrom(
  ...([...VALID_EVENT_TYPES] as EventType[]),
);

const stateAccessArb: fc.Arbitrary<StateAccessKind> = fc.constantFrom(
  ...([...VALID_STATE_ACCESS_KINDS] as StateAccessKind[]),
);

const stateScopeArb: fc.Arbitrary<"local" | "global" | "url"> = fc.constantFrom(
  ...([...VALID_STATE_SCOPES] as Array<"local" | "global" | "url">),
);

const styleTokenArb: fc.Arbitrary<StyleIntentToken> = fc.constantFrom(
  ...([...VALID_STYLE_INTENT_TOKENS] as StyleIntentToken[]),
);

const densityArb: fc.Arbitrary<"compact" | "normal" | "spacious"> = fc.constantFrom(
  ...([...VALID_DENSITIES] as Array<"compact" | "normal" | "spacious">),
);

const sizeArb: fc.Arbitrary<"xs" | "sm" | "md" | "lg" | "xl"> = fc.constantFrom(
  ...([...VALID_SIZES] as Array<"xs" | "sm" | "md" | "lg" | "xl">),
);

const patternKindArb: fc.Arbitrary<PatternKind> = fc.constantFrom(
  ...([...VALID_PATTERN_KINDS] as PatternKind[]),
);

const shortStringArb = fc.string({ minLength: 1, maxLength: 40 });

const textSignalArb: fc.Arbitrary<TextSignal> = fc
  .string({ minLength: 0, maxLength: 240 })
  .map((raw) => createTextSignalSync(raw));

const handlerSignalArb: fc.Arbitrary<HandlerSignal> = fc
  .record({
    event: eventTypeArb,
    intent: shortStringArb,
    target: fc.option(shortStringArb, { nil: undefined }),
  })
  .map(({ event, intent, target }) =>
    target !== undefined ? { event, intent, target } : { event, intent },
  );

const bindingSignalArb: fc.Arbitrary<BindingSignal> = fc.record({
  property: shortStringArb,
  expression: shortStringArb,
});

const stateSignalArb: fc.Arbitrary<StateSignal> = fc
  .record({
    key: shortStringArb,
    access: stateAccessArb,
    scope: fc.option(stateScopeArb, { nil: undefined }),
  })
  .map(({ key, access, scope }) =>
    scope !== undefined ? { key, access, scope } : { key, access },
  );

const styleIntentArb: fc.Arbitrary<StyleIntent> = fc
  .record({
    tokens: fc.array(styleTokenArb, { minLength: 1, maxLength: 4 }),
    density: fc.option(densityArb, { nil: undefined }),
    size: fc.option(sizeArb, { nil: undefined }),
  })
  .map(({ tokens, density, size }) => ({
    tokens,
    ...(density !== undefined ? { density } : {}),
    ...(size !== undefined ? { size } : {}),
  }));

const patternSignalArb: fc.Arbitrary<PatternSignal> = fc
  .record({
    kind: patternKindArb,
    name: fc.option(shortStringArb, { nil: undefined }),
    variant: fc.option(shortStringArb, { nil: undefined }),
    slot: fc.option(shortStringArb, { nil: undefined }),
  })
  .map(({ kind, name, variant, slot }) => ({
    kind,
    ...(name !== undefined ? { name } : {}),
    ...(variant !== undefined ? { variant } : {}),
    ...(slot !== undefined ? { slot } : {}),
  }));

function makeNodeArb(maxDepth: number, rootIsPage: boolean): fc.Arbitrary<UINode> {
  const chosenRoleArb = rootIsPage ? fc.constant<UIRole>("PAGE") : nonPageRoleArb;
  const childrenArb =
    maxDepth <= 0
      ? fc.constant<UINode[] | undefined>(undefined)
      : fc.option(
          fc.array(
            makeNodeArb(maxDepth - 1, false),
            { minLength: 0, maxLength: 4 },
          ),
          { nil: undefined },
        );

  return fc
    .record({
      id: fc.string({ minLength: 0, maxLength: 24 }),
      role: chosenRoleArb,
      bbox: bboxArb,
      interactive: fc.boolean(),
      visible: fc.boolean(),
      enabled: fc.option(fc.boolean(), { nil: undefined }),
      semantic: fc.option(shortStringArb, { nil: undefined }),
      name_hash: fc.option(
        fc.string({ minLength: 1, maxLength: 24 }).map((s) => hashSync(s)),
        { nil: undefined },
      ),
      text: fc.option(textSignalArb, { nil: undefined }),
      handlers: fc.option(fc.array(handlerSignalArb, { minLength: 1, maxLength: 3 }), {
        nil: undefined,
      }),
      bindings: fc.option(fc.array(bindingSignalArb, { minLength: 1, maxLength: 3 }), {
        nil: undefined,
      }),
      state: fc.option(fc.array(stateSignalArb, { minLength: 1, maxLength: 3 }), {
        nil: undefined,
      }),
      style: fc.option(styleIntentArb, { nil: undefined }),
      pattern: fc.option(patternSignalArb, { nil: undefined }),
      children: childrenArb,
    })
    .map((raw) => {
      const node: UINode = {
        id: raw.id,
        role: raw.role,
        bbox: raw.bbox,
        interactive: raw.interactive,
        visible: raw.visible,
      };
      if (raw.enabled !== undefined) node.enabled = raw.enabled;
      if (raw.semantic !== undefined) node.semantic = raw.semantic;
      if (raw.name_hash !== undefined) node.name_hash = raw.name_hash;
      if (raw.text !== undefined) node.text = raw.text;
      if (raw.handlers !== undefined) node.handlers = raw.handlers;
      if (raw.bindings !== undefined) node.bindings = raw.bindings;
      if (raw.state !== undefined) node.state = raw.state;
      if (raw.style !== undefined) node.style = raw.style;
      if (raw.pattern !== undefined) node.pattern = raw.pattern;
      if (raw.children !== undefined && raw.children.length > 0) {
        node.children = raw.children;
      }
      return node;
    });
}

const validCaptureArb: fc.Arbitrary<WebSketchCapture> = fc
  .record({
    url: fc.webUrl(),
    timestamp_ms: fc.integer({ min: 0, max: 4_102_444_800_000 }),
    w_px: fc.integer({ min: 320, max: 3840 }),
    h_px: fc.integer({ min: 240, max: 2160 }),
    options_hash: fc.string({ minLength: 4, maxLength: 16 }).map((s) => hashSync(s)),
    root: makeNodeArb(2, true),
  })
  .map(({ url, timestamp_ms, w_px, h_px, options_hash, root }) => ({
    version: "0.1",
    url,
    timestamp_ms,
    viewport: {
      w_px,
      h_px,
      aspect: w_px / h_px,
    },
    compiler: {
      name: "websketch-ir",
      version: "0.1",
      options_hash,
    },
    root,
  }));

// =============================================================================
// Property Fuzz Suites
// =============================================================================

describe("property-based fuzzing (fast-check)", () => {
  describe("text normalization & FNV-1a hashing invariants", () => {
    it("normalizeText is idempotent and invariant to surrounding whitespace & case", () => {
      fc.assert(
        fc.property(
          fc.string({ maxLength: 300 }),
          fc.constantFrom(" ", "\t", "\n", "\r\n", "\u200B", "\uFEFF"),
          (s, pad) => {
            const once = normalizeText(s);
            const twice = normalizeText(once);
            expect(twice).toBe(once);

            const decorated = `${pad}${pad}${s.toUpperCase()}${pad}`;
            expect(normalizeText(decorated)).toBe(once);
            expect(createTextSignalSync(decorated).hash).toBe(
              createTextSignalSync(s).hash,
            );
          },
        ),
        { seed: SEED, numRuns: 150 },
      );
    });

    it("hashSync always returns a 16-char lowercase hex FNV-1a digest", () => {
      fc.assert(
        fc.property(fc.string({ maxLength: 500 }), (s) => {
          const digest = hashSync(s);
          expect(digest).toMatch(/^[0-9a-f]{16}$/);
          expect(hashSync(s)).toBe(digest);
        }),
        { seed: SEED + 1, numRuns: 150 },
      );
    });
  });

  describe("schema validator & untrusted JSON parser fuzzing", () => {
    it("every generated valid capture validates cleanly and round-trips through JSON + parseCapture", () => {
      fc.assert(
        fc.property(validCaptureArb, (capture) => {
          expect(validateCapture(capture)).toEqual([]);
          expect(isValidCapture(capture)).toBe(true);

          const json = JSON.stringify(capture);
          const parsed = parseCapture(json);
          expect(fingerprintCapture(parsed)).toBe(fingerprintCapture(capture));
          expect(fingerprintLayout(parsed)).toBe(fingerprintLayout(capture));
        }),
        { seed: SEED + 2, numRuns: 100 },
      );
    });

    it("parseCapture never leaks raw exceptions on arbitrary untrusted strings", () => {
      fc.assert(
        fc.property(fc.string({ maxLength: 2048 }), (rawInput) => {
          try {
            const cap = parseCapture(rawInput);
            expect(isValidCapture(cap)).toBe(true);
          } catch (err) {
            expect(isWebSketchException(err)).toBe(true);
            if (isWebSketchException(err)) {
              expect(err.ws.code.startsWith("WS_")).toBe(true);
              expect(formatWebSketchError(err.ws).length).toBeGreaterThan(0);
            }
          }
        }),
        { seed: SEED + 3, numRuns: 200 },
      );
    });

    it("validateCapture never throws on arbitrary values and assertValidCapture throws only WebSketchException", () => {
      fc.assert(
        fc.property(fc.anything({ maxDepth: 4 }), (value) => {
          const issues = validateCapture(value);
          expect(Array.isArray(issues)).toBe(true);

          if (issues.length === 0) {
            expect(assertValidCapture(value)).toBe(value);
          } else {
            try {
              assertValidCapture(value);
              expect.unreachable("assertValidCapture should throw when issues > 0");
            } catch (err) {
              expect(isWebSketchException(err)).toBe(true);
            }
          }
        }),
        { seed: SEED + 4, numRuns: 200 },
      );
    });

    it("parseCapture neutralizes __proto__ / constructor / prototype pollution payloads", () => {
      fc.assert(
        fc.property(validCaptureArb, shortStringArb, (capture, marker) => {
          const baseJson = JSON.stringify(capture);
          const injected = baseJson.replace(
            '"role":"PAGE"',
            `"role":"PAGE","__proto__":{"polluted":${JSON.stringify(marker)}},"constructor":{"prototype":{"polluted":${JSON.stringify(marker)}}}`,
          );

          const parsed = parseCapture(injected);
          expect(isValidCapture(parsed)).toBe(true);
          expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
        }),
        { seed: SEED + 5, numRuns: 60 },
      );
    });
  });

  describe("geometry, similarity & fingerprinting invariants", () => {
    it("quantizeBbox is idempotent and bboxSimilarity / nodeSimilarity are symmetric and bounded in [0, 1]", () => {
      const singleNodeArb = makeNodeArb(0, false);
      fc.assert(
        fc.property(singleNodeArb, singleNodeArb, (a, b) => {
          const q1 = quantizeBbox(a.bbox);
          const q2 = quantizeBbox(q1);
          for (let i = 0; i < 4; i++) {
            expect(q2[i]).toBeCloseTo(q1[i], 9);
          }

          // Sub-step jitter around quantized center collapses to identical quantized bbox
          const jittered: BBox01 = [
            q1[0] + BBOX_QUANT_STEP * 0.2,
            q1[1] - BBOX_QUANT_STEP * 0.2,
            q1[2] + BBOX_QUANT_STEP * 0.1,
            q1[3] - BBOX_QUANT_STEP * 0.1,
          ];
          const qJittered = quantizeBbox(jittered);
          for (let i = 0; i < 4; i++) {
            expect(qJittered[i]).toBeCloseTo(q1[i], 9);
          }

          const bSimAB = bboxSimilarity(a.bbox, b.bbox);
          const bSimBA = bboxSimilarity(b.bbox, a.bbox);
          expect(Number.isFinite(bSimAB)).toBe(true);
          expect(bSimAB).toBeGreaterThanOrEqual(0);
          expect(bSimAB).toBeLessThanOrEqual(1);
          expect(bSimAB).toBeCloseTo(bSimBA, 12);
          if (
            a.bbox[2] === 0 ||
            a.bbox[3] === 0 ||
            (a.bbox[2] >= 1e-6 && a.bbox[3] >= 1e-6)
          ) {
            expect(bboxSimilarity(a.bbox, a.bbox)).toBeCloseTo(1, 9);
          }

          const nSimAB = nodeSimilarity(a, b);
          const nSimBA = nodeSimilarity(b, a);
          expect(Number.isFinite(nSimAB)).toBe(true);
          expect(nSimAB).toBeGreaterThanOrEqual(0);
          expect(nSimAB).toBeLessThanOrEqual(1);
          expect(nSimAB).toBeCloseTo(nSimBA, 12);
          if (
            a.bbox[2] === 0 ||
            a.bbox[3] === 0 ||
            (a.bbox[2] >= 1e-6 && a.bbox[3] >= 1e-6)
          ) {
            expect(nodeSimilarity(a, a)).toBeGreaterThanOrEqual(0.75);
            if (a.text?.hash && (!a.pattern || Boolean(a.pattern.name))) {
              expect(nodeSimilarity(a, a)).toBeCloseTo(1, 9);
            }
          }
        }),
        { seed: SEED + 6, numRuns: 120 },
      );
    });

    it("hashNodeShallow/Deep are order-invariant to handler/state/style arrays and fingerprintLayout ignores text changes", () => {
      fc.assert(
        fc.property(validCaptureArb, fc.string({ minLength: 1, maxLength: 80 }), (capture, newText) => {
          const cloned: WebSketchCapture = JSON.parse(JSON.stringify(capture)) as WebSketchCapture;
          for (const node of flattenNodes(cloned.root)) {
            if (node.handlers) node.handlers.reverse();
            if (node.state) node.state.reverse();
            if (node.style) node.style.tokens.reverse();
          }
          expect(hashNodeShallow(cloned.root)).toBe(hashNodeShallow(capture.root));
          expect(hashNodeDeep(cloned.root)).toBe(hashNodeDeep(capture.root));
          expect(fingerprintCapture(cloned)).toBe(fingerprintCapture(capture));

          // Mutating text & name_hash across every node must preserve fingerprintLayout
          const relabeled: WebSketchCapture = JSON.parse(JSON.stringify(capture)) as WebSketchCapture;
          for (const node of flattenNodes(relabeled.root)) {
            node.text = createTextSignalSync(newText);
            node.name_hash = hashSync(newText);
          }
          expect(fingerprintLayout(relabeled)).toBe(fingerprintLayout(capture));
        }),
        { seed: SEED + 7, numRuns: 80 },
      );
    });
  });

  describe("diff engine, tree addressability & renderer invariants", () => {
    it("diff is reflexive on identical captures and prepared diffs match raw diffs", () => {
      fc.assert(
        fc.property(validCaptureArb, validCaptureArb, (capA, capB) => {
          const selfDiff = diff(capA, capA);
          expect(selfDiff.summary.identical).toBe(true);
          expect(selfDiff.changes).toHaveLength(0);
          expect(selfDiff.summary.fingerprintsMatch).toBe(true);
          expect(selfDiff.summary.layoutFingerprintsMatch).toBe(true);
          expect(formatDiffForLLM(selfDiff)).toBe("No changes detected.");

          const rawDiff = diff(capA, capB);
          const prepDiff = diff(prepareDiff(capA), prepareDiff(capB));
          expect(prepDiff.summary).toEqual(rawDiff.summary);
          expect(prepDiff.changes.length).toBe(rawDiff.changes.length);

          const totalCounted = Object.values(rawDiff.summary.counts).reduce(
            (acc, c) => acc + c,
            0,
          );
          expect(totalCounted).toBe(rawDiff.changes.length);
          expect(rawDiff.summary.nodeCountA).toBe(flattenNodes(capA.root).length);
          expect(rawDiff.summary.nodeCountB).toBe(flattenNodes(capB.root).length);
          expect(formatDiff(rawDiff)).toContain("WebSketch IR Diff Report");
          expect(() => JSON.parse(formatDiffJson(rawDiff))).not.toThrow();
        }),
        { seed: SEED + 8, numRuns: 60 },
      );
    });

    it("tree traversal, content-addressed IDs, and HTML/ASCII/JSON/Markdown emitters preserve structure and escape hostile strings", () => {
      const hostileArb = fc.constantFrom(
        `"><script>alert(1)</script>`,
        `foo" onclick="evil()`,
        `&lt;img src=x onerror=alert(1)&gt;`,
        `bad attr=1`,
      );

      fc.assert(
        fc.property(validCaptureArb, hostileArb, (capture, hostile) => {
          const working: WebSketchCapture = JSON.parse(JSON.stringify(capture)) as WebSketchCapture;
          working.root.semantic = hostile;
          working.root.bindings = [{ property: hostile, expression: hostile }];
          working.root.handlers = [{ event: "click", intent: hostile }];
          assignNodeIds(working.root);

          const allNodes = flattenNodes(working.root);
          for (const node of allNodes) {
            expect(node.id.startsWith("/")).toBe(true);
            expect(findById(working.root, node.id)).toBeDefined();

            const path = getPath(working.root, node);
            expect(path).toBeDefined();
            let cursor: UINode = working.root;
            for (const idx of path ?? []) {
              cursor = cursor.children![idx];
            }
            expect(cursor).toBe(node);

            if (node === working.root) {
              expect(getParent(working.root, node)).toBeUndefined();
            } else {
              const parent = getParent(working.root, node);
              expect(parent?.children).toContain(node);
            }
          }

          const html = emitHTML(working, { fullDocument: true });
          expect(html).not.toContain("<script>");
          expect(emitHTML(working, { fullDocument: true })).toBe(html);

          const jsonStr = renderJSON(working, {
            includeHandlers: true,
            includeBindings: true,
            includeState: true,
            includePath: true,
            includeId: true,
          });
          const parsedJson = JSON.parse(jsonStr) as { role: string };
          expect(parsedJson.role).toBe(working.root.role);

          const flat = renderJSONFlat(working);
          expect(Array.isArray(flat)).toBe(true);

          expect(renderAscii(working).length).toBeGreaterThan(0);
          expect(renderForLLM(working).length).toBeGreaterThan(0);
          expect(renderMarkdown(working, { includeMetadata: true }).length).toBeGreaterThan(0);
        }),
        { seed: SEED + 9, numRuns: 60 },
      );
    });
  });
});
