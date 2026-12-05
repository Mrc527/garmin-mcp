/**
 * garmin-mcp --login: exchange the personal API key for a bearer token and save it to
 * GARMIN_TOKEN_CACHE. There is no browser and no OAuth code: the Personal API needs only the key.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadConfig, loadLoginConfig, type AppConfig } from "../../src/config.js";
import { keyFingerprint } from "../../src/garmin/token.js";
import { closeServices, createServices, readTokenCache, runLogin, type LoginResult } from "../../src/server.js";
import { MOCK_KEY, jsonResponse, scriptedFetch, startMockGarmin, type MockGarmin } from "../helpers/mock-garmin.js";

let mock: MockGarmin;

beforeAll(async () => {
  mock = await startMockGarmin();
});

afterAll(async () => {
  await mock.close();
});

beforeEach(() => {
  mock.denyKey = false;
  mock.refuseTokens = false;
  mock.busy = false;
});

/** A temporary directory for a login's token cache. */
function tmpDir(): string {
  return mkdtempSync(join(tmpdir(), "garmin-mcp-login-"));
}

/** The environment of a login run against the mock (or another Garmin host). */
function envOf(cache: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    GARMIN_PERSONAL_API_KEY: MOCK_KEY,
    GARMIN_API_URL: mock.url,
    GARMIN_TOKEN_CACHE: cache,
    GARMIN_TIMEZONE: "Europe/Zurich",
    ...extra,
  };
}

/** Run the login and catch the outcome. */
async function login(config: AppConfig, opts: { sleep?: (ms: number) => Promise<void>; fetch?: typeof fetch } = {}) {
  const lines: string[] = [];
  const result = runLogin(config, { print: (line) => lines.push(line), ...opts });
  const outcome = await result.then(
    (ok: LoginResult) => ({ ok }),
    (error: unknown) => ({ error }),
  );
  return { ...outcome, lines };
}

describe("garmin-mcp --login", () => {
  it("exchanges the key, reads the profile and writes the token cache", async () => {
    const dir = tmpDir();
    const cache = join(dir, "token.json");
    const config = loadLoginConfig(envOf(cache));
    const run = await login(config);
    expect("ok" in run).toBe(true);
    const result = (run as { ok: LoginResult }).ok;
    expect(result.displayName).toBe(mock.username);
    expect(result.tokenCache).toBe(cache);
    expect(result.tokenExpiresAt).toBeGreaterThan(Date.now());

    // One exchange with the key, then the profile for the display name.
    expect(mock.tokenExchanges).toBe(1);
    expect(mock.requests.map((r) => r.path)).toEqual([
      "/personalapitoken-service/personal-api/personal-api-key/token",
      "/userprofile-service/userprofile/settings",
    ]);
    expect(mock.requests[0]!.authorization).toBe(`ApiKey ${MOCK_KEY}`);

    // The printed lines: what it does, then what to do with the result. Nothing secret.
    expect(run.lines[0]).toBe("Exchanging the personal API key for a token...");
    expect(run.lines[1]).toBe(
      `Garmin is connected as ${mock.username}. The token is saved to ${cache} (it is valid about 24 hours; the server re-exchanges it by itself).`,
    );
    expect(run.lines.join("\n")).not.toContain(MOCK_KEY);

    // The cache is private and holds the token, the fingerprint and the name — never the key.
    expect(statSync(cache).mode & 0o777).toBe(0o600);
    const text = readFileSync(cache, "utf8");
    expect(text).not.toContain(MOCK_KEY);
    const saved = JSON.parse(text);
    expect(saved.accessToken).toBeTruthy();
    expect(saved.accessTokenExpiresAt).toBe(result.tokenExpiresAt);
    expect(saved.keyFingerprint).toBe(keyFingerprint(MOCK_KEY));
    expect(saved.displayName).toBe(mock.username);

    // The server then starts from the cache and reads data without exchanging again.
    const served = loadConfig(envOf(cache));
    const fingerprint = keyFingerprint(MOCK_KEY);
    expect(readTokenCache(cache, fingerprint)?.accessToken).toBe(saved.accessToken);
    const services = createServices(served);
    const before = mock.tokenExchanges;
    expect(await services.activity!.accountInfo()).toMatchObject({ account: { display_name: mock.username } });
    expect((await services.activity!.check()).ok).toBe(true);
    expect(mock.tokenExchanges).toBe(before); // the fresh cached token is used as-is
    await closeServices(services);
  });

  it("a key Garmin refuses fails with the reconnect message, and writes nothing", async () => {
    const dir = tmpDir();
    const cache = join(dir, "token.json");
    mock.denyKey = true;
    const run = await login(loadLoginConfig(envOf(cache)));
    expect("error" in run).toBe(true);
    const error = (run as { error: unknown }).error as Error & { code?: string };
    expect(error.name).toBe("GarminAuthError");
    expect(error.code).toBe("invalid_key");
    expect(error.message).toBe(
      "Your Garmin key is no longer valid. Create a new personal API key on connect.garmin.com (settings, personal API token). Connect Garmin again.",
    );
    expect(existsSync(cache)).toBe(false);
    expect(run.lines.join("\n")).not.toContain(MOCK_KEY);
  });

  it("a busy token service says to try again later", async () => {
    const dir = tmpDir();
    const cache = join(dir, "token.json");
    mock.busy = true;
    const run = await login(loadLoginConfig(envOf(cache)));
    expect((run as { error: Error }).error.message).toBe(
      "Garmin's token service is busy right now. Try again later. If it keeps happening, try again in a few minutes.",
    );
    expect(existsSync(cache)).toBe(false);
  });

  it("a token service that answers an unknown status says to run --login again", async () => {
    const dir = tmpDir();
    const cache = join(dir, "token.json");
    const { fetch, requests } = scriptedFetch(() => jsonResponse({ error: "internal" }, 500));
    const run = await login(loadLoginConfig(envOf(cache)), { fetch, sleep: async () => {} });
    expect("error" in run).toBe(true);
    expect((run as { error: Error }).error.message).toBe(
      "Garmin's token service answered HTTP 500. Try again later. Run garmin-mcp --login again.",
    );
    expect(requests.length).toBe(1); // the answer counted: nothing was sent twice
    expect(existsSync(cache)).toBe(false);
  });

  it("an unreachable host fails with the network message and says to run --login again", async () => {
    const dir = tmpDir();
    const cache = join(dir, "token.json");
    const config = loadLoginConfig(envOf(cache, { GARMIN_API_URL: "http://127.0.0.1:1" }));
    const run = await login(config, { sleep: async () => {} }); // no real backoff between the three tries
    expect((run as { error: Error }).error.message).toBe(
      "Could not reach Garmin to get a token. Check the network and try again later. Run garmin-mcp --login again.",
    );
    expect(existsSync(cache)).toBe(false);
  });

  it("a key that is not a key is refused before any request", async () => {
    const dir = tmpDir();
    const cache = join(dir, "token.json");
    const before = mock.requests.length;
    const config = loadLoginConfig(envOf(cache, { GARMIN_PERSONAL_API_KEY: "short" }));
    const run = await login(config);
    const error = (run as { error: Error }).error;
    expect(error.name).toBe("InvalidKeyError");
    expect(error.message).toBe(
      "This does not look like a Garmin personal API key. Open connect.garmin.com, go to settings, personal API token, and copy the key (it is a long string, shown once).",
    );
    expect(run.lines).toHaveLength(0);
    expect(mock.requests.length).toBe(before); // nothing left this machine
  });

  it("--login without a cache file or a key is a configuration error", async () => {
    const dir = tmpDir();
    expect(() => loadLoginConfig(envOf(join(dir, "token.json"), { GARMIN_TOKEN_CACHE: "" }))).toThrow(
      "GARMIN_TOKEN_CACHE is not set. --login saves the token to that file: set it to a file path, for example ~/.config/garmin-mcp/token.json, and use the same value when you run the server.",
    );
    expect(() => loadLoginConfig(envOf(join(dir, "token.json"), { GARMIN_PERSONAL_API_KEY: "" }))).toThrow(/GARMIN_PERSONAL_API_KEY is not set/);
  });
});

describe("garmin-mcp --login (command line)", () => {
  /** Start the CLI and wait for the exit. */
  async function cli(env: Record<string, string>): Promise<{ code: number | null; stderr: string }> {
    const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts", "--login"], {
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    const code = await new Promise<number | null>((resolve) => child.on("exit", (c) => resolve(c)));
    return { code, stderr };
  }

  it("exchanges the key, prints the display name and exits 0; a refusal exits 1", async () => {
    const dir = mkdtempSync(join(tmpdir(), "garmin-mcp-login-cli-"));
    const cache = join(dir, "token.json");
    const env = envOf(cache);
    const ok = await cli(env);
    expect(ok.code, ok.stderr).toBe(0);
    expect(ok.stderr).toContain("Exchanging the personal API key for a token...");
    expect(ok.stderr).toContain(`[garmin-mcp] Garmin is connected as ${mock.username}. The token is saved in ${cache}; use the same GARMIN_TOKEN_CACHE when you start the server.`);
    expect(ok.stderr).not.toContain(MOCK_KEY);
    expect(readTokenCache(cache, keyFingerprint(MOCK_KEY))).toBeTruthy();

    mock.denyKey = true;
    const refused = await cli(env);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(/\[garmin-mcp\] login failed: Your Garmin key is no longer valid/);
    expect(refused.stderr).not.toContain(MOCK_KEY);
  });
});
