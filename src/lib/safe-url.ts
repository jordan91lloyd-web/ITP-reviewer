// ─── URL safety helpers for server-side fetches ──────────────────────────────
// Used wherever the server fetches a URL that came from a request body or from
// Procore data.
//
// 1. shouldSendProcoreAuth(url): only send the Procore bearer token to real
//    Procore API hosts — parsed hostname, never a substring check (a URL like
//    https://evil.tld/procore.com used to receive the token). S3 presigned URLs
//    must NOT receive an Authorization header (S3 returns 400 — CLAUDE.md #18).
//
// 2. isSafeFetchUrl(url): block SSRF to internal/private addresses. Only
//    https URLs to public hostnames are allowed.

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function isProcoreHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === "procore.com" || h.endsWith(".procore.com");
}

function isS3Host(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h.endsWith(".amazonaws.com") || h.startsWith("s3.") || h.includes(".s3.") || h.includes(".s3-");
}

/** True only for https URLs on a Procore-owned host that is not an S3 bucket. */
export function shouldSendProcoreAuth(url: string): boolean {
  const u = parse(url);
  if (!u || u.protocol !== "https:") return false;
  return isProcoreHost(u.hostname) && !isS3Host(u.hostname);
}

const PRIVATE_V4 = [
  /^10\./,
  /^127\./,
  /^0\./,
  /^169\.254\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
];

/**
 * True for https URLs whose host is a public DNS name (not localhost, not an
 * IP literal, not an internal name). Use before fetching any URL supplied by
 * a client.
 */
export function isSafeFetchUrl(url: string): boolean {
  const u = parse(url);
  if (!u || u.protocol !== "https:") return false;
  if (u.username || u.password) return false;

  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || !host.includes(".")) return false;               // localhost, single-label names
  if (host === "localhost" || host.endsWith(".localhost")) return false;
  if (host.endsWith(".internal") || host.endsWith(".local")) return false;
  if (host.includes(":")) return false;                          // IPv6 literal
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    if (PRIVATE_V4.some((re) => re.test(host))) return false;
    return false;                                                // no raw IPs at all
  }
  return true;
}
