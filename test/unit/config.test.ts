import { execFile } from "node:child_process";
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  callLimitsFromEnv,
  describeConfig,
  envValue,
  expandPath,
  inspectTokenCache,
  isLoopback,
  loadConfig,
  loadLoginConfig,
  personalKeyFromEnv,
  readSecret,
} from "../../src/config.js";
import { fileTokenSink, readTokenCache, writeTokenCache } from "../../src/server.js";
import { DEFAULT_ENDPOINTS } from "../../src/garmin/endpoints.js";
import { keyFingerprint, type StoredGarminToken } from "../../src/garmin/token.js";
import { fakeJwt, fakeJwtExpiresAt } from "../helpers/mock-garmin.js";

// Invented test data only.
const KEY = "invented-personal-key";
const KEY2 = "invented-other-key";
const base = { GARMIN_PERSONAL_API_KEY: KEY, GARMIN_TIMEZONE: "Europe/Zurich" };

describe("envValue and readSecret", () => {
  it("trims values and treats empty or blank as unset", () => {
    expect(envValue({ X: "  hi  " }, "X")).toBe("hi");
    expect(envValue({ X: " " }, "X")).toBeUndefined();
    expect(envValue({ X: "" }, "X")).toBeUndefined();
    expect(envValue({}, "X")).toBeUndefined();
  });

  it("reads a secret directly, else from the NAME_FILE file, never from a missing file", () => {
    const dir = mkdtempSync(join(tmpdir(), "garmin-mcp-config-"));
    writeFileSync(join(dir, "key"), "key-from-a-file\n");
    expect(readSecret({ X: "  direct  " }, "X")).toBe("direct");
    expect(readSecret({ X_FILE: join(dir, "key") }, "X")).toBe("key-from-a-file");
    expect(readSecret({ X: " ", X_FILE: join(dir, "key") }, "X")).toBe("key-from-a-file");
    expect(readSecret({}, "X")).toBeUndefined();
    expect(() => readSecret({ X_FILE: join(dir, "missing") }, "X")).toThrow(/X_FILE/);
    expect(personalKeyFromEnv({ GARMIN_PERSONAL_API_KEY: KEY })).toBe(KEY);
    expect(personalKeyFromEnv({ GARMIN_PERSONAL_API_KEY: "  " })).toBeUndefined();
  });
});

describe("loadConfig", () => {
  it("applies the Garmin defaults", () => {
    const c = loadConfig(base);
    expect(c.garmin.personalKey).toBe(KEY);
    expect(c.garmin.tokenCache).toBeUndefined();
    expect(c.garmin.endpoints).toEqual(DEFAULT_ENDPOINTS);
    expect(DEFAULT_ENDPOINTS.apiUrl).toBe("https://personal.connectapi.garmin.com");
    expect(c.units).toBe("metric");
    expect(c.readOnly).toBe(false);
    expect(c.timeZone).toBe("Europe/Zurich");
    expect(c.transport).toBe("stdio");
    expect(c.http).toMatchObject({ host: "127.0.0.1", port: 3000, allowedHosts: [], allowedOrigins: [] });
    expect(c.secrets).toEqual([KEY]);
    expect(c.callLimits).toEqual({ perMinute: 10, perUserPerDay: 0, perUserPerWeek: 0 });
  });

  it("needs the personal key, and says where to create one", () => {
    expect(() => loadConfig({})).toThrow(/GARMIN_PERSONAL_API_KEY is not set.*connect\.garmin\.com/);
    expect(() => loadConfig({ GARMIN_PERSONAL_API_KEY: "   " })).toThrow(/GARMIN_PERSONAL_API_KEY is not set/);
  });

  it("reads the personal key from GARMIN_PERSONAL_API_KEY_FILE", () => {
    const dir = mkdtempSync(join(tmpdir(), "garmin-mcp-config-"));
    const file = join(dir, "key");
    writeFileSync(file, "key-from-a-file\n");
    const c = loadConfig({ GARMIN_PERSONAL_API_KEY_FILE: file });
    expect(c.garmin.personalKey).toBe("key-from-a-file");
    expect(c.secrets).toEqual(["key-from-a-file"]);
  });

  it("reads the Garmin call limits (0 = no limit, empty = unset, other values refused)", () => {
    expect(callLimitsFromEnv({})).toEqual({ perMinute: 10, perUserPerDay: 0, perUserPerWeek: 0 });
    expect(callLimitsFromEnv({ GARMIN_CALLS_PER_MINUTE: "0", GARMIN_CALLS_PER_USER_PER_DAY: " 250 " })).toEqual({ perMinute: 0, perUserPerDay: 250, perUserPerWeek: 0 });
    expect(callLimitsFromEnv({ GARMIN_CALLS_PER_MINUTE: "", GARMIN_CALLS_PER_USER_PER_DAY: " " })).toEqual({ perMinute: 10, perUserPerDay: 0, perUserPerWeek: 0 });
    // The web service's own default (100 a day, 100 a week) applies only while the variable is unset.
    expect(callLimitsFromEnv({}, { perUserPerDay: 100, perUserPerWeek: 100 })).toEqual({ perMinute: 10, perUserPerDay: 100, perUserPerWeek: 100 });
    expect(callLimitsFromEnv({ GARMIN_CALLS_PER_USER_PER_DAY: "" }, { perUserPerDay: 100 }).perUserPerDay).toBe(100);
    expect(callLimitsFromEnv({ GARMIN_CALLS_PER_USER_PER_DAY: "0" }, { perUserPerDay: 100 }).perUserPerDay).toBe(0);
    for (const bad of ["ten", "-1", "1.5", "1e3", "0x10"]) {
      expect(() => callLimitsFromEnv({ GARMIN_CALLS_PER_MINUTE: bad }), bad).toThrow(`GARMIN_CALLS_PER_MINUTE must be a whole number of 0 or more (0 means no limit), got "${bad}"`);
    }
    expect(() => callLimitsFromEnv({ GARMIN_CALLS_PER_USER_PER_DAY: "lots" })).toThrow(/GARMIN_CALLS_PER_USER_PER_DAY must be a whole number/);
    expect(() => callLimitsFromEnv({ GARMIN_CALLS_PER_USER_PER_WEEK: "x" })).toThrow(/GARMIN_CALLS_PER_USER_PER_WEEK must be a whole number/);
    expect(loadConfig({ ...base, GARMIN_CALLS_PER_MINUTE: "30", GARMIN_CALLS_PER_USER_PER_DAY: "500" }).callLimits).toEqual({ perMinute: 30, perUserPerDay: 500, perUserPerWeek: 0 });
    expect(() => loadConfig({ ...base, GARMIN_CALLS_PER_MINUTE: "fast" })).toThrow(/GARMIN_CALLS_PER_MINUTE/);
  });

  it("warns when a token cache is there but cannot be used, not when it is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "garmin-mcp-cache-"));
    const broken = join(dir, "tokens.json");
    writeFileSync(broken, "{}");
    const warnings: string[] = [];
    const c = loadConfig({ ...base, GARMIN_TOKEN_CACHE: broken }, {}, (w) => warnings.push(w));
    expect(c.garmin.tokenCache).toBe(broken);
    expect(warnings).toEqual([`The token cache ${broken} (GARMIN_TOKEN_CACHE) holds no Garmin token. The key will be exchanged again.`]);
    const quiet: string[] = [];
    const missing = join(dir, "never-written.json");
    expect(loadConfig({ ...base, GARMIN_TOKEN_CACHE: missing }, {}, (w) => quiet.push(w)).garmin.tokenCache).toBe(missing);
    expect(quiet).toEqual([]);
  });

  it("reads units, read-only and the HTTP settings", () => {
    const c = loadConfig({ ...base, GARMIN_UNITS: "Imperial", GARMIN_READ_ONLY: "yes", MCP_HTTP_PORT: "4100", MCP_HTTP_ALLOWED_HOSTS: "a.example.com, b.example.com" });
    expect(c.units).toBe("imperial");
    expect(c.readOnly).toBe(true);
    expect(c.http.port).toBe(4100);
    expect(c.http.allowedHosts).toEqual(["a.example.com", "b.example.com"]);
  });

  it("treats empty and blank values as unset (Docker Compose passes unset variables as empty strings)", () => {
    const c = loadConfig({
      ...base,
      GARMIN_UNITS: "",
      GARMIN_READ_ONLY: "",
      GARMIN_TOKEN_CACHE: " ",
      GARMIN_API_URL: " ",
      GARMIN_TIMEZONE: " ",
      TZ: "America/New_York",
      MCP_TRANSPORT: "",
      MCP_HTTP_HOST: "",
      MCP_HTTP_PORT: "",
      PORT: "4200",
      MCP_HTTP_TOKEN: "",
    });
    expect(c.garmin.personalKey).toBe(KEY);
    expect(c.garmin.tokenCache).toBeUndefined();
    expect(c.garmin.endpoints).toEqual(DEFAULT_ENDPOINTS);
    expect(c.units).toBe("metric");
    expect(c.readOnly).toBe(false);
    expect(c.timeZone).toBe("America/New_York");
    expect(c.transport).toBe("stdio");
    expect(c.http).toMatchObject({ host: "127.0.0.1", port: 4200 });
    expect(c.http.token).toBeUndefined();
    expect(() => loadConfig({})).toThrow(/GARMIN_PERSONAL_API_KEY is not set/);
  });

  it("takes the time zone from GARMIN_TIMEZONE, else an IANA TZ, else the system", () => {
    expect(loadConfig(base).timeZone).toBe("Europe/Zurich");
    const { GARMIN_TIMEZONE: _unused, ...noZone } = base;
    expect(loadConfig({ ...noZone, TZ: "Asia/Tokyo" }).timeZone).toBe("Asia/Tokyo");
    const warnings: string[] = [];
    const c = loadConfig({ ...noZone, TZ: ":/etc/localtime" }, {}, (w) => warnings.push(w));
    expect(c.timeZone.length).toBeGreaterThan(0);
    expect(warnings.join(" ")).toMatch(/TZ ":\/etc\/localtime" is not an IANA time zone/);
  });

  it("validates input", () => {
    expect(() => loadConfig({ ...base, GARMIN_UNITS: "nautical" })).toThrow(/GARMIN_UNITS/);
    expect(() => loadConfig({ ...base, GARMIN_TIMEZONE: "Mars/Olympus" })).toThrow(/GARMIN_TIMEZONE.*not a valid IANA time zone/);
    expect(() => loadConfig({ ...base, GARMIN_READ_ONLY: "maybe" })).toThrow(/GARMIN_READ_ONLY/);
    expect(() => loadConfig({ ...base, MCP_HTTP_PORT: "99999" })).toThrow(/MCP_HTTP_PORT must be a valid port/);
    expect(() => loadConfig({ ...base, MCP_TRANSPORT: "carrier-pigeon" })).toThrow(/MCP_TRANSPORT/);
    // The personal key travels to the host: https, or http on this machine only.
    expect(() => loadConfig({ ...base, GARMIN_API_URL: "http://api.example.com" })).toThrow(/GARMIN_API_URL must use https/);
    expect(() => loadConfig({ ...base, GARMIN_API_URL: "ftp://api.example.com" })).toThrow(/must be an https URL/);
    expect(() => loadConfig({ ...base, GARMIN_API_URL: "https://user:pw@api.example.com" })).toThrow(/user name or password/);
    expect(() => loadConfig({ ...base, GARMIN_API_URL: "https://api.example.com?x=1" })).toThrow(/query or a fragment/);
    expect(() => loadConfig({ ...base, GARMIN_API_URL: "not a url" })).toThrow(/not a valid URL/);
    const ok = loadConfig({ ...base, GARMIN_API_URL: "http://127.0.0.1:9999/personalapitoken-service/" });
    expect(ok.garmin.endpoints.apiUrl).toBe("http://127.0.0.1:9999/personalapitoken-service");
  });

  it("warns about a custom Garmin host, and names it in the description", () => {
    const warnings: string[] = [];
    const c = loadConfig({ ...base, GARMIN_API_URL: "https://personal.connectapi.garmin.com.cn" }, {}, (w) => warnings.push(w));
    expect(c.garmin.endpoints.apiUrl).toBe("https://personal.connectapi.garmin.com.cn");
    expect(warnings.join(" ")).toMatch(/custom Garmin host \(GARMIN_API_URL\)/);
    expect(describeConfig(c).custom_endpoints).toEqual(["GARMIN_API_URL"]);
  });

  it("refuses an unauthenticated public HTTP bind", () => {
    expect(() => loadConfig(base, { transport: "http", host: "0.0.0.0" })).toThrow(/MCP_HTTP_TOKEN/);
    const c = loadConfig({ ...base, MCP_HTTP_TOKEN: "long-random-token-value" }, { transport: "http", host: "0.0.0.0" });
    expect(c.http.token).toBe("long-random-token-value");
    expect(c.secrets).toContain("long-random-token-value");
    expect(loadConfig(base, { transport: "http" }).http.host).toBe("127.0.0.1");
    expect(isLoopback("127.0.0.1")).toBe(true);
    expect(isLoopback("::1")).toBe(true);
    expect(isLoopback("localhost")).toBe(true);
    expect(isLoopback("0.0.0.0")).toBe(false);
    expect(isLoopback("10.0.0.4")).toBe(false);
  });

  it("never shows the personal key or the HTTP token in the description", () => {
    const c = loadConfig({ ...base, MCP_HTTP_TOKEN: "long-random-token-value", GARMIN_TOKEN_CACHE: join(tmpdir(), "cache.json") });
    const text = JSON.stringify(describeConfig(c));
    for (const secret of c.secrets) expect(text).not.toContain(secret);
    expect(describeConfig(c)).toEqual({ garmin_key: "set", token_cache: c.garmin.tokenCache, units: "metric", read_only: false, time_zone: "Europe/Zurich" });
  });
});

describe("loadLoginConfig (--login)", () => {
  const cache = join(mkdtempSync(join(tmpdir(), "garmin-mcp-login-")), "tokens.json");

  it("needs the personal key and GARMIN_TOKEN_CACHE, and nothing else", () => {
    const c = loadLoginConfig({ ...base, GARMIN_TOKEN_CACHE: cache });
    expect(c.garmin.personalKey).toBe(KEY);
    expect(c.garmin.tokenCache).toBe(cache);
    expect(c.transport).toBe("stdio");
    expect(() => loadLoginConfig({})).toThrow(/GARMIN_PERSONAL_API_KEY is not set/);
    expect(() => loadLoginConfig(base)).toThrow(/GARMIN_TOKEN_CACHE is not set/);
  });

  it("expands a leading ~ in GARMIN_TOKEN_CACHE and makes the path absolute", () => {
    expect(expandPath("~")).toBe(homedir());
    expect(expandPath("~/.config/garmin-mcp/token.json")).toBe(join(homedir(), ".config/garmin-mcp/token.json"));
    expect(expandPath("tokens.json")).toBe(join(process.cwd(), "tokens.json"));
    expect(expandPath("/srv/tokens.json")).toBe("/srv/tokens.json");
    expect(loadLoginConfig({ ...base, GARMIN_TOKEN_CACHE: "~/.config/garmin-mcp/token.json" }).garmin.tokenCache).toBe(join(homedir(), ".config/garmin-mcp/token.json"));
    expect(loadLoginConfig({ ...base, GARMIN_TOKEN_CACHE: "cache/token.json" }).garmin.tokenCache).toBe(join(process.cwd(), "cache/token.json"));
    // A missing cache is fine for the server: it exchanges the key on every start then.
    expect(() => loadConfig({ ...base, GARMIN_TOKEN_CACHE: "~/garmin-mcp-test-missing-cache.json" })).not.toThrow();
  });
});

describe("token cache (GARMIN_TOKEN_CACHE)", () => {
  const fp = keyFingerprint(KEY);
  const access = fakeJwt({ claims: { user: "cachetester" } });
  const tokens: StoredGarminToken = { accessToken: access, accessTokenExpiresAt: fakeJwtExpiresAt(access)!, keyFingerprint: fp };

  it("is written atomically, readable by the owner only, and read back", () => {
    const dir = mkdtempSync(join(tmpdir(), "garmin-mcp-tokens-"));
    const file = join(dir, "sub", "tokens.json");
    const logs: string[] = [];
    fileTokenSink(file, (m) => logs.push(m), fp).save(tokens);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(tokens);
    expect(readTokenCache(file, fp)).toEqual(tokens);
    expect(readTokenCache(file)).toEqual(tokens);
    expect(logs).toEqual([]);
    // A cache written for another key is never offered to a session with this key.
    expect(readTokenCache(file, keyFingerprint(KEY2))).toBeUndefined();
    writeTokenCache(file, { accessToken: access, keyFingerprint: fp }, "Cachetester");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ accessToken: access, keyFingerprint: fp, displayName: "Cachetester" });
  });

  it("never writes through a file or a symlink someone else placed at the path", () => {
    const dir = mkdtempSync(join(tmpdir(), "garmin-mcp-tokens-"));
    const file = join(dir, "tokens.json");
    // A predictable final path: a world-readable file, then a symlink to a file of someone else.
    writeFileSync(file, "planted");
    chmodSync(file, 0o666);
    fileTokenSink(file, () => {}).save(tokens);
    expect(lstatSync(file).isFile()).toBe(true);
    expect(lstatSync(file).isSymbolicLink()).toBe(false);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).not.toBe("planted");

    const dir2 = mkdtempSync(join(tmpdir(), "garmin-mcp-tokens-"));
    const file2 = join(dir2, "tokens.json");
    const target = join(dir2, "someone-elses-file");
    writeFileSync(target, "precious");
    symlinkSync(target, file2);
    fileTokenSink(file2, () => {}).save(tokens);
    expect(lstatSync(file2).isSymbolicLink()).toBe(false);
    expect(statSync(file2).mode & 0o777).toBe(0o600);
    expect(readFileSync(target, "utf8")).toBe("precious");
    // No temporary file of ours is left behind.
    expect(readdirSync(dir2).sort()).toEqual(["someone-elses-file", "tokens.json"]);
  });

  it("ignores a cache of another key, and broken or missing files", () => {
    const dir = mkdtempSync(join(tmpdir(), "garmin-mcp-tokens-"));
    const file = join(dir, "tokens.json");
    writeTokenCache(file, tokens);
    expect(readTokenCache(file, keyFingerprint(KEY2))).toBeUndefined();
    writeFileSync(file, "not json");
    expect(readTokenCache(file)).toBeUndefined();
    writeFileSync(file, JSON.stringify({ accessToken: "t", keyFingerprint: "" }));
    expect(readTokenCache(file)).toBeUndefined();
    writeFileSync(file, JSON.stringify({ accessToken: "" }));
    expect(readTokenCache(file)).toBeUndefined();
    // An expiry without an access token is dropped; a bad expiry too.
    writeFileSync(file, JSON.stringify({ keyFingerprint: fp, accessTokenExpiresAt: 5, accessToken: "t" }));
    expect(readTokenCache(file)).toEqual({ accessToken: "t", keyFingerprint: fp, accessTokenExpiresAt: 5 });
    writeFileSync(file, JSON.stringify({ keyFingerprint: fp, accessTokenExpiresAt: "soon", accessToken: access }));
    expect(readTokenCache(file)).toEqual({ accessToken: access, keyFingerprint: fp });
    expect(readTokenCache(join(dir, "missing.json"))).toBeUndefined();
  });

  it("inspectTokenCache says why a cache cannot be used, and never shows a token or a key", () => {
    const dir = mkdtempSync(join(tmpdir(), "garmin-mcp-tokens-"));
    const file = join(dir, "tokens.json");
    expect(inspectTokenCache(file)).toEqual({ problem: "does not exist", missing: true });
    writeTokenCache(file, tokens);
    expect(inspectTokenCache(file)).toEqual({ token: tokens });
    writeFileSync(file, "[]");
    expect(inspectTokenCache(file)).toEqual({ problem: "is not a valid token cache (not JSON; it may be damaged)", missing: false });
    writeFileSync(file, JSON.stringify({ accessToken: access }));
    expect(inspectTokenCache(file)).toEqual({ problem: "holds no Garmin token", missing: false });
    expect(inspectTokenCache(dir)).toEqual({ problem: "cannot be read (EISDIR)", missing: false });
  });

  it("reads the file again on load(): a token exchanged by another process with the same key", () => {
    const dir = mkdtempSync(join(tmpdir(), "garmin-mcp-tokens-"));
    const file = join(dir, "tokens.json");
    const sink = fileTokenSink(file, () => {}, fp);
    expect(sink.load()).toBeUndefined();
    sink.save(tokens);
    expect(sink.load()).toEqual(tokens);
    const newer: StoredGarminToken = { accessToken: access + "x", accessTokenExpiresAt: (fakeJwtExpiresAt(access) ?? 0) + 1000, keyFingerprint: fp };
    writeTokenCache(file, newer);
    expect(sink.load()).toEqual(newer);
    // A token exchanged for another key is not offered to this session.
    writeTokenCache(file, { accessToken: "other", keyFingerprint: keyFingerprint(KEY2) });
    expect(sink.load()).toBeUndefined();
    writeFileSync(file, "not json");
    expect(sink.load()).toBeUndefined();
  });

  it("logs a failed write and an unusable saved key, without the token or the key", () => {
    const dir = mkdtempSync(join(tmpdir(), "garmin-mcp-tokens-"));
    const file = join(dir, "file", "tokens.json");
    writeFileSync(join(dir, "file"), "x");
    const logs: string[] = [];
    const sink = fileTokenSink(file, (m) => logs.push(m), fp);
    sink.save(tokens);
    sink.invalid("Garmin refused the key");
    expect(logs[0]).toBe(`Could not write the Garmin token cache ${file} (EEXIST).`);
    expect(logs.at(-1)).toBe(`The saved Garmin key no longer works (Garmin refused the key). Create a new personal API key on connect.garmin.com (settings, personal API token), then run garmin-mcp --login again (it replaces ${file}).`);
    expect(logs.join("\n")).not.toContain(tokens.accessToken);
    expect(logs.join("\n")).not.toContain(KEY);
  });
});

describe("command line", () => {
  const run = promisify(execFile);
  const cli = (args: string[], env: Record<string, string> = {}) =>
    run(process.execPath, ["--import", "tsx", "src/index.ts", ...args], { env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env } }).then(
      (r) => ({ code: 0, ...r }),
      (e: { code: number; stdout: string; stderr: string }) => ({ code: e.code, stdout: e.stdout, stderr: e.stderr }),
    );

  it("prints the help with the settings and the trademark notice", async () => {
    const { code, stdout } = await cli(["--help"]);
    expect(code).toBe(0);
    for (const word of [
      "GARMIN_PERSONAL_API_KEY",
      "GARMIN_PERSONAL_API_KEY_FILE",
      "GARMIN_TOKEN_CACHE",
      "GARMIN_UNITS",
      "GARMIN_READ_ONLY",
      "GARMIN_TIMEZONE",
      "GARMIN_CALLS_PER_MINUTE",
      "GARMIN_CALLS_PER_USER_PER_DAY",
      "GARMIN_CALLS_PER_USER_PER_WEEK",
      "GARMIN_API_URL",
      "~/.config/garmin-mcp/token.json",
      "--login",
      "--check",
      "--web",
      "--http",
      "MCP_HTTP_TOKEN",
      "connect.garmin.com",
    ]) {
      expect(stdout).toContain(word);
    }
    // No OAuth of the old model anywhere.
    expect(stdout).not.toContain("GARMIN_CLIENT_ID");
    expect(stdout).not.toContain("GARMIN_REFRESH_TOKEN");
    expect(stdout).not.toContain("GARMIN_REDIRECT_URI");
    expect(stdout).toContain("not made by, affiliated with, or endorsed by Garmin");
    expect(stdout).toContain("not medical advice");
    expect(stdout).not.toMatch(/padi/i);
    expect(stdout).not.toContain("\u2014");
  });

  it("explains configuration errors and unknown arguments", async () => {
    const bad = await cli(["--bogus"]);
    expect(bad.code).toBe(2);
    expect(bad.stderr).toMatch(/\[garmin-mcp\] Unknown argument: --bogus/);
    const both = await cli(["--login", "--check"]);
    expect(both.code).toBe(2);
    expect(both.stderr).toMatch(/--login cannot be combined with --check, --web, --http or --stdio/);
    // --web would start the web service and never exit: the other modes refuse it.
    for (const args of [["--web", "--check"], ["--check", "--web"], ["--web", "--http"], ["--web", "--stdio"]]) {
      const web = await cli(args);
      expect(web.code, args.join(" ")).toBe(2);
      expect(web.stderr).toMatch(/\[garmin-mcp\] --web cannot be combined with --check, --http or --stdio/);
    }
    const noKey = await cli(["--check"]);
    expect(noKey.code).toBe(1);
    expect(noKey.stderr).toMatch(/configuration error: GARMIN_PERSONAL_API_KEY is not set/);
    const noCache = await cli(["--login"], { GARMIN_PERSONAL_API_KEY: KEY });
    expect(noCache.code).toBe(1);
    expect(noCache.stderr).toMatch(/GARMIN_TOKEN_CACHE is not set/);
  });

  it("--check fails cleanly when Garmin cannot be reached, without printing the key", async () => {
    const { code, stdout, stderr } = await cli(["--check"], {
      GARMIN_PERSONAL_API_KEY: KEY,
      GARMIN_TIMEZONE: "Europe/Zurich",
      // A closed local port: nothing is ever sent to Garmin from a test.
      GARMIN_API_URL: "http://127.0.0.1:1",
    });
    expect(code).toBe(1);
    const result = JSON.parse(stdout);
    expect(result.account).toMatchObject({ connected: false, demo: false, read_only: true, time_zone: "Europe/Zurich", check: { ok: false } });
    expect(result.account.check.error).toMatch(/Could not reach Garmin to get a token/);
    expect(result.config).toMatchObject({ garmin_key: "set", custom_endpoints: ["GARMIN_API_URL"], time_zone: "Europe/Zurich" });
    expect(stdout).not.toContain(KEY);
    expect(stderr).not.toContain(KEY);
  });
});
