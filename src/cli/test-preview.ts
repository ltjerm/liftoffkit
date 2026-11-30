// Free-preview tests: HTML parsing (offline) + live lite fetch and template preview for a few sites.
// Usage: npm run test:preview [-- --offline]
import assert from "node:assert/strict";
import { buildPreview, decode, fetchLite, parseHtml } from "../lib/preview.js";
import { getLLM } from "../lib/providers/llm.js";
import { isEmail } from "../lib/signups.js";
import { assertSafeUrl, isPrivateIp } from "../lib/ssrf.js";

const html = `<!doctype html><html><head><title>Acme Notes &amp; Docs | Fast notes</title>
<meta name="description" content="Acme turns meeting chatter into tidy notes.">
<meta property="og:image" content="/og.png"><meta name="twitter:site" content="@acmenotes">
<link rel="icon" href="/favicon.ico"><script>var x = "<h1>nope</h1>";</script><style>h1{color:red}</style></head>
<body><nav><h2>Pricing</h2><a href="/pricing">Pricing</a></nav>
<h1>Notes that write themselves</h1><h2>Live transcription</h2><h3>Share in one click</h3>
<p>Try it free. Contact <a href="mailto:hi@acme.dev">hi@acme.dev</a> &#8212; or read our <a href="/privacy">Privacy</a>.</p></body></html>`;
const s = parseHtml(html, "acme.dev", "https://acme.dev/");
assert.equal(s.title, "Acme Notes & Docs | Fast notes");
assert.equal(s.meta["description"], "Acme turns meeting chatter into tidy notes.");
assert.equal(s.ogImage, "https://acme.dev/og.png");
assert.equal(s.favicon, "https://acme.dev/favicon.ico");
assert.deepEqual(s.headings.h1, ["Notes that write themselves"]);
assert.ok(!s.headings.h2.includes("Pricing"), "nav headings are excluded");
assert.ok(!s.text.includes("nope") && !s.text.includes("color:red"), "script/style stripped");
assert.equal(s.legalLinks.privacy, "https://acme.dev/privacy");
assert.equal(decode("a &#x2014; b &mdash; c"), "a — b — c");
assert.ok(isEmail("a@b.co") && !isEmail("nope") && !isEmail("a@b"));
const p = await buildPreview(s, { name: "stub", available: false, json: async () => null });
assert.ok(p.headlines.length >= 1 && p.subhead && p.tagline && p.locked.length > 3);
assert.equal(p.source, "template");
for (const ip of ["::ffff:7f00:1", "::ffff:a9fe:a9fe", "::ffff:127.0.0.1", "::ffff:0:7f00:1", "::7f00:1", "0:0:0:0:0:ffff:a00:1", "::1"]) assert.ok(isPrivateIp(ip), `${ip} must be private`);
assert.ok(!isPrivateIp("::ffff:808:808") && !isPrivateIp("2606:4700::1111"), "public v6 stays public");
for (const u of ["http://[::ffff:127.0.0.1]/", "http://[::ffff:169.254.169.254]/latest/meta-data", "http://[::ffff:7f00:1]/"]) await assert.rejects(assertSafeUrl(u), `${u} must be blocked`);
console.log("offline parse/preview tests: ok");

if (!process.argv.includes("--offline")) {
  await assert.rejects(fetchLite("http://127.0.0.1/"), "SSRF guard blocks loopback");
  for (const u of ["https://plausible.io", "https://tally.so", "https://typefully.com"]) {
    try { const r = await fetchLite(u); const pv = await buildPreview(r, getLLM()); console.log(`${u}: ${pv.name} | ${pv.headlines[0]} | ${pv.subhead.slice(0, 100)} [${pv.source}]`); }
    catch (e) { console.log(`${u}: ERROR ${(e as Error).message}`); }
  }
}
