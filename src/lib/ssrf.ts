import dns from "node:dns/promises";
import net from "node:net";

/** True if an IP is loopback, private, link-local, CGNAT, multicast, reserved, or metadata. */
export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||   // CGNAT
      (a === 169 && b === 254) ||             // link-local / cloud metadata
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||               // 192.0.0.0/24, 192.0.2.0/24
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224                                // multicast + reserved
    );
  }
  if (net.isIPv6(ip)) {
    const v = ip.toLowerCase();
    if (v === "::" || v === "::1") return true;
    const mapped = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIp(mapped[1]);
    // Embedded IPv4 in hex form (the URL parser turns [::ffff:127.0.0.1] into [::ffff:7f00:1]):
    // IPv4-mapped ::ffff:0:0/96, IPv4-translated ::ffff:0:0:0/96 and deprecated IPv4-compatible ::/96.
    const g = expandIPv6(v);
    if (g) {
      const zero = (n: number) => g.slice(0, n).every((x) => x === 0);
      const embedded = (zero(5) && g[5] === 0xffff) || (zero(4) && g[4] === 0xffff && g[5] === 0) || zero(6);
      if (embedded) return isPrivateIp([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255].join("."));
    }
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(v) || v.startsWith("64:ff9b:") || v.startsWith("2001:db8");
  }
  return true; // not an IP -> treat as unsafe
}

/** Expand an IPv6 literal (no zone id) into 8 numeric groups; null if it can't be parsed. */
function expandIPv6(v: string): number[] | null {
  let s = v;
  const v4 = s.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) { const b = v4.slice(1).map(Number); s = s.slice(0, v4.index) + ((b[0] << 8) | b[1]).toString(16) + ":" + ((b[2] << 8) | b[3]).toString(16); }
  const parts = s.split("::");
  if (parts.length > 2) return null;
  const head = parts[0] ? parts[0].split(":") : [];
  const tail = parts.length === 2 && parts[1] ? parts[1].split(":") : [];
  const fill = parts.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0) return null;
  const groups = [...head, ...Array(fill).fill("0"), ...tail].map((x) => parseInt(x, 16));
  return groups.length === 8 && groups.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? groups : null;
}

/**
 * Dev-only escape hatch: some sandboxes (including the LiftoffKit build box) use fake-IP DNS that maps every
 * public hostname into 198.18.0.0/15 and tunnels egress through a proxy. Set LKIT_DEV_FAKEIP_EGRESS=1 there.
 * Never set this in production (Vercel resolves real IPs).
 */
function devFakeIpAllowed(ip: string): boolean {
  if (process.env.LKIT_DEV_FAKEIP_EGRESS !== "1" || process.env.NODE_ENV === "production") return false;
  const m = ip.match(/^198\.(18|19)\.\d+\.\d+$/);
  return !!m;
}

export class UnsafeUrlError extends Error {}

const hostCache = new Map<string, Promise<boolean>>();
export const clearHostCache = () => hostCache.clear();

/** Resolve a hostname and return true only if every address is public. */
export function isPublicHost(hostname: string): Promise<boolean> {
  const h = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!hostCache.has(h)) {
    hostCache.set(h, (async () => {
      if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return false;
      if (net.isIP(h)) return !isPrivateIp(h);
      try {
        const addrs = await dns.lookup(h, { all: true, verbatim: true });
        return addrs.length > 0 && addrs.every((a) => !isPrivateIp(a.address) || devFakeIpAllowed(a.address));
      } catch { return false; }
    })());
  }
  return hostCache.get(h)!;
}

/** Validate a user-submitted URL. Throws UnsafeUrlError when it is not a public http(s) URL. */
export async function assertSafeUrl(raw: string): Promise<URL> {
  let u: URL;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`); } catch { throw new UnsafeUrlError(`Invalid URL: ${raw}`); }
  if (!["http:", "https:"].includes(u.protocol)) throw new UnsafeUrlError(`Protocol not allowed: ${u.protocol}`);
  if (u.username || u.password) throw new UnsafeUrlError("Credentials in URL not allowed");
  if (u.port && !["80", "443"].includes(u.port)) throw new UnsafeUrlError(`Port not allowed: ${u.port}`);
  if (!(await isPublicHost(u.hostname))) throw new UnsafeUrlError(`Host resolves to a non-public address: ${u.hostname}`);
  return u;
}
