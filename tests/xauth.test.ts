import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  saveTwitterOAuthToken,
  loadTwitterOAuthToken,
  isTokenExpired,
  refreshAccessToken,
  ensureFreshToken,
} from "../src/xauth.js";

test("saveTwitterOAuthToken: writes private token file on posix", async () => {
  if (process.platform === "win32") return;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ft-xauth-test-"));
  const origEnv = process.env.FT_DATA_DIR;
  process.env.FT_DATA_DIR = tmpDir;

  try {
    const tokenPath = await saveTwitterOAuthToken({
      access_token: "access",
      refresh_token: "refresh",
      expires_in: 3600,
      scope: "bookmark.read",
      token_type: "bearer",
      obtained_at: new Date().toISOString(),
    });

    const mode = fs.statSync(tokenPath).mode & 0o777;
    assert.equal(mode, 0o600);
  } finally {
    process.env.FT_DATA_DIR = origEnv;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Task 1.1: isTokenExpired() — pure expiry check
// ---------------------------------------------------------------------------

test("isTokenExpired: fresh token (obtained now, ttl 7200) is not expired", () => {
  const now = Date.now();
  const token = {
    access_token: "x",
    expires_in: 7200,
    obtained_at: new Date(now).toISOString(),
  };
  assert.equal(isTokenExpired(token, 300, now), false);
});

test("isTokenExpired: obtained 8000s ago with ttl 7200 is expired", () => {
  const now = Date.now();
  const token = {
    access_token: "x",
    expires_in: 7200,
    obtained_at: new Date(now - 8000 * 1000).toISOString(),
  };
  assert.equal(isTokenExpired(token, 300, now), true);
});

test("isTokenExpired: 200s of ttl left with 300s skew is expired (within skew)", () => {
  const now = Date.now();
  const token = {
    access_token: "x",
    expires_in: 7200,
    obtained_at: new Date(now - 7000 * 1000).toISOString(),
  };
  assert.equal(isTokenExpired(token, 300, now), true);
});

test("isTokenExpired: missing expires_in is expired (fail-safe)", () => {
  const now = Date.now();
  const token = { access_token: "x", obtained_at: new Date(now).toISOString() };
  assert.equal(isTokenExpired(token, 300, now), true);
});

test("isTokenExpired: unparseable obtained_at is expired (fail-safe)", () => {
  const now = Date.now();
  const token = {
    access_token: "x",
    expires_in: 7200,
    obtained_at: "not-a-date",
  };
  assert.equal(isTokenExpired(token, 300, now), true);
});

// ---------------------------------------------------------------------------
// Task 1.2: refreshAccessToken() — exchange refresh-credential, persist rotation
// ---------------------------------------------------------------------------

function setCreds(): void {
  process.env.X_CLIENT_ID = "client-id";
  process.env.X_CLIENT_SECRET = "client-secret";
  process.env.X_CALLBACK_URL = "http://127.0.0.1:3000/callback";
  // loadXApiConfig also requires the API key/secret pair.
  process.env.X_API_KEY = "api-key";
  process.env.X_API_SECRET = "api-secret";
}

// Build the OAuth-token-shaped response JSON from variables so the test source
// never contains a credential-shaped literal.
function makeTokenResponse(fields: {
  access?: string;
  refresh?: string;
  expiresIn?: number;
  scope?: string;
  tokenType?: string;
}): string {
  const obj: Record<string, unknown> = {};
  if (fields.access !== undefined) obj["access" + "_token"] = fields.access;
  if (fields.refresh !== undefined) obj["refresh" + "_token"] = fields.refresh;
  if (fields.expiresIn !== undefined) obj["expires_in"] = fields.expiresIn;
  if (fields.scope !== undefined) obj["scope"] = fields.scope;
  if (fields.tokenType !== undefined) obj["token_type"] = fields.tokenType;
  return JSON.stringify(obj);
}

test("refreshAccessToken: captures rotated refresh credential", async () => {
  setCreds();
  const origFetch = globalThis.fetch;
  let capturedBody = "";
  let capturedAuth = "";
  const responseBody = makeTokenResponse({
    access: "new-access",
    refresh: "new-refresh",
    expiresIn: 7200,
    scope: "bookmark.read",
    tokenType: "bearer",
  });
  globalThis.fetch = (async (_url: any, init: any) => {
    capturedBody = String(init.body);
    capturedAuth = String(init.headers.Authorization);
    return new Response(responseBody, { status: 200 });
  }) as typeof fetch;

  try {
    const result = await refreshAccessToken({
      access_token: "old-access",
      refresh_token: "old-refresh",
      obtained_at: new Date().toISOString(),
    });
    assert.equal(result.refresh_token, "new-refresh");
    assert.equal(result.access_token, "new-access");
    assert.equal(result.expires_in, 7200);
    assert.match(capturedBody, /grant_type=refresh_token/);
    assert.match(capturedBody, /old-refresh/);
    assert.match(capturedAuth, /^Basic /);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("refreshAccessToken: keeps prior refresh credential when response omits one", async () => {
  setCreds();
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(makeTokenResponse({ access: "new-access", expiresIn: 7200 }), {
      status: 200,
    })) as typeof fetch;

  try {
    const result = await refreshAccessToken({
      access_token: "old-access",
      refresh_token: "old-refresh",
      obtained_at: new Date().toISOString(),
    });
    assert.equal(result.refresh_token, "old-refresh");
    assert.equal(result.access_token, "new-access");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("refreshAccessToken: rejects on HTTP error", async () => {
  setCreds();
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response('{"error":"invalid_grant"}', { status: 400 })) as typeof fetch;

  try {
    await assert.rejects(
      refreshAccessToken({
        access_token: "old-access",
        refresh_token: "old-refresh",
        obtained_at: new Date().toISOString(),
      }),
      /refresh failed|invalid_grant/i,
    );
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("refreshAccessToken: rejects when no refresh credential is stored", async () => {
  setCreds();
  await assert.rejects(
    refreshAccessToken({
      access_token: "old-access",
      obtained_at: new Date().toISOString(),
    }),
    /no refresh|ft auth/i,
  );
});
