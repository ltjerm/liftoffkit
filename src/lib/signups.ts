import type Stripe from "stripe";

/**
 * Signups live in Stripe as Customers tagged metadata.lk_signup = "preview" (Stripe is already our
 * job queue, so there is still no separate database). Count them with `npm run signups`.
 */
export const SIGNUP_TAG = "preview";
export const isEmail = (v: unknown): v is string => typeof v === "string" && v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);

export async function recordSignup(stripe: Stripe, email: string, appUrl: string): Promise<{ id: string; isNew: boolean }> {
  const e = email.trim().toLowerCase();
  const existing = (await stripe.customers.list({ email: e, limit: 1 })).data[0];
  const now = new Date().toISOString();
  if (existing) {
    const n = Number(existing.metadata.lk_preview_count || 0) + 1;
    await stripe.customers.update(existing.id, { metadata: { lk_signup: existing.metadata.lk_signup || SIGNUP_TAG, lk_signup_at: existing.metadata.lk_signup_at || now, lk_app_url: appUrl.slice(0, 450), lk_preview_count: String(n), lk_last_preview_at: now } });
    return { id: existing.id, isNew: !existing.metadata.lk_signup };
  }
  const c = await stripe.customers.create({ email: e, metadata: { lk_signup: SIGNUP_TAG, lk_signup_at: now, lk_app_url: appUrl.slice(0, 450), lk_preview_count: "1", lk_last_preview_at: now } });
  return { id: c.id, isNew: true };
}
