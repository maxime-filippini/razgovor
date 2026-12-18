/** Local credential files for the scripts. `.secrets/` is git-ignored. */
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { Credentials, refresh } from "../src/chatgpt/oauth.ts";

export const SECRETS_DIR = ".secrets";
export const CREDENTIALS_FILE = `${SECRETS_DIR}/chatgpt.json`;
export const HOST_FILE = `${SECRETS_DIR}/chatgpt-host.json`;
export const PENDING_FILE = `${SECRETS_DIR}/login-pending.json`;

export const writeJson = Effect.fnUntraced(function* (path: string, value: unknown) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(SECRETS_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${path}.tmp`;
  yield* fs.writeFileString(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  yield* fs.rename(tmp, path);
});

export const readJson = Effect.fnUntraced(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(path))) return undefined;
  return JSON.parse(yield* fs.readFileString(path)) as unknown;
});

export const readCredentials = readJson(CREDENTIALS_FILE).pipe(
  Effect.flatMap((json) =>
    json === undefined
      ? Effect.die(new Error(`No ${CREDENTIALS_FILE}. Run: bun scripts/login.ts start`))
      : Schema.decodeUnknownEffect(Credentials)(json),
  ),
);

/** A valid access token from `.secrets/chatgpt.json`, refreshing (and saving) it when expired. */
export const localAccessToken = Effect.gen(function* () {
  let credentials = yield* readCredentials;
  if (credentials.expiresAt - Date.now() < 60_000) {
    credentials = yield* refresh(credentials);
    yield* writeJson(CREDENTIALS_FILE, credentials);
  }
  return credentials.accessToken;
});
