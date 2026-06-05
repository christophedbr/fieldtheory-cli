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
