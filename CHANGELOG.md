# Changelog

## [2.3.2] - 2026-12-08

### Security

- **OpenSSF Scorecard & Best Practices hardening:** Added weekly/dispatch `scorecard.yml` workflow, OpenSSF Best Practices badge (`#17734`), GitHub Private Vulnerability Reporting guidance in `SECURITY.md`, and `dependabot.yml` automation.
- **Supply-chain & immutable release hardening:** SHA-pinned all GitHub Actions across `ci.yml`, `pages.yml`, `release.yml`, and `scorecard.yml` with `persist-credentials: false` and explicit minimal job permissions; upgraded `release.yml` to Node 26.14.0 OIDC Trusted Publishing with `actions/attest-build-provenance` SLSA attestation and immutable-release-safe draft staging; cleared root and `site/` audit advisories (`cross-spawn`, `glob`, `minimatch` override, and `site/package-lock.json` updates).

### Testing & CI

- **Property-based fuzzing:** Added deterministic `fast-check` fuzzing suite (`tests/fuzz.property.test.ts` and `npm run test:fuzz`) integrated into `npm run validate`.
- **CI fixes:** Pinned `@dogfood-lab/atlas@1.28.0` check in `ci.yml` and regenerated repository `atlas/` map.

## 2.3.1 — 2026-10-14

### Security

- **`escapeMd` escapes the backslash.** The Markdown renderer's escape for untrusted page text covered `|`, the backtick, `[` and `]` but not `\`, so the text `\|` came out as `\\|`, a literal backslash followed by a live pipe, and `\[` likewise. The backslash is escaped first now. (CodeQL `js/incomplete-sanitization`.)
- **The audit gates pass again.** Two advisories newer than the last green run (2026-09-30) failed the root `npm audit` job and the Pages deploy. Lockfile-only updates, no range changed: `source-map-js` 1.2.2 (high, event-loop denial of service; a root dev dependency and in `site/`), and in `site/` `sharp` 0.35.5 (high), `http-cache-semantics` 4.3.0 (high) and `smol-toml` 1.9.1 (moderate). The root audit is clean at `moderate`; the site audit is clean at `high`, the level its Pages job gates on.
- **Known and accepted in the docs site:** `site/` still carries 10 moderate advisories, all one chain: `@astrojs/starlight` > `expressive-code` > `postcss-nested` > `postcss-selector-parser` below 7.1.6 (GHSA-rj75-hqrm-r3gf, quadratic selector parsing, CPU exhaustion when building the docs). There is no upstream fix; the only one npm offers is a breaking downgrade of Starlight to 0.21.5, which is not taken, and no override is forced. The site is a build-time docs tool and is not in the published package (`files` lists `dist`, the README, the handbook, the changelog and the licence only).

## 2.3.0 — 2026-06-21

Resurrection + health-pass + feature release. The package was revived from the
prototypes seed vault into its own standalone repo, put through a security /
correctness / robustness health pass, and given an "addressability + LLM-agent
ergonomics" feature bundle. Rolls up the prepared-but-never-published 2.0.1 and
2.1.0 work — npm's last published version was 2.0.0.

### Added — addressability & LLM-agent ergonomics
- **ID + containment resolution**: `findById`, `getPath`, `getParent`,
  `findAncestor`, and `queryWithin` — resolve a content-addressed id back to a
  node and reason about UI structure ("the INPUTs inside this FORM") without
  hand-rolling a DFS-with-path.
- **`renderForLLM` options** (`RenderForLLMOptions`): grid size, and toggles for
  the metadata header, timestamp line (which otherwise busts prompt caching),
  legend, and a role filter. No-arg calls are byte-identical to before.
- **Addressable JSON**: `renderJSON` gains `includePath`/`includeId`, and a new
  `renderJSONFlat` emits a flat array of interactive nodes with stable path
  handles — the natural shape for a tool-call menu.
- **`formatDiffForLLM` is now exported from the package root** (was reachable
  only via the `/codegen` subpath), and `NodeChange` carries `path`/`nodeId`
  so changes can be baselined and suppressed by stable handle.
- **`fingerprintCapture` / `fingerprintLayout` accept `HashOptions`** for
  semantic-only or structure-only fingerprints (layout stays text-agnostic).
- **`assertValidCapture`**: a throwing validator for in-memory captures (the
  counterpart to `parseCapture`'s string path), plus `createNode` now mints a
  deterministic empty placeholder id (finalized by `assignNodeIds`) instead of
  a `Math.random` value — builder output is reproducible for snapshot tests.

### Security
- **Input-size limits are now actually enforced.** `parseCapture` previously
  computed but never checked line/byte counts. It now enforces `maxInputChars`
  (1M, checked first), `maxInputLines` (50K), and `maxInputBytes` (2MB), each
  throwing `WS_LIMIT_EXCEEDED`.
- **HTML attribute-name injection fixed.** `emitHTML` sanitizes dynamic
  attribute-name fragments (e.g. `data-wsk-bind-<property>`) to a strict
  allowlist and drops malformed keys, so an untrusted binding property can no
  longer inject attributes or event handlers.
- **Markdown injection fixed.** `renderMarkdown` escapes markdown-significant
  characters in `semantic` labels and capture metadata (URL/viewport).
- Validation issue collection is now capped for flat array fan-out, not only
  deep recursion.

### Fixed
- **Text-signal hash consistency.** `createTextSignal` (async) and
  `createTextSignalSync` now both produce FNV-1a 64-bit `TextSignal.hash`
  values; the async path previously used SHA-256, so identical text mis-diffed
  across capture paths.
- `bboxSimilarity` returns 1 for two coincident zero-area boxes (collapsed
  elements) instead of 0.
- Circular-reference validation tracks the active recursion path, so a legal
  acyclic DAG is no longer falsely reported as circular.
- `createCapture` stamps the live library version instead of a hardcoded `2.0.1`.
- Defensive recursion ceilings on `hashNodeDeep` and `renderJSON`; a per-role
  comparison budget in the large-tree diff matcher.

### Changed / removed
- Removed references to unbuilt sibling tools (cli, mcp, vscode, extension,
  demo) from the README, landing page, and docs.
- Removed the dead `TEXT_THRESHOLDS.PARAGRAPH` constant and stale `@deprecated`
  tags on the live schema-version helpers; corrected the `hash.ts` algorithm
  note to FNV-1a.
- npm publishing migrated to OIDC Trusted Publishing via `release.yml` (no
  tokens, with provenance); removed `dependabot.yml`; added `package-lock.json`
  to CI push paths.

## 2.1.0 — 2026-03-28

### Added
- **Tree traversal utilities**: `flattenNodes`, `walkNodes`, `filterNodes` for DFS traversal
- **Query API**: `queryByRole`, `findFirst`, `findByRole` for searching node trees
- **Builder/factory API**: `createNode`, `createCapture` for programmatic capture construction
- **JSON renderer**: `renderJSON` — minimal structured output for LLM tool-calling
- **Markdown renderer**: `renderMarkdown` — LLM-friendly Markdown output mapping roles to headers, lists, tables
- **LLM diff summary**: `formatDiffForLLM` — concise human-readable change summary
- **Diff pre-processing**: `prepareDiff` / `PreparedCapture` — pre-flatten captures for repeated diffs
- **ROLES export**: `ROLES` array and `ROLES_SET` for programmatic role discovery
- **RENDERERS registry**: `{ html, ascii, llm, json, markdown }` for programmatic renderer discovery
- **Performance benchmarks**: vitest bench suite for diff, hash, render operations
- **Code coverage**: `@vitest/coverage-v8` integrated in CI
- **Handbook**: migration guide (v1→v2), recipes/cookbook page

### Fixed
- Prototype pollution guard now sanitizes all nested objects (not just top-level)
- TEXT_THRESHOLDS: PARAGRAPH threshold raised to 500 (was equal to SENTENCE at 150)
- Diff O(n²) safeguard: node matching switches to role-bucketed comparison above 2000 nodes per side; the optional `maxDiffNodes` truncation cap defaults to unlimited
- Handler collision: same-event handlers concatenated with `;` instead of overwriting
- ASCII renderer: container labels render inside boxes, not on border
- Hash: null-byte field separators prevent cross-field collisions
- nodeSimilarity: explicit mismatch penalty for different semantics
- Validation: circular reference detection, multi-error collection (up to 3 limit violations)
- Input size limits on `parse()` (50K lines, 2MB default)
- Version check uses dynamic SUPPORTED_SCHEMA_VERSIONS instead of hardcoded string
- Error class `name` property set correctly for logging
- normalizeText LRU cache (1000 entries) for repeated text
- Runtime type guards for JavaScript consumers on public functions
- 15+ documentation accuracy fixes (package names, primitive counts, API signatures)

### Changed
- Node engine requirement bumped to >=20.0.0 (Node 18 is EOL)
- TruffleHog CI action SHA-pinned
- Publish workflow no longer masks failures with continue-on-error
- CI tests Node 20 + 22 matrix
- Legacy `.eslintrc.cjs` removed (flat config only)

## 2.0.1 — 2026-03-25

### Fixed
- SHA-pin CI workflow actions (checkout, setup-node, codecov, pages actions) for supply chain security
- Bump picomatch to 4.0.2 to resolve ReDoS vulnerability (CVE-2024-4067)
- Add `tests/**` to CI push paths filter so test-only changes trigger the pipeline

## 2.0.0 — 2026-03-04

### Breaking
- **64-bit hashing**: `hashSync` now returns 16-character hex strings (FNV-1a 64-bit) instead of 8-character (djb2 32-bit). All fingerprints, node hashes, and content-addressed IDs have changed. If you stored hashes externally, they will no longer match.
- `sha256Sync` (deprecated alias) updated to match — still an alias for `hashSync`.

### Added
- **PatternSignal**: new `pattern` field on `UINode` for identifying reusable UI compositions (`search_bar`, `auth_form`, `product_card`, `nav_menu`, `data_table`, `wizard_step`, `media_player`, `chat_thread`, `dashboard_widget`, `custom`)
- `PatternKind` type and `VALID_PATTERN_KINDS` constant
- `PatternSignal` interface with `kind`, `name`, `variant`, and `slot` fields
- Pattern validation in `validateCapture()`
- Pattern included in `hashNodeShallow` / `hashNodeDeep` (via `includePattern` option, default: `true`)
- Pattern similarity scoring in `nodeSimilarity()`
- Pattern emitted as `data-wsk-pattern`, `data-wsk-pattern-name`, `data-wsk-pattern-variant`, `data-wsk-pattern-slot` attributes in HTML codegen
- `includePattern` option in `EmitHTMLOptions` and `HashOptions`

### Changed
- `hashSync` upgraded from djb2 (32-bit) to FNV-1a (64-bit) for dramatically lower collision probability in large captures
- README.md fully rewritten with comprehensive feature documentation, grammar reference, and human-friendly tone

## 1.0.0 — 2026-02-27

### Changed
- Promoted to v1.0.0 — production-ready release
- Added SECURITY.md, SHIP_GATE.md, SCORECARD.md
- Added Security & Data Scope and Scorecard to README

## 0.4.0 — 2026-02-18

### Added
- HANDBOOK.md — deep-dive guide covering grammar model, API reference, diffing, fingerprinting, error handling, and integration

### Changed
- README.md — rewritten with "At a Glance" section, ecosystem table, docs table, standardized badge row

## 0.3.1

- **feat**: Schema version compatibility helpers (`isSupportedSchemaVersion`, `CURRENT_SCHEMA_VERSION`, `SUPPORTED_SCHEMA_VERSIONS`)
- **feat**: Version validation in `validateCapture()` now uses `compat.ts` (extensible for future versions)
- **docs**: Getting Started workflow, schema versioning rules, error code reference
- **docs**: CHANGELOG.md

## 0.3.0

- **feat**: Error taxonomy (`WebSketchException`, `WebSketchError`, canonical error codes)
- **feat**: `validateCapture()` with resource limits (`maxNodes`, `maxDepth`, `maxStringLength`)
- **feat**: `parseCapture()` for strict parse + validate with typed exceptions
- **feat**: `formatWebSketchError()` for human-readable error output

## 0.2.0

- **feat**: ASCII rendering (`renderAscii`, `renderForLLM`, `renderStructure`)
- **feat**: Structural diff (`diff`, `formatDiff`, `formatDiffJson`)
- **feat**: Fingerprinting (`fingerprintCapture`, `fingerprintLayout`)
- **feat**: Text processing (`normalizeText`, `createTextSignal`, `hashSync`)
- **feat**: Node hashing and similarity scoring

## 0.1.0

- Initial release
- Grammar types (`UINode`, `UIRole`, `BBox01`, `WebSketchCapture`)
- Constants (`MAX_DEPTH`, `MAX_CHILDREN`, `BBOX_QUANT_STEP`)
