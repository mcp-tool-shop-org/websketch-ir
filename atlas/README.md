# websketch-ir: how it works

Mapped at 2027-01-02 from commit 088eaf4 by Atlas 1.28.0.

## What this is

6 parts, mostly TypeScript (51 files), JavaScript (3), Astro (2) and CSS (2). Work enters through 5 doors; the busiest is CI, which reaches 3 parts. It publishes a package to npm, chosen by the tag. It deploys a site to GitHub Pages.

## What changed since 2027-01-02 (49d19f0)

- CI now also runs tests/wave-g8-remediation.test.ts.
- CI now also checks tests/.
- Release now also runs tests/wave-g8-remediation.test.ts.
- And 1 more change to a door.
- .github/workflows/ci.yml is now read by tests/wave-g8-remediation.test.ts.
- .github/workflows/pages.yml is now read by tests/wave-g8-remediation.test.ts.
- package.json is now also read by tests/wave-g8-remediation.test.ts.
- And 5 more new writers and readers of places.
- 2 files added and 17 changed content, across 5 parts.

## What comes in

1. **CI.** On a pull request to main; on a push to main touching 7 paths; or by hand. Runs site/check-site.mjs, site/astro.config.mjs, site/src/ and 32 more; builds src/; checks tests/.
2. **Release.** When a tag matching `v*` is pushed; or by hand. Runs tests/codegen.test.ts, tests/compat.test.ts, tests/diff.test.ts and 29 more; builds src/; checks tests/.
3. **Deploy site to GitHub Pages.** On a pull request to main touching 2 paths; on a push to main touching 2 paths; or by hand. Runs site/astro.config.mjs and site/src/.
4. **OpenSSF Scorecard.** On a `branch_protection_rule` event; on a schedule (`37 2 * * 6`), Saturday at 02:37 UTC; or by hand. Runs no file this map can see.
5. **@mcptoolshop/websketch-ir** (the package's entry, not published from here). Loads src/index.ts, src/codegen/index.ts, src/errors.ts and 1 more.

## What happens through CI

1. The workflow runs site/check-site.mjs, site/astro.config.mjs and site/src/ in the site and 32 files in tests; it builds src/ in src; it checks tests/ in tests.
2. It uploads coverage to Codecov.
3. It scans for secrets with TruffleHog.

## Who reads the results

CI writes nothing this map can see.

## The other doors

**Release** runs tests/codegen.test.ts, tests/compat.test.ts, tests/diff.test.ts and 29 more, builds src/, checks tests/, publishes a package to npm, chosen by the tag, and creates a GitHub release.

**Deploy site to GitHub Pages** runs site/astro.config.mjs and site/src/, and deploys the site on a push to main or by hand.

**OpenSSF Scorecard** runs no file this map can see and uploads a SARIF report to code scanning.

**@mcptoolshop/websketch-ir** (the package's entry, not published from here) loads src/index.ts, src/codegen/index.ts, src/errors.ts and 1 more.

## What breaks what

- **src** is imported only from tests, by 1 part (tests), and sits on the path of 3 doors.
- **the site** is imported by no other part and sits on the path of 2 doors.
- **tests** is imported by no other part and sits on the path of 2 doors.

## What tends to change together

No two source files changed together often enough to name.

Window: 180 days; a pair counts from 3 shared commits, since the window holds fewer than 30 qualifying commits.

## What no test touches

Every code part is imported by at least one test.

## Written but never read

No place this map can see is written, so none goes unread.

## Helpers that look duplicated

No two parts export a helper that looks alike.

## Generated, never hand-edited

Nothing in this repository writes to a tracked place this map can see.

## Hand-authored

People write .github/, the repository root and site/. Nothing in this repository writes to them.

## Where to start

.github/workflows/ci.yml → src/index.ts → src/text.ts → src/errors.ts → src/compat.ts

Read those in order to follow one pull request end to end.

Beside the path, src/errors.ts also calls src/grammar.ts.

## What this map cannot see

- 1 read goes to a path its caller passes, not to this repository.
- Statistics confidence is low: fewer than 30 qualifying commits in the window, and fewer than 25 source files reach 10 revisions.

Regenerate with `npx --yes @dogfood-lab/atlas map`.
