// Count free-preview signups (Stripe Customers tagged metadata.lk_signup=preview). Prints counts and
// per-day totals only, no emails, unless --list is passed.
import { getStripe } from "../lib/billing.js";
import { SIGNUP_TAG } from "../lib/signups.js";

const stripe = getStripe();
if (!stripe) { console.error("STRIPE_SECRET_KEY not set (source .env.worker first)"); process.exit(1); }
const list = process.argv.includes("--list");
const rows: { email: string | null; at: string; url: string }[] = [];
for await (const c of stripe.customers.search({ query: `metadata['lk_signup']:'${SIGNUP_TAG}'`, limit: 100 })) {
  rows.push({ email: c.email, at: c.metadata.lk_signup_at || new Date(c.created * 1000).toISOString(), url: c.metadata.lk_app_url || "" });
}
rows.sort((a, b) => a.at.localeCompare(b.at));
const byDay: Record<string, number> = {};
for (const r of rows) byDay[r.at.slice(0, 10)] = (byDay[r.at.slice(0, 10)] || 0) + 1;
console.log(`Preview signups: ${rows.length}`);
for (const [d, n] of Object.entries(byDay)) console.log(`  ${d}  ${n}`);
if (list) for (const r of rows) console.log(`${r.at}  ${r.email}  ${r.url}`);
