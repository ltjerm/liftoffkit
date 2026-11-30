import type { ScrapeResult } from "./scrape";
import { assertSafeUrl } from "./ssrf";
import { z } from "zod";
import { heuristicBrand } from "./extract";
import { templateCopy } from "./generate/copy";
import type { LLMProvider } from "./providers/llm";

/**
 * Free preview: a lightweight, Chrome-free read of the page (plain fetch + HTML parse) so it can run
 * inside a Vercel function. The paid kit still goes through the full Playwright pipeline in the worker.
 */

const MAX_BYTES = 1_500_000;
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 LiftoffKitPreview/1.0";

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", copy: "©", trade: "™", reg: "®" };
export const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
  if (e[0] === "#") { const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; }
  return ENTITIES[e.toLowerCase()] ?? m;
});
const stripTags = (s: string) => decode(s.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
const attr = (tag: string, name: string) => { const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i")); return m ? decode(m[2] ?? m[3] ?? m[4] ?? "") : undefined; };

/** Parse raw HTML into the subset of ScrapeResult the brand heuristics and LLM extraction use. */
export function parseHtml(html: string, inputUrl: string, finalUrl: string): ScrapeResult {
  const body = html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, " ");
  const meta: Record<string, string> = {};
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const k = attr(tag, "property") || attr(tag, "name"); const v = attr(tag, "content");
    if (k && v && /^(og:|twitter:|description|keywords|theme-color|application-name|apple-itunes-app)/i.test(k)) meta[k.toLowerCase()] = v.slice(0, 500);
  }
  const main = body.replace(/<(nav|footer|header|aside)\b[\s\S]*?<\/\1>/gi, " ");
  const hs = (lvl: number) => [...main.matchAll(new RegExp(`<h${lvl}\\b[^>]*>([\\s\\S]*?)</h${lvl}>`, "gi"))].map((m) => stripTags(m[1])).filter(Boolean).slice(0, 20);
  const links = [...body.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)].map((m) => {
    const href = attr(m[1], "href"); if (!href) return null;
    try { return { text: stripTags(m[2]).slice(0, 80), href: new URL(href, finalUrl).toString() }; } catch { return null; }
  }).filter((l): l is { text: string; href: string } => !!l && /^(https?|mailto):/.test(l.href)).slice(0, 200);
  const iconTag = (html.match(/<link\b[^>]*rel\s*=\s*["']?[^"'>]*icon[^>]*>/i) ?? [])[0];
  const icon = iconTag ? attr(iconTag, "href") : undefined;
  const abs = (u?: string) => { if (!u) return undefined; try { return new URL(u, finalUrl).toString(); } catch { return undefined; } };
  const find = (re: RegExp) => links.find((l) => re.test(l.text) || re.test(l.href))?.href;
  const title = stripTags((html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i) ?? [])[1] ?? "");
  const themeColor = meta["theme-color"]?.startsWith("#") && meta["theme-color"].length === 7 ? [{ color: meta["theme-color"].toLowerCase(), count: 1 }] : [];
  return {
    inputUrl, finalUrl, fetchedAt: new Date().toISOString(), title, meta,
    headings: { h1: hs(1), h2: hs(2), h3: hs(3) },
    text: stripTags(body.replace(/<\/(p|div|li|h\d|section|br)>/gi, "\n$&")).slice(0, 20000),
    links,
    legalLinks: { privacy: find(/privacy/i), terms: find(/terms|tos\b|conditions/i), pricing: find(/pricing|plans/i) },
    favicon: abs(icon), ogImage: abs(meta["og:image"] || meta["twitter:image"]),
    colors: themeColor, ctaColors: [], fonts: [], scripts: [], detectedServices: [], screenshots: [], blockedRequests: [],
  };
}

const BLOCK_RE = /request could not be satisfied|access denied|attention required|just a moment\.\.\.|verify you are human|403 forbidden|404 not found|page not found/i;

/** Fetch a page with the SSRF guard applied to every redirect hop. Throws on non-HTML, errors, or bot walls. */
export async function fetchLite(rawUrl: string, timeoutMs = 10_000): Promise<ScrapeResult> {
  let url = await assertSafeUrl(rawUrl);
  const signal = AbortSignal.timeout(timeoutMs);
  for (let hop = 0; hop < 5; hop++) {
    const res = await fetch(url, { redirect: "manual", signal, headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml" } });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location"); if (!loc) throw new Error("Redirect without location");
      url = await assertSafeUrl(new URL(loc, url).toString()); continue;
    }
    if (res.status >= 400) throw new Error(`HTTP ${res.status}`);
    if (!/html/i.test(res.headers.get("content-type") ?? "text/html")) throw new Error("Not an HTML page");
    const reader = res.body?.getReader(); if (!reader) throw new Error("Empty response");
    const chunks: Uint8Array[] = []; let size = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); size += value.length; if (size > MAX_BYTES) { await reader.cancel().catch(() => {}); break; } }
    const html = new TextDecoder().decode(Buffer.concat(chunks));
    const s = parseHtml(html, rawUrl, url.toString());
    if (BLOCK_RE.test(s.title)) throw new Error("Bot-check or error page");
    return s;
  }
  throw new Error("Too many redirects");
}

export interface Preview {
  appUrl: string;
  name: string;
  headlines: string[];
  subhead: string;
  tagline: string;
  ogImage?: string;
  source: "llm" | "template";
  /** What unlocking adds, shown as locked rows. */
  locked: string[];
}

export const LOCKED = [
  "Full landing page copy: features, FAQ, CTAs, meta tags",
  "Product Hunt description + maker comment",
  "App Store subtitle, keywords, promo text",
  "Logo, favicons, OG + social images in your colors",
  "App Store / Product Hunt screenshot set",
  "Privacy policy + terms drafts",
  "7-day X launch plan with ready-to-post copy",
];

const withDeadline = <T,>(p: Promise<T>, ms: number): Promise<T | null> => Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))]);

const PreviewCopySchema = z.object({
  name: z.string().min(1),
  headlines: z.array(z.string().min(3)).min(1).max(5),
  subhead: z.string().min(10),
  tagline: z.string().min(3),
});

/**
 * Build the free preview. One small LLM call (not the full extract+copy chain the paid kit runs),
 * capped by `deadlineMs`; falls back to the deterministic template copy.
 */
export async function buildPreview(s: ScrapeResult, llm: LLMProvider, deadlineMs = 30_000): Promise<Preview> {
  const brand = heuristicBrand(s);
  const tpl = templateCopy(brand);
  let out: z.infer<typeof PreviewCopySchema> | null = null;
  if (llm.available) {
    out = await withDeadline(llm.json({
      system: "You write launch copy for indie software. Be concrete, specific, and plain-spoken. Use only facts from the page; never invent stats, customers, or testimonials. Avoid: seamless, empower, revolutionize, unleash, game-changer, cutting-edge, supercharge, elevate, leverage.",
      prompt: `Return JSON with keys: name (product name), headlines (3 landing-page headline options, each <=70 chars, different angles), subhead (one sentence, <=160 chars), tagline (Product Hunt tagline, <=60 chars).\n\nPage title: ${s.title}\nMeta: ${JSON.stringify(s.meta)}\nHeadings: ${JSON.stringify(s.headings)}\nVisible text (truncated):\n${s.text.slice(0, 6000)}`,
      schema: PreviewCopySchema, maxTokens: 4000,
    }), deadlineMs);
  }
  const cut = (v: string, n: number) => (v.length <= n ? v : v.slice(0, n - 1).replace(/\s+\S*$/, "") + "…");
  const headlines = [...new Set((out?.headlines ?? tpl.headlines).map((h) => h.trim()).filter(Boolean))].slice(0, 3).map((h) => cut(h, 90));
  return {
    appUrl: s.finalUrl, name: out?.name || brand.name, headlines,
    subhead: cut(out?.subhead || tpl.subhead, 200), tagline: cut(out?.tagline || tpl.productHunt.tagline, 60),
    ogImage: s.ogImage, source: out ? "llm" : "template", locked: LOCKED,
  };
}
