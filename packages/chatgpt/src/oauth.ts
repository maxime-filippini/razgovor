/**
 * "Sign in with ChatGPT" OAuth: the pieces shared by the local login script
 * (authorization code + PKCE) and the Durable Object (refresh).
 *
 * Reference: https://developers.openai.com/siwc/token-sharing-open-source/sign-in
 * and openai/sign-in-with-chatgpt-devkit `packages/local/src/oauth.ts`.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

export const ISSUER = "https://auth.openai.com";
export const AUTHORIZE_URL = `${ISSUER}/api/accounts/authorize`;
export const TOKEN_URL = `${ISSUER}/api/accounts/oauth/token`;
export const RESOURCE = "https://api.openai.com/v1";
export const SCOPES = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
export const PLAN_SCOPE = "chatgpt.tokens.use.direct";

/** What the DO stores, and what the login script writes to `.secrets/chatgpt.json`. */
export const Credentials = Schema.Struct({
  clientId: Schema.String,
  accessToken: Schema.String,
  refreshToken: Schema.String,
  /** Epoch millis. */
  expiresAt: Schema.Number,
  scopes: Schema.Array(Schema.String),
  savedAt: Schema.String,
});
export type Credentials = typeof Credentials.Type;

/** A token endpoint error, by OAuth `error` code. */
export class TokenError extends Schema.TaggedError<TokenError>()("TokenError", {
  status: Schema.Number,
  code: Schema.String,
}) {
  /** The refresh token is dead: only a new sign-in helps. */
  get terminal(): boolean {
    return TERMINAL_REFRESH_ERRORS.has(this.code) || this.code === "invalid_client";
  }
}

const TERMINAL_REFRESH_ERRORS = new Set([
  "invalid_grant",
  "invalid_refresh_token",
  "token_expired",
  "refresh_token_expired",
  "refresh_token_invalidated",
  "refresh_token_reused",
]);

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

export const randomValue = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

export const codeChallenge = (verifier: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))).pipe(
    Effect.map((digest) => base64url(new Uint8Array(digest))),
  );

export interface AuthorizeParams {
  readonly clientId: string | undefined;
  readonly redirectUri: string;
  readonly state: string;
  readonly nonce: string;
  readonly challenge: string;
  readonly hostId: string;
  readonly appName: string;
}

export const authorizeUrl = (p: AuthorizeParams): string => {
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: p.clientId ?? "dynamic_agent_client",
    response_type: "code",
    redirect_uri: p.redirectUri,
    scope: SCOPES,
    resource: RESOURCE,
    state: p.state,
    nonce: p.nonce,
    code_challenge_method: "S256",
    code_challenge: p.challenge,
    ext_agent_host_id: p.hostId,
  }).toString();
  if (!p.clientId) url.searchParams.set("agent_name_hint", p.appName);
  return url.toString();
};

const TokenResponse = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.optional(Schema.String),
  id_token: Schema.optional(Schema.String),
  token_type: Schema.String,
  expires_in: Schema.Number,
  scope: Schema.optional(Schema.String),
});

const ErrorBody = Schema.Struct({
  error: Schema.optional(Schema.Union([Schema.String, Schema.Struct({ code: Schema.optional(Schema.String) })])),
});

const tokenRequest = (form: Record<string, string>) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.post(TOKEN_URL).pipe(
        HttpClientRequest.acceptJson,
        HttpClientRequest.bodyUrlParams(form),
      ),
    );
    const body = yield* response.json;
    if (response.status >= 400) {
      const parsed = Schema.decodeUnknownOption(ErrorBody)(body);
      const error = parsed._tag === "Some" ? parsed.value.error : undefined;
      const code = typeof error === "string" ? error : (error?.code ?? "unknown");
      return yield* new TokenError({ status: response.status, code });
    }
    return { body: yield* Schema.decodeUnknownEffect(TokenResponse)(body), receivedAt: Date.now() };
  });

const toCredentials = (
  clientId: string,
  data: typeof TokenResponse.Type,
  receivedAt: number,
  previous?: Credentials,
): Credentials => {
  const refreshToken = data.refresh_token ?? previous?.refreshToken;
  if (!refreshToken) throw new Error("token response has no refresh token");
  return {
    clientId,
    accessToken: data.access_token,
    refreshToken,
    expiresAt: receivedAt + data.expires_in * 1000,
    scopes: data.scope ? data.scope.split(/\s+/).filter(Boolean) : (previous?.scopes ?? []),
    savedAt: new Date(receivedAt).toISOString(),
  };
};

/** Decode a JWT payload without verifying it (the token came straight from the issuer over TLS). */
export const jwtClaims = (jwt: string): Record<string, unknown> => {
  const part = jwt.split(".")[1] ?? "";
  const json = atob(part.replaceAll("-", "+").replaceAll("_", "/"));
  return JSON.parse(json);
};

export const exchangeCode = (p: {
  readonly clientId: string;
  readonly code: string;
  readonly verifier: string;
  readonly redirectUri: string;
  readonly nonce: string;
}) =>
  Effect.gen(function* () {
    const { body, receivedAt } = yield* tokenRequest({
      grant_type: "authorization_code",
      client_id: p.clientId,
      code: p.code,
      code_verifier: p.verifier,
      redirect_uri: p.redirectUri,
      resource: RESOURCE,
    });
    if (body.id_token && jwtClaims(body.id_token).nonce !== p.nonce) {
      return yield* Effect.die(new Error("ID token nonce mismatch"));
    }
    const credentials = toCredentials(p.clientId, body, receivedAt);
    return { credentials, email: body.id_token ? jwtClaims(body.id_token).email : undefined };
  });

/**
 * Refresh. The refresh token rotates: the caller must persist the result
 * before using it, and must never run two refreshes at once.
 */
export const refresh = (previous: Credentials) =>
  tokenRequest({
    grant_type: "refresh_token",
    client_id: previous.clientId,
    refresh_token: previous.refreshToken,
    resource: RESOURCE,
  }).pipe(Effect.map(({ body, receivedAt }) => toCredentials(previous.clientId, body, receivedAt, previous)));
