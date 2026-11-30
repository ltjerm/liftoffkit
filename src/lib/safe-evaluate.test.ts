import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { launchBrowser } from "./scrape.js";
import { safeEvaluate } from "./safe-evaluate.js";

// bolt.new's bundle installs a global __name that is a function and returns undefined.
// Page scripts run after an init script, so they win over `globalThis.__name = ...`.
const HOSTILE = `<!doctype html><html><head><script>window.__name = () => {}</script></head><body style="height:2000px"><h1>Hello</h1></body></html>`;
const PLAIN = `<!doctype html><html><body style="height:2000px"><h1>Hello</h1></body></html>`;

let browser: Browser;

before(async () => {
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
});

async function open(html: string): Promise<Page> {
  const page = await browser.newPage();
  await page.setContent(html);
  return page;
}

test("raw page.evaluate throws when the page defines __name", async () => {
  const page = await open(HOSTILE);
  try {
    await assert.rejects(
      page.evaluate(() => {
        const q = (s: string) => s.toUpperCase();
        return q("ok");
      }),
      /q is not a function/,
    );
  } finally {
    await page.close();
  }
});

test("safeEvaluate survives a page-defined __name and does not replace it", async () => {
  const page = await open(HOSTILE);
  try {
    const result = await safeEvaluate(page, () => {
      const q = (s: string) => s.toUpperCase();
      const chrome = (e: string) => e.length > 0;
      return q("ok") + String(chrome("x"));
    });
    assert.equal(result, "OKtrue");

    const scrolled = await safeEvaluate(page, (y: number) => {
      const add = (n: number) => n + y;
      window.scrollTo(0, y);
      return add(1);
    }, 41);
    assert.equal(scrolled, 42);
    assert.equal(await page.evaluate(() => window.scrollY), 41);

    // The page's own __name is still the no-op (length 0, returns undefined),
    // and a later page script can replace it without throwing.
    const still = await page.evaluate(() => {
      const fn = (globalThis as { __name?: (...args: unknown[]) => unknown }).__name;
      return typeof fn === "function" ? fn.length + ":" + String(fn()) : "missing";
    });
    assert.equal(still, "0:undefined");

    const replaced = await page.evaluate(() => {
      (globalThis as { __name?: () => number }).__name = () => 7;
      return (globalThis as { __name?: () => number }).__name!();
    });
    assert.equal(replaced, 7);
  } finally {
    await page.close();
  }
});

test("safeEvaluate works when the page does not define __name", async () => {
  const page = await open(PLAIN);
  try {
    const result = await safeEvaluate(page, () => {
      const q = (s: string) => Array.from(s).join("-").toUpperCase();
      return q("Ab");
    });
    assert.equal(result, "A-B");
  } finally {
    await page.close();
  }
});
