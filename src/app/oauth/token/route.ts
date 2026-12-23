// ─── POST /oauth/token ────────────────────────────────────────────────────────
// OAuth 2.1 Token Endpoint.
//
// Handles two grant types:
//   1. authorization_code — exchanges code + code_verifier for access/refresh tokens
//   2. refresh_token      — exchanges refresh token for a new token pair
//
// Public client: no client_secret required (token_endpoint_auth_method=none).
// Tokens are stored as SHA-256 hashes in Supabase. The plain token is returned
// to the client exactly once.

import { NextRequest } from "next/server";
import { getProcoreUser } from "@/lib/procore";
import { getValidToken } from "@/lib/token-store";
import { tokenStoreCompanyId } from "@/lib/session";
import { emailAllowed, isCompanyMember } from "@/lib/access-policy";
import {
  validateClientId,
  verifyPkce,
  generateToken,
  hashToken,
  supabaseMcpClient,
  logMcpRequest,
} from "@/lib/mcp-oauth";

// ── Token lifetimes ───────────────────────────────────────────────────────────

const ACCESS_TOKEN_TTL_SECONDS = 3600;        // 1 hour
// Sliding: every refresh issues a new pair with a fresh 90 days, so the
// connector only lapses after 90 days without Claude using it.
const REFRESH_TOKEN_TTL_SECONDS = 90 * 24 * 3600; // 90 days idle
/** How long a rotated-out refresh token still works (lost-response retries). */
const REFRESH_GRACE_SECONDS = 60;

// ── CORS headers (token endpoint must allow cross-origin POST) ────────────────

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store",
    "Pragma": "no-cache",
  };
}

function tokenError(error: string, description: string, status = 400) {
  return Response.json(
    { error, error_description: description },
    { status, headers: corsHeaders() }
  );
}

// ── POST ──────────────────────────────────────────────────────────────────────

export async function POST(request: NextRequest) {
  logMcpRequest("token", request);

  // Token endpoint accepts application/x-www-form-urlencoded per OAuth 2.1
  const contentType = request.headers.get("content-type") ?? "";
  let params: URLSearchParams;

  if (contentType.includes("application/x-www-form-urlencoded")) {
    params = new URLSearchParams(await request.text());
  } else if (contentType.includes("application/json")) {
    // Some clients send JSON — be lenient
    const body = await request.json();
    params = new URLSearchParams(body as Record<string, string>);
  } else {
    params = new URLSearchParams(await request.text());
  }

  const grantType = params.get("grant_type") ?? "";
  const clientId = params.get("client_id") ?? "";

  console.log("[oauth/token] grant_type:", grantType, "client_id:", clientId);

  if (!validateClientId(clientId)) {
    return tokenError("invalid_client", "Unknown client_id", 401);
  }

  switch (grantType) {
    case "authorization_code":
      return handleAuthorizationCode(params, clientId);
    case "refresh_token":
      return handleRefreshToken(params, clientId);
    default:
      return tokenError("unsupported_grant_type", `Grant type "${grantType}" is not supported`);
  }
}

// ── CORS preflight ────────────────────────────────────────────────────────────

export async function OPTIONS(request: NextRequest) {
  logMcpRequest("token:OPTIONS", request);
  return new Response(null, { status: 204, headers: corsHeaders() });
}

// ── Authorization Code Exchange ───────────────────────────────────────────────

async function handleAuthorizationCode(params: URLSearchParams, clientId: string) {
  const code = params.get("code") ?? "";
  const redirectUri = params.get("redirect_uri") ?? "";
  const codeVerifier = params.get("code_verifier") ?? "";

  console.log("[oauth/token:auth_code] code:", code.slice(0, 10) + "...", "redirect_uri:", redirectUri);

  if (!code || !redirectUri || !codeVerifier) {
    return tokenError("invalid_request", "code, redirect_uri, and code_verifier are required");
  }

  const supabase = supabaseMcpClient();

  // Look up the authorization code
  const { data: codeRow, error: fetchError } = await supabase
    .from("mcp_oauth_codes")
    .select("*")
    .eq("code", code)
    .single();

  if (fetchError || !codeRow) {
    console.warn("[oauth/token:auth_code] Code not found");
    return tokenError("invalid_grant", "Authorization code is invalid or expired");
  }

  // Check expiry
  if (new Date(codeRow.expires_at) < new Date()) {
    console.warn("[oauth/token:auth_code] Code expired");
    return tokenError("invalid_grant", "Authorization code has expired");
  }

  // Check single-use
  if (codeRow.used) {
    console.warn("[oauth/token:auth_code] Code already used — possible replay");
    return tokenError("invalid_grant", "Authorization code has already been used");
  }

  // Check client_id matches
  if (codeRow.client_id !== clientId) {
    console.warn("[oauth/token:auth_code] client_id mismatch");
    return tokenError("invalid_grant", "client_id does not match");
  }

  // Check redirect_uri matches exactly
  if (codeRow.redirect_uri !== redirectUri) {
    console.warn("[oauth/token:auth_code] redirect_uri mismatch:", codeRow.redirect_uri, "vs", redirectUri);
    return tokenError("invalid_grant", "redirect_uri does not match");
  }

  // Verify PKCE
  if (!verifyPkce(codeVerifier, codeRow.code_challenge)) {
    console.warn("[oauth/token:auth_code] PKCE verification failed");
    return tokenError("invalid_grant", "PKCE code_verifier is invalid");
  }

  // Mark code as used
  await supabase
    .from("mcp_oauth_codes")
    .update({ used: true })
    .eq("code", code);

  // Issue tokens
  return issueTokenPair(clientId, codeRow.procore_user_id, codeRow.scope);
}

// ── Refresh Token Exchange ────────────────────────────────────────────────────

async function handleRefreshToken(params: URLSearchParams, clientId: string) {
  const refreshTokenPlain = params.get("refresh_token") ?? "";

  if (!refreshTokenPlain) {
    return tokenError("invalid_request", "refresh_token is required");
  }

  const refreshTokenHash = hashToken(refreshTokenPlain);
  const supabase = supabaseMcpClient();

  // Look up by hash
  const { data: tokenRow, error: fetchError } = await supabase
    .from("mcp_oauth_tokens")
    .select("*")
    .eq("refresh_token_hash", refreshTokenHash)
    .single();

  if (fetchError || !tokenRow) {
    console.warn("[oauth/token:refresh] Refresh token not found");
    return tokenError("invalid_grant", "Refresh token is invalid");
  }

  // Check expiry
  if (new Date(tokenRow.refresh_expires_at) < new Date()) {
    console.warn("[oauth/token:refresh] Refresh token expired");
    return tokenError("invalid_grant", "Refresh token has expired");
  }

  // Check client_id matches
  if (tokenRow.client_id !== clientId) {
    console.warn("[oauth/token:refresh] client_id mismatch");
    return tokenError("invalid_grant", "client_id does not match");
  }

  // Login policy still applies (allowlist + Fleek company membership): the
  // connector lasts indefinitely, so check again on every refresh. Only a
  // definite "no" ends the chain; a Procore blip doesn't disconnect Claude.
  if ((await procoreAccessCheck(String(tokenRow.procore_user_id))) === "denied") {
    console.warn(`[oauth/token:refresh] Access removed for Procore user ${tokenRow.procore_user_id}; ending connector chain`);
    await supabase.from("mcp_oauth_tokens").delete().eq("refresh_token_hash", refreshTokenHash);
    return tokenError("invalid_grant", "Access to Holdpoint has been removed");
  }

  // Rotation with a short grace period. Clients retry a refresh whose
  // response was lost, or send two at once; with instant revocation the retry
  // got invalid_grant and the connector disconnected. So the first use of a
  // refresh token marks it rotated (rotated_at) and leaves it valid for
  // REFRESH_GRACE_SECONDS; ONE more use within that window is honoured and
  // deletes it. Both steps are conditional updates, so concurrent requests
  // can't both win the same step.
  if (tokenRow.rotated_at) {
    const { data: claimed } = await supabase
      .from("mcp_oauth_tokens")
      .delete()
      .eq("refresh_token_hash", refreshTokenHash)
      .not("rotated_at", "is", null)
      .select("refresh_token_hash");
    if (!claimed || claimed.length === 0) {
      return tokenError("invalid_grant", "Refresh token is invalid");
    }
    console.warn("[oauth/token:refresh] Rotated refresh token reused within grace period; honoured once and revoked");
    return issueTokenPair(clientId, tokenRow.procore_user_id, tokenRow.scope);
  }

  const graceEnd = Date.now() + REFRESH_GRACE_SECONDS * 1000;
  const accessEnd = new Date(Math.min(new Date(tokenRow.expires_at).getTime(), graceEnd)).toISOString();
  const refreshEnd = new Date(Math.min(new Date(tokenRow.refresh_expires_at).getTime(), graceEnd)).toISOString();
  const { data: rotated, error: rotateError } = await supabase
    .from("mcp_oauth_tokens")
    .update({ rotated_at: new Date().toISOString(), refresh_expires_at: refreshEnd, expires_at: accessEnd })
    .eq("refresh_token_hash", refreshTokenHash)
    .is("rotated_at", null)
    .select("refresh_token_hash");

  if (rotateError) {
    // rotated_at column missing (migration 20261223000001 not run yet) or
    // another error: rotate without reuse detection — issue first, then
    // shorten the old pair to the grace period.
    console.error("[oauth/token:refresh] Rotation marker failed, plain grace rotation:", rotateError.message);
    const response = await issueTokenPair(clientId, tokenRow.procore_user_id, tokenRow.scope);
    if (!response.ok) return response;
    await supabase
      .from("mcp_oauth_tokens")
      .update({ refresh_expires_at: refreshEnd, expires_at: accessEnd })
      .eq("refresh_token_hash", refreshTokenHash);
    return response;
  }

  if (!rotated || rotated.length === 0) {
    // Another request rotated it a moment ago: this is the one allowed reuse.
    const { data: claimed } = await supabase
      .from("mcp_oauth_tokens")
      .delete()
      .eq("refresh_token_hash", refreshTokenHash)
      .select("refresh_token_hash");
    if (!claimed || claimed.length === 0) return tokenError("invalid_grant", "Refresh token is invalid");
    return issueTokenPair(clientId, tokenRow.procore_user_id, tokenRow.scope);
  }

  const response = await issueTokenPair(clientId, tokenRow.procore_user_id, tokenRow.scope);
  if (!response.ok) {
    // Couldn't issue: undo the rotation so the client's token still works.
    await supabase
      .from("mcp_oauth_tokens")
      .update({ rotated_at: null, refresh_expires_at: tokenRow.refresh_expires_at, expires_at: tokenRow.expires_at })
      .eq("refresh_token_hash", refreshTokenHash);
    return response;
  }

  // Housekeeping: drop this user's pairs whose refresh token is long expired.
  await supabase
    .from("mcp_oauth_tokens")
    .delete()
    .eq("procore_user_id", tokenRow.procore_user_id)
    .lt("refresh_expires_at", new Date(Date.now() - 24 * 3600 * 1000).toISOString());

  console.log("[oauth/token:refresh] Rotated: new pair issued, old pair in grace period");
  return response;
}

/**
 * Is this Procore user still allowed in? "denied" only when Procore answers
 * and the allowlist or company membership says no; "unknown" when there's no
 * stored Procore token or Procore can't be reached.
 */
async function procoreAccessCheck(procoreUserId: string): Promise<"allowed" | "denied" | "unknown"> {
  const token = await getValidToken(tokenStoreCompanyId(), procoreUserId);
  if (!token) return "unknown";
  let email: string | null;
  try {
    email = (await getProcoreUser(token)).login ?? null;
  } catch {
    return "unknown";
  }
  if (!email) return "unknown";
  if (!emailAllowed(email).allowed) return "denied";
  const member = await isCompanyMember(token, email);
  return member === false ? "denied" : member === true ? "allowed" : "unknown";
}

// ── Issue a new access + refresh token pair ───────────────────────────────────

async function issueTokenPair(clientId: string, procoreUserId: string, scope: string | null) {
  const accessTokenPlain = generateToken();
  const refreshTokenPlain = generateToken();
  const accessTokenHash = hashToken(accessTokenPlain);
  const refreshTokenHash = hashToken(refreshTokenPlain);

  const now = new Date();
  const accessExpiresAt = new Date(now.getTime() + ACCESS_TOKEN_TTL_SECONDS * 1000).toISOString();
  const refreshExpiresAt = new Date(now.getTime() + REFRESH_TOKEN_TTL_SECONDS * 1000).toISOString();

  const supabase = supabaseMcpClient();

  const { error: insertError } = await supabase
    .from("mcp_oauth_tokens")
    .insert({
      access_token_hash: accessTokenHash,
      refresh_token_hash: refreshTokenHash,
      client_id: clientId,
      procore_user_id: procoreUserId,
      scope: scope || null,
      expires_at: accessExpiresAt,
      refresh_expires_at: refreshExpiresAt,
    });

  if (insertError) {
    console.error("[oauth/token] Failed to store token:", insertError.message);
    return tokenError("server_error", "Failed to issue token", 500);
  }

  console.log("[oauth/token] Token pair issued for user:", procoreUserId);

  return Response.json(
    {
      access_token: accessTokenPlain,
      token_type: "Bearer",
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      refresh_token: refreshTokenPlain,
      scope: scope || undefined,
    },
    { headers: corsHeaders() }
  );
}
