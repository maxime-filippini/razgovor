/**
 * Verifies the JWT that Cloudflare Access adds to every request it lets
 * through (`Cf-Access-Jwt-Assertion`, or the `CF_Authorization` cookie).
 * Deployed Workers don't get `ctx.access`, so this is how the Worker learns
 * who Access let in: signed by the team's keys, meant for this app's
 * audience tag, issued by the team, and not expired.
 * https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/
 */

interface Jwk extends JsonWebKey {
  readonly kid: string;
}

const CERTS_TTL_MS = 60 * 60 * 1000;
let certs: { readonly teamDomain: string; readonly keys: ReadonlyArray<Jwk>; readonly at: number } | undefined;

const fetchKeys = async (teamDomain: string, force: boolean): Promise<ReadonlyArray<Jwk>> => {
  if (!force && certs && certs.teamDomain === teamDomain && Date.now() - certs.at < CERTS_TTL_MS) return certs.keys;
  const response = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!response.ok) throw new Error(`Access certs: HTTP ${response.status}`);
  const { keys } = (await response.json()) as { keys: ReadonlyArray<Jwk> };
  certs = { teamDomain, keys, at: Date.now() };
  return keys;
};

const base64UrlBytes = (part: string): Uint8Array<ArrayBuffer> => {
  const base64 = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

const base64UrlJson = (part: string): Record<string, unknown> =>
  JSON.parse(new TextDecoder().decode(base64UrlBytes(part))) as Record<string, unknown>;

const cookieToken = (request: Request): string | undefined => {
  const cookie = request.headers.get("cookie") ?? "";
  for (const pair of cookie.split(";")) {
    const [name, ...value] = pair.trim().split("=");
    if (name === "CF_Authorization") return value.join("=");
  }
  return undefined;
};

export type Verified = { readonly ok: true; readonly email: string } | { readonly ok: false; readonly reason: string };

/** Returns the email in a valid Access JWT for `aud`, or why there is none. Never throws. */
export const verifyAccessJwt = async (
  request: Request,
  options: { readonly teamDomain: string; readonly aud: string },
): Promise<Verified> => {
  try {
    const token = request.headers.get("cf-access-jwt-assertion") ?? cookieToken(request);
    if (!token) return { ok: false, reason: "no Access token" };
    const [headerPart, payloadPart, signaturePart] = token.split(".");
    if (!headerPart || !payloadPart || !signaturePart) return { ok: false, reason: "malformed Access token" };
    const header = base64UrlJson(headerPart);
    if (header.alg !== "RS256" || typeof header.kid !== "string") return { ok: false, reason: "unexpected token algorithm" };

    let jwk = (await fetchKeys(options.teamDomain, false)).find((key) => key.kid === header.kid);
    // Access rotates its keys; refetch once before giving up on an unknown kid.
    jwk ??= (await fetchKeys(options.teamDomain, true)).find((key) => key.kid === header.kid);
    if (!jwk) return { ok: false, reason: "unknown signing key" };

    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, [
      "verify",
    ]);
    const signed = new TextEncoder().encode(`${headerPart}.${payloadPart}`);
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, base64UrlBytes(signaturePart), signed);
    if (!valid) return { ok: false, reason: "bad token signature" };

    const claims = base64UrlJson(payloadPart);
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!audiences.includes(options.aud)) return { ok: false, reason: "token for another audience" };
    if (claims.iss !== `https://${options.teamDomain}`) return { ok: false, reason: "token from another issuer" };
    const now = Date.now() / 1000;
    if (typeof claims.exp !== "number" || claims.exp < now) return { ok: false, reason: "token expired" };
    if (typeof claims.nbf === "number" && claims.nbf > now + 60) return { ok: false, reason: "token not yet valid" };
    if (typeof claims.email !== "string") return { ok: false, reason: "token has no email" };
    return { ok: true, email: claims.email };
  } catch (error) {
    return { ok: false, reason: `token check failed: ${error instanceof Error ? error.message : String(error)}` };
  }
};
