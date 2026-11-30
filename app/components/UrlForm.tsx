"use client";

import { FormEvent, useEffect, useState } from "react";
import { URL_KEY, isValidHttpUrl, normalize, startCheckout } from "./checkout";

type Props = { pricingHref?: string; buttonLabel?: string; className?: string };
type Preview = { appUrl: string; name: string; headlines: string[]; subhead: string; tagline: string; ogImage?: string; locked: string[] };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export default function UrlForm({ pricingHref = "#pricing", buttonLabel = "Get free preview", className }: Props) {
  const [url, setUrl] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const v = normalize(url);
    if (!v || !isValidHttpUrl(v)) { setError("Enter a valid http(s) URL — e.g. https://yourapp.com"); return; }
    if (!EMAIL_RE.test(email.trim())) { setError("Enter your email to get the free preview."); return; }
    setError(null); setPreview(null); setBusy(true);
    try { sessionStorage.setItem(URL_KEY, v); window.dispatchEvent(new Event("lkit-url")); } catch {}
    try {
      const r = await fetch("/api/preview", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: v, email: email.trim() }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.preview) setPreview(j.preview); else setError(j.error || "Preview failed — please try again.");
    } catch { setError("Preview failed — please try again."); }
    setBusy(false);
  }

  // Coming back from Stripe Checkout via the back button can restore this page from bfcache with
  // `paying` still true; reset it so the Unlock button works again.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) setPaying(false); };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  async function unlock() {
    setPaying(true); setError(null);
    const err = await startCheckout(preview?.appUrl || normalize(url), "liftoff", email.trim());
    if (err) { setError(err); setPaying(false); }
  }

  return (
    <div className={className}>
      <form className="url-form preview-form" onSubmit={onSubmit} noValidate>
        <input type="url" name="url" inputMode="url" autoComplete="url" placeholder="https://yourapp.com" value={url}
          onChange={(e) => { setUrl(e.target.value); setError(null); }} aria-label="Your app URL" />
        <div className="preview-form-row">
          <input type="email" name="email" autoComplete="email" placeholder="you@email.com" value={email}
            onChange={(e) => { setEmail(e.target.value); setError(null); }} aria-label="Your email" />
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Reading your site…" : <>{buttonLabel} <span className="btn-arrow" aria-hidden="true">→</span></>}
          </button>
        </div>
      </form>
      <p className="form-hint">Free preview of your launch copy. Unlock the full kit for $29, one time. <a href={pricingHref}>See pricing</a>.</p>
      {busy ? <p className="form-msg" role="status">Reading your live site and drafting copy. This takes 10–40 seconds.</p> : null}
      {error ? <p className="form-msg error" role="status">{error}</p> : null}
      {preview ? (
        <div className="preview-card" role="region" aria-label="Your free preview">
          <p className="preview-kicker">Free preview · {preview.name}</p>
          <h3 className="preview-headline">{preview.headlines[0]}</h3>
          <p className="preview-subhead">{preview.subhead}</p>
          {preview.headlines.length > 1 ? (
            <div className="preview-block">
              <span className="preview-label">More headline options</span>
              <ul>{preview.headlines.slice(1).map((h) => <li key={h}>{h}</li>)}</ul>
            </div>
          ) : null}
          <div className="preview-block">
            <span className="preview-label">Product Hunt tagline</span>
            <p>{preview.tagline}</p>
          </div>
          <div className="preview-block preview-locked">
            <span className="preview-label">Unlock to get the rest of your kit</span>
            <ul>{preview.locked.map((l) => <li key={l}><span aria-hidden="true">🔒</span> {l}</li>)}</ul>
          </div>
          <button type="button" className="btn btn-primary btn-block" onClick={unlock} disabled={paying}>
            {paying ? "Opening checkout…" : <>Unlock the full kit: $29 <span className="btn-arrow" aria-hidden="true">→</span></>}
          </button>
          <p className="form-hint">Want a hosted landing page too? <a href={pricingHref}>Liftoff+ is $79</a>.</p>
        </div>
      ) : null}
    </div>
  );
}
