/**
 * Wave G8 remediation regression tests for @mcptoolshop/websketch-ir.
 *
 * Covers:
 * - [aaafe83b] WCAG 2.2 accessible HTML emission (labels, icon buttons, alt, roles,
 *   responsive viewport meta, semantic table thead/tbody)
 * - [6ddcf9a9] renderJSONFlat includeId + cycle guard; diff() includeText/includeName parity
 * - [4d093736], [5fdb9ea4], [39af798d] CI timeouts, Node 22/24, safe Pages guards,
 *   test typecheck config, and docs/API alignment.
 */

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  assignNodeIds,
  createCapture,
  createNode,
  diff,
  emitHTML,
  emitNodeHTML,
  nodeSimilarity,
  renderJSONFlat,
  validateCapture,
} from "../src/index.js";
import type { UINode } from "../src/index.js";
import { makeCapture, makeNode } from "./fixtures/index.js";

const ROOT = path.resolve(import.meta.dirname, "..");

describe("Wave G8 remediation — websketch-ir", () => {
  describe("WCAG 2.2 HTML codegen ([aaafe83b])", () => {
    it("adds accessible labels to inputs, checkboxes, radios, and icon buttons", () => {
      const form = makeNode("FORM", [0, 0, 1, 0.5] as const, {
        children: [
          makeNode("INPUT", [0, 0, 0.5, 0.05] as const, { interactive: true, semantic: "Email" }),
          makeNode("INPUT", [0, 0.1, 0.5, 0.05] as const, { interactive: true }),
          makeNode("CHECKBOX", [0, 0.2, 0.05, 0.05] as const, { interactive: true }),
          makeNode("RADIO", [0, 0.3, 0.05, 0.05] as const, { interactive: true, semantic: "Plan A" }),
          makeNode("BUTTON", [0, 0.4, 0.1, 0.05] as const, {
            interactive: true,
            semantic: "Close",
            children: [makeNode("ICON", [0, 0.4, 0.05, 0.05] as const)],
          }),
          makeNode("LINK", [0.2, 0.4, 0.1, 0.05] as const, {
            interactive: true,
            children: [makeNode("ICON", [0.2, 0.4, 0.05, 0.05] as const)],
          }),
        ],
      });
      const html = emitNodeHTML(form);
      expect(html).toContain('aria-label="Email"');
      expect(html).toContain('aria-label="Text input"');
      expect(html).toContain('aria-label="Checkbox"');
      expect(html).toContain('aria-label="Plan A"');
      expect(html).toContain('type="button"');
      expect(html).toContain('aria-label="Close"');
      expect(html).toContain('aria-label="Link"');
    });

    it("emits empty alt for unnamed images, ARIA landmarks/status, thead/tbody tables, and responsive viewport", () => {
      const imgUnnamed = emitNodeHTML(makeNode("IMAGE", [0, 0, 0.2, 0.2] as const));
      expect(imgUnnamed).toContain('alt=""');
      expect(imgUnnamed).not.toContain('alt="IMAGE"');

      const imgNamed = emitNodeHTML(makeNode("IMAGE", [0, 0, 0.2, 0.2] as const, { semantic: "Hero logo" }));
      expect(imgNamed).toContain('alt="Hero logo"');

      const toast = emitNodeHTML(makeNode("TOAST", [0, 0, 0.3, 0.1] as const));
      expect(toast).toContain('role="status"');
      expect(toast).toContain('aria-live="polite"');

      const nav = emitNodeHTML(makeNode("NAV", [0, 0, 1, 0.1] as const));
      expect(nav).toContain('aria-label="Navigation"');

      const pagination = emitNodeHTML(makeNode("PAGINATION", [0, 0.9, 1, 0.1] as const));
      expect(pagination).toContain('aria-label="Pagination"');

      const modal = emitNodeHTML(makeNode("MODAL", [0.2, 0.2, 0.6, 0.6] as const));
      expect(modal).toContain('aria-label="Dialog"');

      const table = emitNodeHTML(
        makeNode("TABLE", [0, 0, 1, 0.5] as const, {
          semantic: "Metrics",
          children: [
            makeNode("HEADER", [0, 0, 1, 0.1] as const, { semantic: "Name" }),
            makeNode("TEXT", [0, 0.1, 1, 0.1] as const, { semantic: "Row 1" }),
          ],
        }),
      );
      expect(table).toContain('aria-label="Metrics"');
      expect(table).toContain("<thead>");
      expect(table).toContain('<th scope="col">');
      expect(table).toContain("<tbody>");
      expect(table).toContain("<td>");

      const doc = emitHTML(makeCapture(makeNode("PAGE", [0, 0, 1, 1] as const)), {
        fullDocument: true,
      });
      expect(doc).toContain('content="width=device-width, initial-scale=1"');
      expect(doc).toContain('data-wsk-capture-viewport="width=1920, height=1080"');
    });
  });

  describe("Option parity & cycle safety ([6ddcf9a9])", () => {
    it("honors includeId and stops safely on cycles in renderJSONFlat", () => {
      const btn: UINode = makeNode("BUTTON", [0.1, 0.1, 0.2, 0.05] as const, {
        id: "btn-primary-1",
        interactive: true,
      });
      const root: UINode = makeNode("PAGE", [0, 0, 1, 1] as const, {
        children: [btn],
      });
      // Introduce a cycle to ensure renderJSONFlat terminates safely
      btn.children = [root];

      const withId = renderJSONFlat(makeCapture(root), { includeId: true });
      expect(withId).toHaveLength(1);
      expect(withId[0].id).toBe("btn-primary-1");

      const withoutId = renderJSONFlat(makeCapture(root), { includeId: false });
      expect(withoutId).toHaveLength(1);
      expect(withoutId[0].id).toBeUndefined();
    });

    it("honors includeText and includeName options in nodeSimilarity and diff()", () => {
      const a = makeNode("BUTTON", [0.1, 0.1, 0.2, 0.05] as const, {
        interactive: true,
        name_hash: "name_aaa",
        text: { kind: "short", len: 4, hash: "text_111" },
      });
      const b = makeNode("BUTTON", [0.1, 0.1, 0.2, 0.05] as const, {
        interactive: true,
        name_hash: "name_bbb",
        text: { kind: "short", len: 4, hash: "text_222" },
      });

      const simStrict = nodeSimilarity(a, b, { includeText: true, includeName: true });
      const simIgnoringBoth = nodeSimilarity(a, b, { includeText: false, includeName: false });
      expect(simIgnoringBoth).toBeGreaterThan(simStrict);
      expect(simIgnoringBoth).toBeCloseTo(1, 5);

      const capA = makeCapture(makeNode("PAGE", [0, 0, 1, 1] as const, { children: [a] }));
      const capB = makeCapture(makeNode("PAGE", [0, 0, 1, 1] as const, { children: [b] }));
      const resNoText = diff(capA, capB, { includeText: false, includeName: false });
      expect(resNoText.summary.counts.text_changed).toBe(0);
    });
  });

  describe("CI, Pages, lint/typecheck, and docs contracts ([4d093736], [5fdb9ea4], [39af798d])", () => {
    it("enforces timeouts, Node 22/24, safe Pages guards, test typecheck, and updated docs", () => {
      const ci = fs.readFileSync(path.join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
      expect(ci).toContain("timeout-minutes: 15");
      expect(ci).toContain("timeout-minutes: 10");
      expect(ci).toContain("node: [22, 24]");
      expect(ci).not.toContain("node-version: 20");

      const pages = fs.readFileSync(path.join(ROOT, ".github", "workflows", "pages.yml"), "utf8");
      expect(pages).toContain("cancel-in-progress: false");
      expect(pages).toContain("if: github.event_name != 'pull_request'");
      expect(pages).toContain("npm run check");

      const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
      expect(pkg.scripts.typecheck).toContain("tsconfig.test.json");
      expect(pkg.scripts.lint).toContain("--max-warnings 0");

      const gettingStarted = fs.readFileSync(
        path.join(ROOT, "site", "src", "content", "docs", "handbook", "getting-started.md"),
        "utf8",
      );
      expect(gettingStarted).toContain("Node 20+");
      expect(gettingStarted).not.toContain("Node 18+");

      const siteCfg = fs.readFileSync(
        path.join(ROOT, "site", "src", "site-config.ts"),
        "utf8",
      );
      expect(siteCfg).toContain("DefaultSiteConfig");
      expect(siteCfg).toContain("renderAscii(capture, options?): string");
      expect(siteCfg).toContain("renderForLLM(capture, options?): string");

      const beginners = fs.readFileSync(
        path.join(ROOT, "site", "src", "content", "docs", "handbook", "beginners.md"),
        "utf8",
      );
      expect(beginners).toContain("Node.js 20");
      expect(beginners).not.toContain("Node.js 18");

      const apiRef = fs.readFileSync(
        path.join(ROOT, "site", "src", "content", "docs", "handbook", "api-reference.md"),
        "utf8",
      );
      expect(apiRef).toContain("(capture: WebSketchCapture, options?: RenderForLLMOptions) => string");

      const recipes = fs.readFileSync(
        path.join(ROOT, "site", "src", "content", "docs", "handbook", "recipes.md"),
        "utf8",
      );
      expect(recipes).not.toContain("similarityThreshold");
      expect(recipes).toContain("matchThreshold: 0.6");
      expect(recipes).not.toContain('createNode("REGION"');
      expect(recipes).toContain('createNode("SECTION"');
      expect(recipes).toContain("assignNodeIds(page)");
      expect(recipes).toContain("/websketch-ir/handbook/grammar/");
      expect(recipes).toContain("let lastCapture: WebSketchCapture | undefined;");

      // Execute the programmatic capture recipe and confirm validateCapture returns 0 issues
      const nav = createNode("NAV", [0, 0, 1, 0.06], {
        semantic: "main-nav",
        interactive: false,
        children: [
          createNode("LINK", [0.02, 0.01, 0.08, 0.04], { semantic: "home", interactive: true }),
          createNode("LINK", [0.12, 0.01, 0.1, 0.04], { semantic: "products", interactive: true }),
        ],
      });
      const hero = createNode("SECTION", [0, 0.06, 1, 0.4], {
        semantic: "hero",
        children: [
          createNode("TEXT", [0.1, 0.12, 0.8, 0.08], {
            semantic: "headline",
            text: { kind: "sentence", len: 42 },
          }),
          createNode("BUTTON", [0.35, 0.3, 0.3, 0.06], { semantic: "cta", interactive: true }),
        ],
      });
      const page = createNode("PAGE", [0, 0, 1, 1], { children: [nav, hero] });
      assignNodeIds(page);
      const capture = createCapture(page, {
        url: "https://example.com",
        viewport: { w_px: 1280, h_px: 800 },
      });
      expect(validateCapture(capture)).toEqual([]);

      // All READMEs guard findById() before passing node to getParent/findAncestor
      for (const name of fs.readdirSync(ROOT).filter((f) => /^README(\.[a-zA-Z-]+)?\.md$/.test(f))) {
        const text = fs.readFileSync(path.join(ROOT, name), "utf8");
        expect(text, `${name} must guard findById() result`).toContain("if (node) {");
      }
    });
  });
});
