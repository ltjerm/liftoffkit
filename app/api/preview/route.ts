import { NextResponse } from "next/server";
import { getStripe } from "../../../src/lib/billing";
import { buildPreview, fetchLite } from "../../../src/lib/preview";
import { getLLM } from "../../../src/lib/providers/llm";
import { isEmail, recordSignup } from "../../../src/lib/signups";
import { UnsafeUrlError } from "../../../src/lib/ssrf";

export const runtime = "nodejs";
export const maxDuration = 60;

// Best-effort per-instance throttle: each preview costs an LLM call.
const hits = new Map<string, number[]>();
function limited(ip: string, max = 6, windowMs = 10 * 60_000) {
  const now = Date.now(); const h = (hits.get(ip) ?? []).filter((t) => now - t < windowMs);
  h.push(now); hits.set(ip, h); if (hits.size > 5000) hits.clear();
  return h.length > max;
}

export async function POST(req: Request) {
  let body: { url?: unknown; email?: unknown };
  try { body = await req.json(); } catch { return NextResponse.json({ error: "Bad request" }, { status: 400 }); }
  if (typeof body.url !== "string" || !body.url.trim() || body.url.length > 500) return NextResponse.json({ error: "Enter a valid URL" }, { status: 400 });
  if (!isEmail(body.email?.toString().trim())) return NextResponse.json({ error: "Enter a valid email to get your preview." }, { status: 400 });
  const email = String(body.email).trim();
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (limited(ip)) return NextResponse.json({ error: "Too many previews — try again in a few minutes." }, { status: 429 });

  let page;
  try { page = await fetchLite(body.url.trim()); }
  catch (e) {
    const msg = e instanceof UnsafeUrlError ? "That URL isn't reachable as a public website." : "We couldn't read that page. Check the URL and try again.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }

  // Signup = email + URL, stored as a tagged Stripe Customer. A storage failure never blocks the preview.
  const stripe = getStripe();
  if (stripe) await recordSignup(stripe, email, page.finalUrl).catch((e) => console.error("signup store failed", (e as Error).message));

  const preview = await buildPreview(page, getLLM());
  return NextResponse.json({ preview });
}
