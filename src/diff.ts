/**
 * WebSketch IR v0.1 - Diff Engine
 *
 * Compares two captures and produces an explainable diff.
 * This is the "truth serum" - if we can't explain changes, we don't have a representation.
 *
 * Design:
 * 1. Match nodes by geometry + role + optional text hash (not just hash equality)
 * 2. Classify changes: added/removed/moved/resized/text-changed/interactive-changed
 * 3. Produce both structured output and human-readable summary
 */

import type { BBox01, UINode, WebSketchCapture } from "./grammar.js";
import {
  bboxSimilarity,
  nodeSimilarity,
  fingerprintLayout,
  analyzeCaptureTree,
} from "./hash.js";

// =============================================================================
// Types
// =============================================================================

export type ChangeType =
  | "added"
  | "removed"
  | "moved"
  | "resized"
  | "text_changed"
  | "interactive_changed"
  | "role_changed"
  | "children_changed";

export interface NodeChange {
  /** Type of change */
  type: ChangeType;
  /** Node from capture A (null if added) */
  nodeA?: UINode;
  /** Node from capture B (null if removed) */
  nodeB?: UINode;
  /** Similarity score if matched (0-1) */
  similarity?: number;
  /** Bbox delta if moved/resized */
  bboxDelta?: {
    dx: number;
    dy: number;
    dw: number;
    dh: number;
  };
  /**
   * Deterministic structural path of the affected node (from the flattened
   * tree, e.g. `PAGE/NAV[0]/BUTTON[2]`, matching `renderJSON` / `renderJSONFlat`).
   * Stable across captures for the same structural position, so integrators can
   * baseline or suppress changes by position. Prefers the B-side path, falling
   * back to A-side for removals.
   */
  path?: string;
  /**
   * Stable node identity handle, taken from the underlying `UINode.id` when
   * present (B-side preferred, A-side fallback). Lets integrators baseline or
   * suppress changes by handle independent of structural position. Undefined
   * when neither matched node carries an `id`.
   */
  nodeId?: string;
  /** Human-readable description */
  description: string;
}

export interface DiffSummary {
  /** Total counts by change type */
  counts: Record<ChangeType, number>;
  /** Are the captures structurally identical? */
  identical: boolean;
  /** Fingerprints match? */
  fingerprintsMatch: boolean;
  /** Layout-only fingerprints match? */
  layoutFingerprintsMatch: boolean;
  /** Node count in A */
  nodeCountA: number;
  /** Node count in B */
  nodeCountB: number;
}

export interface DiffResult {
  /** Summary statistics */
  summary: DiffSummary;
  /** All detected changes */
  changes: NodeChange[];
  /** Top N most significant changes (by area impact) */
  topChanges: NodeChange[];
  /** Capture metadata comparison */
  metadata: {
    urlChanged: boolean;
    viewportChanged: boolean;
    compilerVersionMatch: boolean;
  };
  /** Present when maxDiffNodes triggers truncation */
  truncation?: DiffTruncation;
}

export interface DiffOptions {
  /** Include text hash in matching (default: true) */
  includeText?: boolean;
  /** Include name hash in matching (default: true) */
  includeName?: boolean;
  /** Minimum similarity threshold for matching (default: 0.5) */
  matchThreshold?: number;
  /** Maximum changes to include in topChanges (default: 10) */
  topChangesLimit?: number;
  /** Bbox movement threshold to consider "moved" vs noise (default: 0.01) */
  moveThreshold?: number;
  /** Bbox size threshold to consider "resized" vs noise (default: 0.01) */
  resizeThreshold?: number;
  /** Maximum number of nodes to diff per side before truncating (default: Infinity) */
  maxDiffNodes?: number;
}

export interface DiffTruncation {
  truncated: true;
  nodeCountA: number;
  nodeCountB: number;
  limit: number;
  /**
   * Present and true when the bucketed large-tree matcher hit its internal
   * per-call candidate budget (BUCKET_CANDIDATE_BUDGET) and skipped some
   * comparisons. This is distinct from `maxDiffNodes` truncation: it can fire
   * even when no `limit` was requested, on adversarial single-role pages.
   * When this is the *only* reason for truncation, `limit` is Infinity.
   */
  matchBudgetExhausted?: true;
}

const DEFAULT_OPTIONS: Required<DiffOptions> = {
  includeText: true,
  includeName: true,
  matchThreshold: 0.5,
  topChangesLimit: 10,
  moveThreshold: 0.01,
  resizeThreshold: 0.01,
  maxDiffNodes: Infinity,
};

// =============================================================================
// Node Flattening
// =============================================================================

export interface FlatNode {
  node: UINode;
  depth: number;
  path: string;
  hash: string;
}

/**
 * A pre-flattened and pre-fingerprinted capture.
 * Use `prepareDiff()` to create one, then pass it to `diff()` to skip
 * redundant flatten/hash work when diffing the same base against many variants.
 */
export interface PreparedCapture {
  capture: WebSketchCapture;
  flat: FlatNode[];
  fingerprint: string;
  /** Pre-computed layout-only fingerprint (populated by `prepareDiff()`). */
  layoutFingerprint?: string;
}

// =============================================================================
// Node Matching
// =============================================================================

interface Match {
  nodeA: FlatNode;
  nodeB: FlatNode;
  similarity: number;
}

/**
 * Hard cap on the number of node pairs compared inside findMatchesBucketed.
 *
 * Bucketing by role bounds the comparison space to O(sum(n_k * m_k)), but a
 * single dominant role (e.g. an adversarial page that is 100k identical
 * `cell` nodes) collapses that back to O(n_k * m_k) ≈ O(n * m). This budget
 * is the always-on backstop: once we have queued this many candidate pairs we
 * stop comparing and flag the result as truncated, trading completeness on
 * pathological pages for a bounded running time. Normal pages never approach
 * this ceiling, so their matching is unaffected.
 */
const BUCKET_CANDIDATE_BUDGET = 2_000_000;

/**
 * Bucketed matching for large trees: groups nodes by role first to reduce
 * the comparison space from O(n*m) to O(sum(n_k * m_k)) where k = role.
 *
 * Two limitations of this path, both intentional performance trade-offs:
 *
 * 1. **No `role_changed` detection.** Nodes are bucketed *by role*, so every
 *    matched pair shares a role by construction. A node whose role changed
 *    between captures will therefore never be matched across roles here — it
 *    surfaces as a removed+added pair instead. Detecting `role_changed`
 *    requires the non-bucketed {@link findMatches} path (trees ≤ 2000 nodes
 *    per side). Adding a cross-role pass for large trees would reintroduce the
 *    O(n²) blowup this function exists to prevent, so it is deliberately
 *    omitted. `classifyMatchChanges` keeps its role-change branch for the rare
 *    case a caller feeds cross-role matches in directly.
 *
 * 2. **Bounded candidate budget.** Comparisons stop once
 *    {@link BUCKET_CANDIDATE_BUDGET} candidate pairs have been queued (see
 *    that constant). When the budget is hit, remaining pairs are skipped and
 *    `budgetExhausted` is set so the caller can flag truncation.
 *
 * @returns matches/unmatched plus `budgetExhausted` — true when the
 *   per-call candidate budget was reached and some comparisons were skipped.
 */
function findMatchesBucketed(
  nodesA: FlatNode[],
  nodesB: FlatNode[],
  options: Required<DiffOptions>
): {
  matches: Match[];
  unmatchedA: FlatNode[];
  unmatchedB: FlatNode[];
  budgetExhausted: boolean;
} {
  // Bucket by role
  const bucketsA = new Map<string, { idx: number; flat: FlatNode }[]>();
  const bucketsB = new Map<string, { idx: number; flat: FlatNode }[]>();

  for (let i = 0; i < nodesA.length; i++) {
    const role = nodesA[i].node.role;
    let bucket = bucketsA.get(role);
    if (!bucket) {
      bucket = [];
      bucketsA.set(role, bucket);
    }
    bucket.push({ idx: i, flat: nodesA[i] });
  }
  for (let j = 0; j < nodesB.length; j++) {
    const role = nodesB[j].node.role;
    let bucket = bucketsB.get(role);
    if (!bucket) {
      bucket = [];
      bucketsB.set(role, bucket);
    }
    bucket.push({ idx: j, flat: nodesB[j] });
  }

  const matches: Match[] = [];
  const usedA = new Set<number>();
  const usedB = new Set<number>();
  const candidates: { i: number; j: number; sim: number }[] = [];

  // Per-call comparison budget: counts every pair we *examine*, not just the
  // ones that pass the threshold, so a dominant-role bucket cannot run away.
  let comparisons = 0;
  let budgetExhausted = false;

  // Compare within each role bucket
  outer: for (const [role, aEntries] of bucketsA) {
    const bEntries = bucketsB.get(role);
    if (!bEntries) continue;

    for (const ae of aEntries) {
      for (const be of bEntries) {
        if (comparisons >= BUCKET_CANDIDATE_BUDGET) {
          budgetExhausted = true;
          break outer;
        }
        comparisons++;
        const sim = nodeSimilarity(ae.flat.node, be.flat.node, {
          includeText: options.includeText,
          includeName: options.includeName,
        });
        if (sim >= options.matchThreshold) {
          candidates.push({ i: ae.idx, j: be.idx, sim });
        }
      }
    }
  }

  candidates.sort((a, b) => b.sim - a.sim);

  for (const { i, j, sim } of candidates) {
    if (usedA.has(i) || usedB.has(j)) continue;
    matches.push({ nodeA: nodesA[i], nodeB: nodesB[j], similarity: sim });
    usedA.add(i);
    usedB.add(j);
  }

  const unmatchedA = nodesA.filter((_, i) => !usedA.has(i));
  const unmatchedB = nodesB.filter((_, j) => !usedB.has(j));

  return { matches, unmatchedA, unmatchedB, budgetExhausted };
}

/**
 * Build an exact-twin lookup key for O(N) pre-matching of unchanged nodes.
 * Returns `undefined` when bbox contains non-finite coordinates so those nodes
 * fall through to the pairwise matcher.
 */
function exactMatchKey(flat: FlatNode): string | undefined {
  const n = flat.node;
  const b = n.bbox;
  if (
    !Number.isFinite(b[0]) ||
    !Number.isFinite(b[1]) ||
    !Number.isFinite(b[2]) ||
    !Number.isFinite(b[3])
  ) {
    return undefined;
  }
  const childCount = n.children ? n.children.length : 0;
  const textHash = n.text?.hash ?? "";
  const styleTokens =
    n.style?.tokens && n.style.tokens.length > 0
      ? [...n.style.tokens].sort().join(",")
      : "";
  return `${flat.hash}|${b[0]},${b[1]},${b[2]},${b[3]}|${childCount}|${textHash}|${styleTokens}`;
}

/**
 * Find best matches between two sets of nodes.
 * Performs an O(N) exact-hash pre-match pass first so identical or largely
 * unchanged captures avoid quadratic pairwise scoring, then runs greedy
 * highest-similarity matching on only the remaining unmatched nodes.
 */
function findMatches(
  nodesA: FlatNode[],
  nodesB: FlatNode[],
  options: Required<DiffOptions>
): {
  matches: Match[];
  unmatchedA: FlatNode[];
  unmatchedB: FlatNode[];
  budgetExhausted: boolean;
} {
  // Phase 1: O(N) exact-twin pre-match using precomputed shallow hashes.
  const bBuckets = new Map<string, { indices: number[]; cursor: number }>();
  for (let j = 0; j < nodesB.length; j++) {
    const key = exactMatchKey(nodesB[j]);
    if (key === undefined) continue;
    let bucket = bBuckets.get(key);
    if (!bucket) {
      bucket = { indices: [j], cursor: 0 };
      bBuckets.set(key, bucket);
    } else {
      bucket.indices.push(j);
    }
  }

  const matches: Match[] = [];
  const matchedA = new Uint8Array(nodesA.length);
  const matchedB = new Uint8Array(nodesB.length);
  const simCache = new Map<string, number>();

  for (let i = 0; i < nodesA.length; i++) {
    const key = exactMatchKey(nodesA[i]);
    if (key === undefined) continue;
    const bucket = bBuckets.get(key);
    if (!bucket || bucket.cursor >= bucket.indices.length) continue;

    const j = bucket.indices[bucket.cursor];
    let sim = simCache.get(key);
    if (sim === undefined) {
      sim = nodeSimilarity(nodesA[i].node, nodesB[j].node, {
        includeText: options.includeText,
        includeName: options.includeName,
      });
      simCache.set(key, sim);
    }

    if (sim >= options.matchThreshold) {
      bucket.cursor++;
      matchedA[i] = 1;
      matchedB[j] = 1;
      matches.push({ nodeA: nodesA[i], nodeB: nodesB[j], similarity: sim });
    }
  }

  if (matches.length === nodesA.length && matches.length === nodesB.length) {
    return { matches, unmatchedA: [], unmatchedB: [], budgetExhausted: false };
  }

  const remA: FlatNode[] = [];
  for (let i = 0; i < nodesA.length; i++) {
    if (!matchedA[i]) remA.push(nodesA[i]);
  }
  const remB: FlatNode[] = [];
  for (let j = 0; j < nodesB.length; j++) {
    if (!matchedB[j]) remB.push(nodesB[j]);
  }

  if (remA.length === 0 || remB.length === 0) {
    return { matches, unmatchedA: remA, unmatchedB: remB, budgetExhausted: false };
  }

  // Phase 2: Match remaining changed/unmatched nodes.
  // Always-on performance guard against O(n²) blowup on very large trees.
  const MATCH_THRESHOLD = 2000;
  if (remA.length > MATCH_THRESHOLD || remB.length > MATCH_THRESHOLD) {
    const remResult = findMatchesBucketed(remA, remB, options);
    for (let k = 0; k < remResult.matches.length; k++) {
      matches.push(remResult.matches[k]);
    }
    return {
      matches,
      unmatchedA: remResult.unmatchedA,
      unmatchedB: remResult.unmatchedB,
      budgetExhausted: remResult.budgetExhausted,
    };
  }

  const usedA = new Set<number>();
  const usedB = new Set<number>();

  // Build similarity matrix (only compute for plausible pairs)
  const candidates: { i: number; j: number; sim: number }[] = [];

  for (let i = 0; i < remA.length; i++) {
    for (let j = 0; j < remB.length; j++) {
      // Quick filter: same role is a strong signal
      if (remA[i].node.role !== remB[j].node.role) {
        // Different roles rarely match well
        const bboxSim = bboxSimilarity(remA[i].node.bbox, remB[j].node.bbox);
        if (bboxSim < 0.3) continue; // Skip if bboxes don't overlap much
      }

      const sim = nodeSimilarity(remA[i].node, remB[j].node, {
        includeText: options.includeText,
        includeName: options.includeName,
      });
      if (sim >= options.matchThreshold) {
        candidates.push({ i, j, sim });
      }
    }
  }

  // Sort by similarity (descending)
  candidates.sort((a, b) => b.sim - a.sim);

  // Greedy matching
  for (const { i, j, sim } of candidates) {
    if (usedA.has(i) || usedB.has(j)) continue;

    matches.push({
      nodeA: remA[i],
      nodeB: remB[j],
      similarity: sim,
    });
    usedA.add(i);
    usedB.add(j);
  }

  // Collect unmatched
  const unmatchedA = remA.filter((_, i) => !usedA.has(i));
  const unmatchedB = remB.filter((_, j) => !usedB.has(j));

  // The non-bucketed path examines every plausible pair, so it never hits a
  // candidate budget — always report budgetExhausted: false.
  return { matches, unmatchedA, unmatchedB, budgetExhausted: false };
}

// =============================================================================
// Change Detection
// =============================================================================

/**
 * Compute bbox delta between two nodes.
 */
function computeBboxDelta(a: BBox01, b: BBox01): { dx: number; dy: number; dw: number; dh: number } {
  return {
    dx: b[0] - a[0],
    dy: b[1] - a[1],
    dw: b[2] - a[2],
    dh: b[3] - a[3],
  };
}

/**
 * Classify changes for a matched pair.
 *
 * Note on `role_changed`: this branch only fires when the two matched nodes
 * actually have different roles, which can only happen via the small-tree
 * {@link findMatches} path (≤ 2000 nodes/side) that may pair nodes across
 * roles. The large-tree {@link findMatchesBucketed} path buckets *by role*, so
 * every pair it produces shares a role and `role_changed` is never emitted for
 * such trees — a node whose role changed surfaces there as removed + added
 * instead. This is an intentional limit of the O(n²) performance guard.
 */
function classifyMatchChanges(
  match: Match,
  options: Required<DiffOptions>
): NodeChange[] {
  const changes: NodeChange[] = [];
  const { nodeA, nodeB, similarity } = match;
  const a = nodeA.node;
  const b = nodeB.node;

  // Stable identity for every change emitted from this pair: prefer the B-side
  // (post-change) handle, fall back to A-side for symmetry.
  const path = nodeB.path ?? nodeA.path;
  const nodeId = (b.id || a.id) || undefined;

  const delta = computeBboxDelta(a.bbox, b.bbox);
  const moved = Math.abs(delta.dx) > options.moveThreshold || Math.abs(delta.dy) > options.moveThreshold;
  const resized = Math.abs(delta.dw) > options.resizeThreshold || Math.abs(delta.dh) > options.resizeThreshold;

  // Position change
  if (moved) {
    changes.push({
      type: "moved",
      nodeA: a,
      nodeB: b,
      similarity,
      bboxDelta: delta,
      path,
      nodeId,
      description: `${a.role}${a.semantic ? `:${a.semantic}` : ""} moved by (${(delta.dx * 100).toFixed(1)}%, ${(delta.dy * 100).toFixed(1)}%)`,
    });
  }

  // Size change
  if (resized) {
    changes.push({
      type: "resized",
      nodeA: a,
      nodeB: b,
      similarity,
      bboxDelta: delta,
      path,
      nodeId,
      description: `${a.role}${a.semantic ? `:${a.semantic}` : ""} resized by (${(delta.dw * 100).toFixed(1)}%, ${(delta.dh * 100).toFixed(1)}%)`,
    });
  }

  // Role change (rare but important)
  if (a.role !== b.role) {
    changes.push({
      type: "role_changed",
      nodeA: a,
      nodeB: b,
      similarity,
      path,
      nodeId,
      description: `Role changed from ${a.role} to ${b.role}`,
    });
  }

  // Text change
  if (options.includeText && a.text?.hash !== b.text?.hash) {
    const aLen = a.text?.len ?? 0;
    const bLen = b.text?.len ?? 0;
    changes.push({
      type: "text_changed",
      nodeA: a,
      nodeB: b,
      similarity,
      path,
      nodeId,
      description: `${a.role}${a.semantic ? `:${a.semantic}` : ""} text changed (${aLen} → ${bLen} chars)`,
    });
  }

  // Interactive change
  if (a.interactive !== b.interactive) {
    changes.push({
      type: "interactive_changed",
      nodeA: a,
      nodeB: b,
      similarity,
      path,
      nodeId,
      description: `${a.role}${a.semantic ? `:${a.semantic}` : ""} interactive: ${a.interactive} → ${b.interactive}`,
    });
  }

  // Children changed (structural)
  const aChildCount = a.children?.length ?? 0;
  const bChildCount = b.children?.length ?? 0;
  if (aChildCount !== bChildCount) {
    changes.push({
      type: "children_changed",
      nodeA: a,
      nodeB: b,
      similarity,
      path,
      nodeId,
      description: `${a.role}${a.semantic ? `:${a.semantic}` : ""} children: ${aChildCount} → ${bChildCount}`,
    });
  }

  return changes;
}

/**
 * Compute area of a bbox (for ranking change significance).
 */
function bboxArea(bbox: BBox01): number {
  return bbox[2] * bbox[3];
}

// =============================================================================
// Diff Pre-processing
// =============================================================================

/**
 * Pre-flatten and pre-fingerprint a capture for repeated diffing.
 *
 * When you need to diff the same base capture against many variants,
 * call `prepareDiff(base)` once and pass the result to `diff()` —
 * the flatten + fingerprint work is done only once.
 */
export function prepareDiff(capture: WebSketchCapture): PreparedCapture {
  const { flat, fingerprint, layoutFingerprint } = analyzeCaptureTree(capture);
  return {
    capture,
    flat,
    fingerprint,
    layoutFingerprint,
  };
}

/** Type guard: is this a PreparedCapture or a raw WebSketchCapture? */
function isPrepared(input: WebSketchCapture | PreparedCapture): input is PreparedCapture {
  return (
    typeof input === "object" &&
    input !== null &&
    "flat" in input &&
    "fingerprint" in input &&
    "capture" in input
  );
}

// =============================================================================
// Main Diff Function
// =============================================================================

/**
 * Compute diff between two WebSketch captures.
 *
 * Each side accepts either a raw `WebSketchCapture` or a `PreparedCapture`
 * returned by `prepareDiff()`. When a prepared input is provided the
 * flatten/hash step is skipped, saving work for one-to-many comparisons.
 */
export function diff(
  captureA: WebSketchCapture | PreparedCapture,
  captureB: WebSketchCapture | PreparedCapture,
  options: DiffOptions = {}
): DiffResult {
  const opts = { ...DEFAULT_OPTIONS, ...options };

  let rawA: WebSketchCapture;
  let allFlatA: FlatNode[];
  let fpA: string;
  let layoutFpA: string;
  if (isPrepared(captureA)) {
    rawA = captureA.capture;
    allFlatA = captureA.flat;
    fpA = captureA.fingerprint;
    layoutFpA = captureA.layoutFingerprint ?? fingerprintLayout(rawA);
  } else {
    const analyzedA = analyzeCaptureTree(captureA);
    rawA = captureA;
    allFlatA = analyzedA.flat;
    fpA = analyzedA.fingerprint;
    layoutFpA = analyzedA.layoutFingerprint;
  }

  let rawB: WebSketchCapture;
  let allFlatB: FlatNode[];
  let fpB: string;
  let layoutFpB: string;
  if (isPrepared(captureB)) {
    rawB = captureB.capture;
    allFlatB = captureB.flat;
    fpB = captureB.fingerprint;
    layoutFpB = captureB.layoutFingerprint ?? fingerprintLayout(rawB);
  } else {
    const analyzedB = analyzeCaptureTree(captureB);
    rawB = captureB;
    allFlatB = analyzedB.flat;
    fpB = analyzedB.fingerprint;
    layoutFpB = analyzedB.layoutFingerprint;
  }

  const nodeCountA = allFlatA.length;
  const nodeCountB = allFlatB.length;
  let flatA = allFlatA;
  let flatB = allFlatB;

  // Check for truncation
  let truncation: DiffTruncation | undefined;
  if (opts.maxDiffNodes !== Infinity &&
      (flatA.length > opts.maxDiffNodes || flatB.length > opts.maxDiffNodes)) {
    truncation = {
      truncated: true,
      nodeCountA: flatA.length,
      nodeCountB: flatB.length,
      limit: opts.maxDiffNodes,
    };
    flatA = flatA.slice(0, opts.maxDiffNodes);
    flatB = flatB.slice(0, opts.maxDiffNodes);
  }

  // Find matches
  const { matches, unmatchedA, unmatchedB, budgetExhausted } = findMatches(flatA, flatB, opts);

  // If the bucketed matcher hit its internal candidate budget, surface it via
  // the truncation channel. This can fire even when no `maxDiffNodes` limit was
  // set (adversarial single-role pages), so synthesize a truncation record with
  // an Infinity limit if one doesn't already exist.
  if (budgetExhausted) {
    truncation = {
      ...(truncation ?? {
        truncated: true,
        nodeCountA: flatA.length,
        nodeCountB: flatB.length,
        limit: opts.maxDiffNodes,
      }),
      matchBudgetExhausted: true,
    };
  }

  // Collect all changes
  const changes: NodeChange[] = [];

  // Changes from matched pairs
  for (const match of matches) {
    changes.push(...classifyMatchChanges(match, opts));
  }

  // Added nodes (in B but not matched)
  for (const flat of unmatchedB) {
    changes.push({
      type: "added",
      nodeB: flat.node,
      path: flat.path,
      nodeId: flat.node.id || undefined,
      description: `Added ${flat.node.role}${flat.node.semantic ? `:${flat.node.semantic}` : ""} at (${(flat.node.bbox[0] * 100).toFixed(0)}%, ${(flat.node.bbox[1] * 100).toFixed(0)}%)`,
    });
  }

  // Removed nodes (in A but not matched)
  for (const flat of unmatchedA) {
    changes.push({
      type: "removed",
      nodeA: flat.node,
      path: flat.path,
      nodeId: flat.node.id || undefined,
      description: `Removed ${flat.node.role}${flat.node.semantic ? `:${flat.node.semantic}` : ""} from (${(flat.node.bbox[0] * 100).toFixed(0)}%, ${(flat.node.bbox[1] * 100).toFixed(0)}%)`,
    });
  }

  // Count by type
  const counts: Record<ChangeType, number> = {
    added: 0,
    removed: 0,
    moved: 0,
    resized: 0,
    text_changed: 0,
    interactive_changed: 0,
    role_changed: 0,
    children_changed: 0,
  };
  for (const change of changes) {
    counts[change.type]++;
  }

  // Sort changes by significance (area of affected node)
  const sortedChanges = [...changes].sort((a, b) => {
    const areaA = bboxArea(a.nodeA?.bbox || a.nodeB?.bbox || [0, 0, 0, 0]);
    const areaB = bboxArea(b.nodeA?.bbox || b.nodeB?.bbox || [0, 0, 0, 0]);
    return areaB - areaA;
  });

  const topChanges = sortedChanges.slice(0, opts.topChangesLimit);

  // Summary
  const identical = changes.length === 0;

  // Metadata comparison
  const metadata = {
    urlChanged: rawA.url !== rawB.url,
    viewportChanged:
      rawA.viewport.w_px !== rawB.viewport.w_px ||
      rawA.viewport.h_px !== rawB.viewport.h_px,
    compilerVersionMatch: rawA.compiler.version === rawB.compiler.version,
  };

  return {
    summary: {
      counts,
      identical,
      fingerprintsMatch: fpA === fpB,
      layoutFingerprintsMatch: layoutFpA === layoutFpB,
      nodeCountA,
      nodeCountB,
    },
    changes,
    topChanges,
    metadata,
    ...(truncation ? { truncation } : {}),
  };
}

// =============================================================================
// Human-Readable Output
// =============================================================================

/**
 * Format diff result as human-readable text.
 */
export function formatDiff(result: DiffResult): string {
  const lines: string[] = [];

  // Header
  lines.push("WebSketch IR Diff Report");
  lines.push("═".repeat(60));

  // Summary
  lines.push("");
  lines.push("SUMMARY");
  lines.push("─".repeat(40));
  lines.push(`Nodes: ${result.summary.nodeCountA} → ${result.summary.nodeCountB}`);
  lines.push(`Identical: ${result.summary.identical ? "Yes" : "No"}`);
  lines.push("");

  // Counts
  lines.push("CHANGE COUNTS");
  lines.push("─".repeat(40));
  const { counts } = result.summary;
  if (counts.added > 0) lines.push(`  Added:      ${counts.added}`);
  if (counts.removed > 0) lines.push(`  Removed:    ${counts.removed}`);
  if (counts.moved > 0) lines.push(`  Moved:      ${counts.moved}`);
  if (counts.resized > 0) lines.push(`  Resized:    ${counts.resized}`);
  if (counts.text_changed > 0) lines.push(`  Text:       ${counts.text_changed}`);
  if (counts.interactive_changed > 0) lines.push(`  Interactive: ${counts.interactive_changed}`);
  if (counts.role_changed > 0) lines.push(`  Role:       ${counts.role_changed}`);
  if (counts.children_changed > 0) lines.push(`  Children:   ${counts.children_changed}`);

  const totalChanges = Object.values(counts).reduce((a, b) => a + b, 0);
  if (totalChanges === 0) {
    lines.push("  (no changes)");
  }

  // Metadata
  lines.push("");
  lines.push("METADATA");
  lines.push("─".repeat(40));
  lines.push(`  URL changed:      ${result.metadata.urlChanged ? "Yes" : "No"}`);
  lines.push(`  Viewport changed: ${result.metadata.viewportChanged ? "Yes" : "No"}`);
  lines.push(`  Compiler match:   ${result.metadata.compilerVersionMatch ? "Yes" : "No"}`);

  // Top changes
  if (result.topChanges.length > 0) {
    lines.push("");
    lines.push("TOP CHANGES (by area)");
    lines.push("─".repeat(40));
    for (const change of result.topChanges) {
      lines.push(`  [${change.type.toUpperCase()}] ${change.description}`);
    }
  }

  lines.push("");
  lines.push("═".repeat(60));

  return lines.join("\n");
}

/**
 * Format diff as JSON (for programmatic use).
 */
export function formatDiffJson(result: DiffResult): string {
  return JSON.stringify(result, null, 2);
}

/**
 * Format a diff result as a concise, human-readable summary optimized
 * for LLM consumption.
 *
 * Produces a one-to-three line summary like:
 * ```
 * "3 nodes added, 2 removed, 1 text changed. Key changes: heading text changed, new BUTTON added at [0.3, 0.5]."
 * ```
 *
 * @param result - The diff result to summarize.
 * @returns A concise change summary string suitable for LLM context.
 */
export function formatDiffForLLM(result: DiffResult): string {
  const { counts, identical } = result.summary;

  if (identical) {
    return "No changes detected.";
  }

  // Build count fragments for non-zero change types
  const fragments: string[] = [];
  if (counts.added > 0) fragments.push(`${counts.added} node${counts.added > 1 ? "s" : ""} added`);
  if (counts.removed > 0) fragments.push(`${counts.removed} removed`);
  if (counts.moved > 0) fragments.push(`${counts.moved} moved`);
  if (counts.resized > 0) fragments.push(`${counts.resized} resized`);
  if (counts.text_changed > 0) fragments.push(`${counts.text_changed} text changed`);
  if (counts.interactive_changed > 0) fragments.push(`${counts.interactive_changed} interactive changed`);
  if (counts.role_changed > 0) fragments.push(`${counts.role_changed} role changed`);
  if (counts.children_changed > 0) fragments.push(`${counts.children_changed} children changed`);

  let summary = fragments.join(", ") + ".";

  // Append key changes from topChanges (up to 5 most significant)
  const keyDescs = result.topChanges.slice(0, 5).map((c) => {
    const node = c.nodeB ?? c.nodeA;
    const role = node?.role ?? "UNKNOWN";
    const bboxStr = node ? `[${node.bbox[0].toFixed(2)}, ${node.bbox[1].toFixed(2)}]` : "";

    switch (c.type) {
      case "added":
        return `new ${role} added at ${bboxStr}`;
      case "removed":
        return `${role} removed from ${bboxStr}`;
      case "text_changed": {
        const label = node?.semantic ? `${role}:${node.semantic}` : role;
        return `${label} text changed`;
      }
      case "moved":
        return `${role} moved`;
      case "resized":
        return `${role} resized`;
      case "role_changed":
        return `role changed from ${c.nodeA?.role ?? "?"} to ${c.nodeB?.role ?? "?"}`;
      default:
        return c.description;
    }
  });

  if (keyDescs.length > 0) {
    summary += " Key changes: " + keyDescs.join(", ") + ".";
  }

  // Note truncation if applicable
  if (result.truncation) {
    if (result.truncation.matchBudgetExhausted && !Number.isFinite(result.truncation.limit)) {
      summary += " (truncated: match candidate budget exhausted)";
    } else {
      summary += ` (truncated at ${result.truncation.limit} nodes)`;
    }
  }

  return summary;
}
