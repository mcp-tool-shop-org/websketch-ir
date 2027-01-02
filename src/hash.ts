/**
 * WebSketch IR v0.1 - Node Hashing
 *
 * Structural fingerprinting for nodes and captures.
 * Used for:
 * - Fast equality checks
 * - Content-addressed node IDs
 * - Diff matching
 *
 * **Algorithm versioning note:** The current implementation uses the
 * hash function from `text.ts` (FNV-1a 64-bit). Changing the algorithm
 * would invalidate every existing fingerprint and content-addressed ID.
 * If a migration is ever needed, prefix hashes with a version tag
 * (e.g. `v1:abc123`) so consumers can detect and handle mixed corpora.
 */

import type { BBox01, UINode, WebSketchCapture } from "./grammar.js";
import { BBOX_QUANT_STEP } from "./grammar.js";
import { hashSync } from "./text.js";

// =============================================================================
// Bbox Quantization
// =============================================================================

/**
 * Quantize a bbox value to reduce noise from subpixel differences.
 * Default step: 0.001 (1px at 1000px viewport)
 */
export function quantizeBbox(bbox: BBox01, step: number = BBOX_QUANT_STEP): BBox01 {
  return [
    Math.round(bbox[0] / step) * step,
    Math.round(bbox[1] / step) * step,
    Math.round(bbox[2] / step) * step,
    Math.round(bbox[3] / step) * step,
  ] as BBox01;
}

/**
 * Convert bbox to string for hashing.
 */
export function bboxToString(bbox: BBox01, precision: number = 3): string {
  return bbox.map((v) => v.toFixed(precision)).join(",");
}

// =============================================================================
// Node Hashing
// =============================================================================

/**
 * Options for node hashing.
 */
export interface HashOptions {
  /** Include text_hash in structural hash (default: true) */
  includeText?: boolean;
  /** Include name_hash in structural hash (default: true) */
  includeName?: boolean;
  /** Include z-index in hash (default: false, since it's often noisy) */
  includeZ?: boolean;
  /** Include handler intents in hash (default: true) */
  includeHandlers?: boolean;
  /** Include binding signals in hash (default: false) */
  includeBindings?: boolean;
  /** Include state signals in hash (default: true) */
  includeState?: boolean;
  /** Include style intent tokens in hash (default: false — visual noise) */
  includeStyle?: boolean;
  /** Include pattern signals in hash (default: true) */
  includePattern?: boolean;
}

const DEFAULT_HASH_OPTIONS: Required<HashOptions> = {
  includeText: true,
  includeName: true,
  includeZ: false,
  includeHandlers: true,
  includeBindings: false,
  includeState: true,
  includeStyle: false,
  includePattern: true,
};

const LAYOUT_HASH_OPTIONS: Required<HashOptions> = {
  ...DEFAULT_HASH_OPTIONS,
  includeText: false,
  includeName: false,
};

function resolveHashOptions(options?: HashOptions): Required<HashOptions> {
  if (!options) return DEFAULT_HASH_OPTIONS;
  return {
    includeText: options.includeText ?? DEFAULT_HASH_OPTIONS.includeText,
    includeName: options.includeName ?? DEFAULT_HASH_OPTIONS.includeName,
    includeZ: options.includeZ ?? DEFAULT_HASH_OPTIONS.includeZ,
    includeHandlers: options.includeHandlers ?? DEFAULT_HASH_OPTIONS.includeHandlers,
    includeBindings: options.includeBindings ?? DEFAULT_HASH_OPTIONS.includeBindings,
    includeState: options.includeState ?? DEFAULT_HASH_OPTIONS.includeState,
    includeStyle: options.includeStyle ?? DEFAULT_HASH_OPTIONS.includeStyle,
    includePattern: options.includePattern ?? DEFAULT_HASH_OPTIONS.includePattern,
  };
}

/**
 * Format a quantized bbox string directly without intermediate array allocation.
 */
function quantizedBboxString(bbox: BBox01): string {
  const b0 = (Math.round(bbox[0] / BBOX_QUANT_STEP) * BBOX_QUANT_STEP).toFixed(3);
  const b1 = (Math.round(bbox[1] / BBOX_QUANT_STEP) * BBOX_QUANT_STEP).toFixed(3);
  const b2 = (Math.round(bbox[2] / BBOX_QUANT_STEP) * BBOX_QUANT_STEP).toFixed(3);
  const b3 = (Math.round(bbox[3] / BBOX_QUANT_STEP) * BBOX_QUANT_STEP).toFixed(3);
  return `${b0},${b1},${b2},${b3}`;
}

/**
 * Internal shallow hash using pre-resolved options.
 */
function hashNodeShallowResolved(node: UINode, opts: Required<HashOptions>): string {
  // Build deterministic string representation
  const parts: string[] = [
    `r:${node.role}`,
    `b:${quantizedBboxString(node.bbox)}`,
    `i:${node.interactive ? 1 : 0}`,
    `v:${node.visible ? 1 : 0}`,
  ];

  if (node.enabled !== undefined) {
    parts.push(`e:${node.enabled ? 1 : 0}`);
  }

  if (node.semantic) {
    parts.push(`s:${node.semantic}`);
  }

  if (opts.includeText && node.text?.hash) {
    parts.push(`t:${node.text.hash.slice(0, 16)}`); // Truncate for efficiency
  }

  if (opts.includeName && node.name_hash) {
    parts.push(`n:${node.name_hash.slice(0, 16)}`);
  }

  if (opts.includeZ && node.z !== undefined) {
    parts.push(`z:${node.z}`);
  }

  // Handler intents (sorted for determinism)
  if (opts.includeHandlers && node.handlers && node.handlers.length > 0) {
    const hParts = [...node.handlers]
      .sort((a, b) => a.event.localeCompare(b.event) || a.intent.localeCompare(b.intent))
      .map((h) => `${h.event}:${h.intent}${h.target ? `→${h.target}` : ""}`);
    parts.push(`h:[${hParts.join(",")}]`);
  }

  // Binding signals (sorted for determinism)
  if (opts.includeBindings && node.bindings && node.bindings.length > 0) {
    const bParts = [...node.bindings]
      .sort((a, b) => a.property.localeCompare(b.property))
      .map((b) => `${b.property}=${b.expression}`);
    parts.push(`bd:[${bParts.join(",")}]`);
  }

  // State signals (sorted for determinism)
  if (opts.includeState && node.state && node.state.length > 0) {
    const sParts = [...node.state]
      .sort((a, b) => a.key.localeCompare(b.key) || a.access.localeCompare(b.access))
      .map((s) => `${s.key}:${s.access}${s.scope ? `@${s.scope}` : ""}`);
    parts.push(`st:[${sParts.join(",")}]`);
  }

  // Style intent tokens (sorted for determinism)
  if (opts.includeStyle && node.style?.tokens && node.style.tokens.length > 0) {
    const tParts = [...node.style.tokens].sort();
    const extras: string[] = [];
    if (node.style.density) extras.push(`d:${node.style.density}`);
    if (node.style.size) extras.push(`sz:${node.style.size}`);
    const suffix = extras.length > 0 ? `|${extras.join(",")}` : "";
    parts.push(`si:[${tParts.join(",")}${suffix}]`);
  }

  // Pattern signal (kind + optional name/variant/slot)
  if (opts.includePattern && node.pattern) {
    const pParts = [`k:${node.pattern.kind}`];
    if (node.pattern.name) pParts.push(`n:${node.pattern.name}`);
    if (node.pattern.variant) pParts.push(`v:${node.pattern.variant}`);
    if (node.pattern.slot) pParts.push(`sl:${node.pattern.slot}`);
    parts.push(`pt:[${pParts.join(",")}]`);
  }

  return hashSync(parts.join("\0"));
}

/**
 * Compute structural hash for a node (without children).
 */
export function hashNodeShallow(node: UINode, options?: HashOptions): string {
  return hashNodeShallowResolved(node, resolveHashOptions(options));
}

/**
 * Maximum recursion depth for {@link hashNodeDeep}. A defensive ceiling that
 * matches the validator's spirit: well-formed UI trees are nowhere near this
 * deep, so a tree exceeding it indicates a cycle or pathological input. Hitting
 * the cap stops recursion (the over-deep subtree contributes only its shallow
 * hash) rather than overflowing the stack.
 */
const MAX_HASH_DEPTH = 1000;

/**
 * Coerce a coordinate to a finite, comparable value: non-finite (NaN/Infinity)
 * sorts last deterministically instead of producing implementation-defined order.
 */
function finiteCoord(c: number): number {
  return Number.isFinite(c) ? c : Infinity;
}

interface ChildSortEntry {
  child: UINode;
  y: number;
  x: number;
  shallow: string | undefined;
}

function hashNodeDeepResolved(
  node: UINode,
  opts: Required<HashOptions>,
  depth: number,
  ancestors: WeakSet<UINode>,
  precomputedShallow?: string,
): string {
  const shallowHash = precomputedShallow ?? hashNodeShallowResolved(node, opts);

  if (
    depth >= MAX_HASH_DEPTH ||
    !node.children ||
    node.children.length === 0 ||
    ancestors.has(node)
  ) {
    return shallowHash;
  }

  ancestors.add(node);
  try {
    const children = node.children;
    if (children.length === 1) {
      const childHash = hashNodeDeepResolved(children[0], opts, depth + 1, ancestors);
      return hashSync(`${shallowHash}|c:[${childHash}]`);
    }

    // Sort children by position for deterministic ordering, lazily memoizing
    // each child's shallow hash so tied siblings are never hashed more than once
    // across comparator calls and recursive hashing.
    const entries = new Array<ChildSortEntry>(children.length);
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      entries[i] = {
        child,
        y: finiteCoord(child.bbox[1]),
        x: finiteCoord(child.bbox[0]),
        shallow: undefined,
      };
    }

    entries.sort((a, b) => {
      // Primary sort: y position (NaN-safe)
      const yDiff = a.y - b.y;
      if (Number.isFinite(yDiff) && Math.abs(yDiff) > BBOX_QUANT_STEP) return yDiff;
      // Secondary sort: x position (NaN-safe)
      const xDiff = a.x - b.x;
      if (Number.isFinite(xDiff) && xDiff !== 0) return xDiff;
      // Final tiebreaker: cached shallow hash, so equal/non-finite positions
      // still order reproducibly without recomputing hashes per comparison.
      if (a.shallow === undefined) a.shallow = hashNodeShallowResolved(a.child, opts);
      if (b.shallow === undefined) b.shallow = hashNodeShallowResolved(b.child, opts);
      return a.shallow.localeCompare(b.shallow);
    });

    // Hash children recursively, reusing any shallow hash computed during sort.
    const childHashes = new Array<string>(entries.length);
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      childHashes[i] = hashNodeDeepResolved(
        entry.child,
        opts,
        depth + 1,
        ancestors,
        entry.shallow,
      );
    }

    // Combine shallow hash with child hashes
    return hashSync(`${shallowHash}|c:[${childHashes.join(",")}]`);
  } finally {
    ancestors.delete(node);
  }
}

/**
 * Compute structural hash for a node including children (recursive).
 * Children are sorted by position (y, then x) for stability.
 *
 * The child comparator is total and NaN-safe: non-finite coordinates coerce to
 * `Infinity` so they sort last deterministically rather than yielding
 * implementation-defined order, and ties (equal or non-finite positions) fall
 * back to comparing each child's shallow hash so the order stays reproducible
 * regardless of the input child order.
 *
 * @param depth - internal recursion depth (callers should omit). Recursion is
 *   capped at {@link MAX_HASH_DEPTH} as a defense against cyclic or
 *   pathologically deep inputs; callers should still validate tree depth.
 */
export function hashNodeDeep(
  node: UINode,
  options?: HashOptions,
  depth: number = 0,
): string {
  return hashNodeDeepResolved(node, resolveHashOptions(options), depth, new WeakSet<UINode>());
}

// =============================================================================
// Single-Pass Capture Analysis (internal to diff engine)
// =============================================================================

export interface AnalyzedFlatNode {
  node: UINode;
  depth: number;
  path: string;
  hash: string;
}

export interface CaptureAnalysis {
  flat: AnalyzedFlatNode[];
  fingerprint: string;
  layoutFingerprint: string;
}

interface DualHashResult {
  y: number;
  x: number;
  fullShallow: string;
  layoutShallow: string;
  fullDeep: string;
  layoutDeep: string;
}

/**
 * Maximum depth flattened by {@link analyzeCaptureTree} past {@link MAX_HASH_DEPTH}.
 * Prevents pathological / cyclic trees from exhausting memory or stack while
 * keeping deep-but-valid trees intact.
 */
const MAX_DIFF_DEPTH = 2000;

function flattenRemaining(
  rootChild: UINode,
  startDepth: number,
  startPath: string,
  flat: AnalyzedFlatNode[],
  ancestors: WeakSet<UINode>,
): void {
  type Frame =
    | { kind: "enter"; node: UINode; depth: number; path: string }
    | { kind: "exit"; node: UINode };

  const stack: Frame[] = [
    { kind: "enter", node: rootChild, depth: startDepth, path: startPath },
  ];

  for (let frame = stack.pop(); frame !== undefined; frame = stack.pop()) {
    if (frame.kind === "exit") {
      ancestors.delete(frame.node);
      continue;
    }
    const { node, depth, path } = frame;
    if (depth > MAX_DIFF_DEPTH || ancestors.has(node)) continue;

    ancestors.add(node);
    stack.push({ kind: "exit", node });

    const fullShallow = hashNodeShallowResolved(node, DEFAULT_HASH_OPTIONS);
    flat.push({ node, depth, path, hash: fullShallow });

    if (node.children && node.children.length > 0) {
      for (let i = node.children.length - 1; i >= 0; i--) {
        const child = node.children[i];
        stack.push({
          kind: "enter",
          node: child,
          depth: depth + 1,
          path: `${path}/${child.role}[${i}]`,
        });
      }
    }
  }
}

/**
 * Flatten a capture tree and compute both full and layout fingerprints in a
 * single depth-first traversal, reusing shallow hashes across flat nodes and
 * deep hashing.
 *
 * Uses the same deterministic structural path scheme as `renderJSON` and
 * `renderJSONFlat`: root is the bare role (`"PAGE"`), and each child is
 * `"${parentPath}/${child.role}[${index}]"` (e.g. `"PAGE/NAV[0]/BUTTON[2]"`).
 */
export function analyzeCaptureTree(capture: WebSketchCapture): CaptureAnalysis {
  const flat: AnalyzedFlatNode[] = [];
  const ancestors = new WeakSet<UINode>();

  function visit(node: UINode, depth: number, currentPath: string): DualHashResult {
    const fullShallow = hashNodeShallowResolved(node, DEFAULT_HASH_OPTIONS);
    const hasTextOrName = Boolean(node.text?.hash || node.name_hash);
    const layoutShallow = hasTextOrName
      ? hashNodeShallowResolved(node, LAYOUT_HASH_OPTIONS)
      : fullShallow;

    const y = finiteCoord(node.bbox[1]);
    const x = finiteCoord(node.bbox[0]);

    if (ancestors.has(node)) {
      return {
        y,
        x,
        fullShallow,
        layoutShallow,
        fullDeep: fullShallow,
        layoutDeep: layoutShallow,
      };
    }

    ancestors.add(node);
    try {
      flat.push({ node, depth, path: currentPath, hash: fullShallow });

      const children = node.children;
      if (!children || children.length === 0) {
        return {
          y,
          x,
          fullShallow,
          layoutShallow,
          fullDeep: fullShallow,
          layoutDeep: layoutShallow,
        };
      }

      if (depth >= MAX_HASH_DEPTH) {
        // Match hashNodeDeep depth cap while still populating flat entries iteratively.
        for (let i = 0; i < children.length; i++) {
          const child = children[i];
          flattenRemaining(child, depth + 1, `${currentPath}/${child.role}[${i}]`, flat, ancestors);
        }
        return {
          y,
          x,
          fullShallow,
          layoutShallow,
          fullDeep: fullShallow,
          layoutDeep: layoutShallow,
        };
      }

      if (children.length === 1) {
        const child = children[0];
        const only = visit(child, depth + 1, `${currentPath}/${child.role}[0]`);
        return {
          y,
          x,
          fullShallow,
          layoutShallow,
          fullDeep: hashSync(`${fullShallow}|c:[${only.fullDeep}]`),
          layoutDeep: hashSync(`${layoutShallow}|c:[${only.layoutDeep}]`),
        };
      }

      const entries = new Array<DualHashResult>(children.length);
      let anyLayoutDiffers = false;
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        const res = visit(child, depth + 1, `${currentPath}/${child.role}[${i}]`);
        if (res.layoutShallow !== res.fullShallow) {
          anyLayoutDiffers = true;
        }
        entries[i] = res;
      }

      let hadPosTie = false;
      entries.sort((a, b) => {
        const yDiff = a.y - b.y;
        if (Number.isFinite(yDiff) && Math.abs(yDiff) > BBOX_QUANT_STEP) return yDiff;
        const xDiff = a.x - b.x;
        if (Number.isFinite(xDiff) && xDiff !== 0) return xDiff;
        hadPosTie = true;
        return a.fullShallow.localeCompare(b.fullShallow);
      });

      const fullChildHashes = new Array<string>(entries.length);
      for (let i = 0; i < entries.length; i++) {
        fullChildHashes[i] = entries[i].fullDeep;
      }
      const fullDeep = hashSync(`${fullShallow}|c:[${fullChildHashes.join(",")}]`);

      if (hadPosTie && anyLayoutDiffers) {
        entries.sort((a, b) => {
          const yDiff = a.y - b.y;
          if (Number.isFinite(yDiff) && Math.abs(yDiff) > BBOX_QUANT_STEP) return yDiff;
          const xDiff = a.x - b.x;
          if (Number.isFinite(xDiff) && xDiff !== 0) return xDiff;
          return a.layoutShallow.localeCompare(b.layoutShallow);
        });
      }

      const layoutChildHashes = new Array<string>(entries.length);
      for (let i = 0; i < entries.length; i++) {
        layoutChildHashes[i] = entries[i].layoutDeep;
      }
      const layoutDeep = hashSync(`${layoutShallow}|c:[${layoutChildHashes.join(",")}]`);

      return { y, x, fullShallow, layoutShallow, fullDeep, layoutDeep };
    } finally {
      ancestors.delete(node);
    }
  }

  const rootRes = visit(capture.root, 0, capture.root.role);
  const aspect = Number.isFinite(capture.viewport.aspect) ? capture.viewport.aspect : 0;
  const aspectKey = aspect.toFixed(2);

  return {
    flat,
    fingerprint: hashSync(`${rootRes.fullDeep}|a:${aspectKey}`),
    layoutFingerprint: hashSync(`${rootRes.layoutDeep}|a:${aspectKey}`),
  };
}

// =============================================================================
// Capture Fingerprinting
// =============================================================================

/**
 * Compute a fingerprint for an entire capture.
 * This is a fast check for "is this page the same?"
 *
 * @param options - hashing options threaded through to {@link hashNodeDeep}.
 *   Omitted (or omitted keys) fall back to {@link DEFAULT_HASH_OPTIONS}, so a
 *   no-arg call produces the same fingerprint as before this option existed.
 */
export function fingerprintCapture(
  capture: WebSketchCapture,
  options: HashOptions = {},
): string {
  const rootHash = hashNodeDeep(capture.root, options);

  // Include viewport aspect ratio (different layouts = different fingerprint).
  // Normalize non-finite aspect to 0 so the fingerprint never contains "NaN"/"Infinity".
  const aspect = Number.isFinite(capture.viewport.aspect) ? capture.viewport.aspect : 0;
  const aspectKey = aspect.toFixed(2);

  return hashSync(`${rootHash}|a:${aspectKey}`);
}

/**
 * Compute a layout-only fingerprint (ignores text content).
 * Useful for detecting structural changes while ignoring content updates.
 *
 * @param options - hashing options threaded through to {@link hashNodeDeep}.
 *   The layout override `{ includeText: false, includeName: false }` always
 *   wins on those two keys — a layout fingerprint stays text- and name-agnostic
 *   regardless of caller input — while the caller controls every other key.
 *   A no-arg call produces the same fingerprint as before this option existed.
 */
export function fingerprintLayout(
  capture: WebSketchCapture,
  options: HashOptions = {},
): string {
  // Caller options first, then the layout override wins on text/name.
  const layoutOptions: HashOptions = {
    ...options,
    includeText: false,
    includeName: false,
  };
  const rootHash = hashNodeDeep(capture.root, layoutOptions);

  // Normalize non-finite aspect to 0 so the fingerprint never contains "NaN"/"Infinity".
  const aspect = Number.isFinite(capture.viewport.aspect) ? capture.viewport.aspect : 0;
  const aspectKey = aspect.toFixed(2);
  return hashSync(`${rootHash}|a:${aspectKey}`);
}

// =============================================================================
// Node ID Generation
// =============================================================================

/**
 * Generate a stable ID for a node based on its content and position.
 * This is content-addressed: same node = same ID across captures.
 */
export function generateNodeId(node: UINode, parentPath: string = ""): string {
  const hash = hashNodeShallow(node);
  // Use first 12 chars of hash + position hint. Sanitize non-finite coordinates
  // to 0 so generated ids never contain "NaN".
  const px = Number.isFinite(node.bbox[0]) ? Math.round(node.bbox[0] * 100) : 0;
  const py = Number.isFinite(node.bbox[1]) ? Math.round(node.bbox[1] * 100) : 0;
  const posHint = `${px}_${py}`;
  return parentPath ? `${parentPath}/${hash.slice(0, 12)}_${posHint}` : `/${hash.slice(0, 12)}_${posHint}`;
}

/** Maximum recursion depth for {@link assignNodeIds}. */
const MAX_ASSIGN_DEPTH = 500;

function assignNodeIdsInternal(
  node: UINode,
  parentPath: string,
  depth: number,
  ancestors: WeakSet<UINode>,
): void {
  if (depth > MAX_ASSIGN_DEPTH || ancestors.has(node)) return;

  ancestors.add(node);
  try {
    node.id = generateNodeId(node, parentPath);

    if (node.children) {
      for (const child of node.children) {
        assignNodeIdsInternal(child, node.id, depth + 1, ancestors);
      }
    }
  } finally {
    ancestors.delete(node);
  }
}

/**
 * Assign IDs to all nodes in a tree (mutates in place).
 * Stops safely on cyclic graphs or trees deeper than {@link MAX_ASSIGN_DEPTH}.
 */
export function assignNodeIds(node: UINode, parentPath: string = ""): void {
  assignNodeIdsInternal(node, parentPath, 0, new WeakSet<UINode>());
}

// =============================================================================
// Similarity / Matching
// =============================================================================

/**
 * Compute similarity score between two nodes (0-1).
 * Used for diff matching.
 *
 * Note: The denominator (weights) varies per pair because optional
 * features (semantics, handlers, state, style, pattern) only contribute
 * when present. Scores are therefore relative — valid for ranking
 * candidate matches but not directly comparable across unrelated pairs.
 */
export interface NodeSimilarityOptions {
  /** Include text hash comparison in similarity score (default: true) */
  includeText?: boolean;
  /** Include accessible name hash comparison in similarity score (default: true) */
  includeName?: boolean;
}

export function nodeSimilarity(
  a: UINode,
  b: UINode,
  options?: NodeSimilarityOptions,
): number {
  let score = 0;
  let weights = 0;

  // Role match (high weight)
  if (a.role === b.role) {
    score += 3;
  }
  weights += 3;

  // Bbox proximity (using IoU-like metric)
  const bboxSim = bboxSimilarity(a.bbox, b.bbox);
  score += bboxSim * 2;
  weights += 2;

  // Interactivity match
  if (a.interactive === b.interactive) {
    score += 1;
  }
  weights += 1;

  // Semantic match (if present)
  if (a.semantic && b.semantic) {
    weights += 2;
    if (a.semantic === b.semantic) {
      score += 2;
    }
    // Explicit mismatch: both have semantics but they differ — no score added
  } else if (a.semantic || b.semantic) {
    weights += 2; // Penalize if one has semantic and other doesn't
  }

  // Text hash match (when enabled)
  if (options?.includeText !== false) {
    if (a.text?.hash && b.text?.hash && a.text.hash === b.text.hash) {
      score += 1;
    }
    weights += 1;
  }

  // Accessible name hash match (when enabled and present on either node)
  if (options?.includeName !== false && (a.name_hash || b.name_hash)) {
    if (a.name_hash && b.name_hash && a.name_hash === b.name_hash) {
      score += 1;
    }
    weights += 1;
  }

  // Handler event match (same set of event types → likely same component)
  const aHandlers = a.handlers;
  const bHandlers = b.handlers;
  const aHasHandlers = aHandlers !== undefined && aHandlers.length > 0;
  const bHasHandlers = bHandlers !== undefined && bHandlers.length > 0;
  if (aHasHandlers || bHasHandlers) {
    weights += 1;
    if (aHasHandlers && bHasHandlers && aHandlers.length === bHandlers.length) {
      if (aHandlers.length === 1) {
        if (aHandlers[0].event === bHandlers[0].event) {
          score += 1;
        }
      } else {
        const aEvents = aHandlers.map((h) => h.event).sort().join(",");
        const bEvents = bHandlers.map((h) => h.event).sort().join(",");
        if (aEvents === bEvents) {
          score += 1;
        }
      }
    }
  }

  // State key overlap (shared state keys → likely related components)
  const aState = a.state;
  const bState = b.state;
  if (aState && aState.length > 0 && bState && bState.length > 0) {
    const aStateKeys = new Set<string>();
    for (let i = 0; i < aState.length; i++) aStateKeys.add(aState[i].key);
    const bStateKeys = new Set<string>();
    for (let i = 0; i < bState.length; i++) bStateKeys.add(bState[i].key);
    let overlap = 0;
    for (const k of aStateKeys) {
      if (bStateKeys.has(k)) overlap++;
    }
    const union = aStateKeys.size + bStateKeys.size - overlap;
    score += union > 0 ? overlap / union : 0;
    weights += 1;
  }

  // Style intent token overlap
  const aStyleTokens = a.style?.tokens;
  const bStyleTokens = b.style?.tokens;
  if (aStyleTokens && aStyleTokens.length > 0 && bStyleTokens && bStyleTokens.length > 0) {
    const aTokens = new Set(aStyleTokens);
    const bTokens = new Set(bStyleTokens);
    let overlap = 0;
    for (const t of aTokens) {
      if (bTokens.has(t)) overlap++;
    }
    const union = aTokens.size + bTokens.size - overlap;
    score += union > 0 ? overlap / union : 0;
    weights += 1;
  }

  // Pattern kind match (same pattern kind → very likely same component)
  if (a.pattern && b.pattern) {
    if (a.pattern.kind === b.pattern.kind) {
      score += 2;
      // Bonus for matching name within same kind
      if (a.pattern.name && b.pattern.name && a.pattern.name === b.pattern.name) {
        score += 1;
      }
    }
    weights += 3;
  } else if (a.pattern || b.pattern) {
    // One has a pattern, the other doesn't — slight penalty
    weights += 2;
  }

  return score / weights;
}

/**
 * Compute bbox similarity (0-1) using IoU-like metric.
 *
 * Degenerate inputs: a non-finite (NaN/Infinity) coordinate makes the union
 * non-finite and yields 0 rather than NaN; two identical zero-area boxes at the
 * same point return 1 (perfect match).
 */
export function bboxSimilarity(a: BBox01, b: BBox01): number {
  // Intersection
  const x1 = Math.max(a[0], b[0]);
  const y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[0] + a[2], b[0] + b[2]);
  const y2 = Math.min(a[1] + a[3], b[1] + b[3]);

  const intersection = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);

  // Union
  const areaA = a[2] * a[3];
  const areaB = b[2] * b[3];
  const union = areaA + areaB - intersection;

  if (!Number.isFinite(union) || union <= 0) {
    // Two identical zero-area boxes at the same point (collapsed/measure-only
    // elements, common in real DOMs) are geometrically identical — treat as a
    // perfect match rather than penalizing them with 0. A non-finite union
    // (from a NaN/Infinity coordinate) falls through to 0, not NaN.
    if (a[0] === b[0] && a[1] === b[1]) return 1;
    return 0;
  }
  return intersection / union;
}
