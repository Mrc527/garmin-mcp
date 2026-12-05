/**
 * End-to-end tests against the in-process mock of the Garmin Connect Personal API
 * (test/helpers/mock-garmin.ts). Nothing is ever sent to Garmin.
 *
 * - "built server": dist/index.js with --login, --check, over stdio and with --http, sharing one
 *   token cache file (GARMIN_TOKEN_CACHE), as a single user runs it;
 * - "in process": the real services and MCP server with a client over an in-memory transport, for
 *   the cases that need an invented answer from Garmin (call limits, an error that echoes a secret).
 *
 *   npm run build
 *   GARMIN_MCP_IT=1 npm run test:integration
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Stream } from "node:stream";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeDemoData, type DemoActivityData } from "../../src/demo/activity-data.js";
import { loadConfig } from "../../src/config.js";
import { keyFingerprint } from "../../src/garmin/token.js";
import { CallLimiter } from "../../src/garmin/limiter.js";
import { closeServices, createMcpServer, createServices, type Services } from "../../src/server.js";
import { addDays, formatInZone, todayInZone } from "../../src/util/dates.js";
import { connectClient } from "../helpers/mcp-client.js";
import { MOCK_DATA_DAYS, MOCK_KEY, MOCK_USERNAME, startMockGarmin, type MockGarmin } from "../helpers/mock-garmin.js";

const enabled = process.env.GARMIN_MCP_IT === "1";

const ZONE = "Europe/Zurich";
/** The token exchange (key to bearer token). */
const TOKEN_PATH = "/personalapitoken-service/personal-api/personal-api-key/token";
/** The activity search (the data call every list makes). */
const SEARCH_PATH = "/activitylist-service/activities/search/activities";

/** Every tool of the server (docs/DESIGN.md section 6). */
const ALL_TOOLS = [
  "garmin_account_info",
  "garmin_body_battery",
  "garmin_daily_activity",
  "garmin_export_workout_fit",
  "garmin_fitness_age",
  "garmin_get_workout",
  "garmin_heart_rate",
  "garmin_hrv",
  "garmin_list_workouts",
  "garmin_sleep",
  "garmin_stress",
  "garmin_weight",
  "garmin_workout_stats",
].sort();

let mock: MockGarmin;
/** The mock's clock (epoch ms): advancing it makes its tokens expire without waiting 24 h. */
const clock = { t: Date.now() };
/** The mock's clock when the demo data was generated (the data is deterministic per day). */
let mockStart = 0;
let dir = "";
let cache = "";
const opened: Services[] = [];

type Content = Array<{ type: string; text?: string; resource?: { uri: string; mimeType?: string; blob?: string } }>;

async function call<T = Record<string, unknown>>(client: Client, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const res = await client.callTool({ name, arguments: args });
  const content = res.content as Content;
  if (res.isError) throw new Error(`${name} failed: ${content.map((c) => c.text).join(" ")}`);
  return JSON.parse(content[0]!.text!) as T;
}

async function callError(client: Client, name: string, args: Record<string, unknown> = {}): Promise<string> {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as Content).map((c) => c.text).join(" ");
  expect(res.isError, `${name} should fail: ${text}`).toBe(true);
  return text;
}

/** The mock's activity-search answers. */
const searches = () => mock.requests.filter((r) => r.path === SEARCH_PATH).length;

/**
 * How many of the mock's activities started in the last `daysBack` days (both ends included),
 * counted like the mock and the service do: the activity's local date in the data's zone.
 * `nowMs` defaults to the mock's start (the demo data was generated with it; the mock's clock is
 * advanced later, but its data was not).
 */
function activitiesInDays(daysBack: number, nowMs = mockStart): number {
  const today = todayInZone(ZONE, new Date(nowMs));
  const data = makeDemoData(addDays(today, -(MOCK_DATA_DAYS - 1)), today, ZONE, nowMs);
  const from = addDays(today, -daysBack);
  return data.activities.filter((a: DemoActivityData) => {
    const local = a.wire.startTimeLocal ?? a.wire.startTimeGMT;
    if (!local) return false;
    const date = formatInZone(new Date(Date.parse(local)), ZONE).slice(0, 10);
    return date >= from && date <= today;
  }).length;
}

/** All the mock's activities (every day of data). */
function allActivities(nowMs = mockStart): number {
  const today = todayInZone(ZONE, new Date(nowMs));
  return makeDemoData(addDays(today, -(MOCK_DATA_DAYS - 1)), today, ZONE, nowMs).activities.length;
}

/** No secret and nothing shaped like a JWT (header.payload) in a text. */
function expectNoSecrets(text: string, label: string, extra: string[] = []): void {
  for (const secret of [MOCK_KEY, ...extra]) {
    expect(text.includes(secret), `${label} holds a secret starting ${secret.slice(0, 4)}...`).toBe(false);
  }
  expect(text, label).not.toMatch(/eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}/);
}

/**
 * The environment of the built server: the mock's host and the token cache. The tests send more
 * than Garmin's 10 calls a minute, so the call limiter is off.
 */
function cliEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...mock.env(),
    // The server's calendar clock is the mock's: "today" never moves, even across midnight.
    GARMIN_TEST_NOW: String(mockStart),
    GARMIN_TOKEN_CACHE: cache,
    GARMIN_TIMEZONE: ZONE,
    GARMIN_CALLS_PER_MINUTE: "0",
    PATH: process.env.PATH ?? "",
    ...extra,
  };
}

interface CacheFile {
  accessToken: string;
  accessTokenExpiresAt?: number;
  keyFingerprint: string;
  displayName?: string;
}

function readCache(): CacheFile {
  return JSON.parse(readFileSync(cache, "utf8")) as CacheFile;
}

/**
 * A fetch that answers the activity search with one fixed status, and lets every other request
 * (the token exchange, the profile) go to the real mock.
 */
function cannedSearch(status: number, body: string, headers: Record<string, string> = { "content-type": "application/json" }): typeof fetch {
  return ((input: Request | URL | string, init?: RequestInit) => {
    const u = String(input instanceof Request ? input.url : input);
    if (u.includes(SEARCH_PATH)) return new Response(body, { status, headers });
    return fetch(input as RequestInfo | URL, init ?? {});
  }) as typeof fetch;
}

/** Collects a child's output. */
function collect(stream: Stream | null | undefined): { text: () => string } {
  let out = "";
  stream?.on("data", (chunk: Buffer) => (out += chunk.toString()));
  return { text: () => out };
}

/** Run the built CLI to the end. */
function runCli(args: string[], env: Record<string, string>): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["dist/index.js", ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    const stdout = collect(child.stdout);
    const stderr = collect(child.stderr);
    child.on("exit", (code) => resolve({ code, stdout: stdout.text(), stderr: stderr.text() }));
  });
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as { port: number }).port;
      srv.close(() => resolve(port));
    });
  });
}

describe.skipIf(!enabled)("against a mock Garmin API", () => {
  beforeAll(async () => {
    mock = await startMockGarmin({ now: () => clock.t });
    mockStart = clock.t;
    dir = mkdtempSync(join(tmpdir(), "garmin-mcp-it-"));
    cache = join(dir, "tokens.json");
  });

  afterAll(async () => {
    await Promise.allSettled(opened.map((s) => closeServices(s)));
    await mock?.close();
  });

  describe("built server (dist/index.js)", () => {
    let stdio: Client | undefined;
    let stdioErr: { text: () => string } | undefined;
    let http: ChildProcess | undefined;

    afterAll(async () => {
      await stdio?.close();
      http?.kill();
    });

    it("refuses to serve without a personal key, and says where one comes from", async () => {
      const { code, stdout, stderr } = await runCli([], cliEnv());
      expect(code).toBe(1);
      expect(stdout).toBe("");
      expect(stderr).toContain("GARMIN_PERSONAL_API_KEY is not set");
      expect(stderr).toContain("connect.garmin.com");
      expectNoSecrets(stderr, "stderr");
    });

    it("--login exchanges the key, verifies the profile, and saves the token (mode 0600)", async () => {
      const exchanges = mock.tokenExchanges;
      const { code, stdout, stderr } = await runCli(["--login"], cliEnv({ GARMIN_PERSONAL_API_KEY: MOCK_KEY }));
      expect(code, stderr).toBe(0);
      expect(mock.tokenExchanges - exchanges).toBe(1);
      expect(stderr).toContain("Exchanging the personal API key for a token");
      expect(stderr).toContain(`Garmin is connected as ${MOCK_USERNAME}`);
      expect(stderr).toContain(`The token is saved in ${cache}; use the same GARMIN_TOKEN_CACHE`);
      const saved = readCache();
      expect(saved.keyFingerprint).toBe(keyFingerprint(MOCK_KEY));
      expect(saved.displayName).toBe(MOCK_USERNAME);
      expect(saved.accessTokenExpiresAt).toBeGreaterThan(mockStart);
      expect(statSync(cache).mode & 0o777).toBe(0o600);
      expectNoSecrets(stdout + stderr, "--login output", [saved.accessToken]);
    });

    it("--check uses the token cache, counts the activities and prints no secret", async () => {
      const exchanges = mock.tokenExchanges;
      const { code, stdout, stderr } = await runCli(["--check"], cliEnv({ GARMIN_PERSONAL_API_KEY: MOCK_KEY }));
      expect(code, stderr).toBe(0);
      const out = JSON.parse(stdout) as { config: Record<string, unknown>; account: Record<string, unknown> };
      expect(out.config).toMatchObject({ garmin_key: "set", token_cache: cache, units: "metric", read_only: false, time_zone: ZONE });
      expect(out.config.custom_endpoints).toEqual(["GARMIN_API_URL"]);
      expect(out.account).toMatchObject({
        display_name: MOCK_USERNAME,
        connected: true,
        demo: false,
        units: "metric",
        read_only: true, // the Personal API is read-only
        time_zone: ZONE,
        today: todayInZone(ZONE, new Date(mockStart)),
        check: { ok: true, workouts_last_30_days: activitiesInDays(29) },
      });
      // The cached token is still valid: no exchange.
      expect(mock.tokenExchanges).toBe(exchanges);
      expect(stderr).toContain("Using a custom Garmin host");
      expectNoSecrets(stdout + stderr, "--check output", [MOCK_KEY, readCache().accessToken]);
    });

    it("serves every tool and both prompts over stdio", async () => {
      const transport = new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], env: cliEnv({ GARMIN_PERSONAL_API_KEY: MOCK_KEY }), stderr: "pipe" });
      stdioErr = collect(transport.stderr);
      const client = new Client({ name: "it-stdio", version: "1.0.0" });
      await client.connect(transport);
      stdio = client;
      const today = todayInZone(ZONE, new Date(mockStart));
      const requestsBefore = mock.requests.length;

      expect(client.getServerVersion()).toMatchObject({ name: "garmin-mcp", title: "MCP for Garmin (activities, sleep, daily tracking)" });
      expect(client.getInstructions()).toContain(`user's time zone, ${ZONE}`);
      expect(client.getInstructions()).toContain("read-only");

      const tools = (await client.listTools()).tools;
      expect(tools.map((t) => t.name).sort()).toEqual(ALL_TOOLS);
      for (const tool of tools) {
        // The Personal API is read-only: every tool is one.
        expect(tool.annotations, tool.name).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true });
      }
      const prompts = (await client.listPrompts()).prompts;
      expect(prompts.map((p) => p.name).sort()).toEqual(["sleep_and_recovery", "training_review"]);
      expect(prompts.find((p) => p.name === "training_review")!.arguments?.map((a) => a.name)).toEqual(["period"]);
      expect(prompts.find((p) => p.name === "sleep_and_recovery")!.arguments?.map((a) => a.name)).toEqual(["days"]);
      const review = await client.getPrompt({ name: "training_review", arguments: { period: "last week" } });
      expect(JSON.stringify(review.messages)).toContain("garmin_workout_stats");
      const recovery = await client.getPrompt({ name: "sleep_and_recovery", arguments: { days: "3" } });
      expect(JSON.stringify(recovery.messages)).toContain("the last 3 days");

      // Read tools, each once.
      const info = await call(client, "garmin_account_info", { check: true });
      expect(info).toMatchObject({ display_name: MOCK_USERNAME, connected: true, demo: false, read_only: true, units: "metric", time_zone: ZONE, today, check: { ok: true } });
      expect(Date.parse(String(info.token_expires_at))).toBeGreaterThan(mockStart);

      const list = await call<{ from: string; to: string; count: number; activities: Array<{ activity_id: number; sport: string; start: string }>; units: { distance: string } }>(client, "garmin_list_workouts", {
        from: addDays(today, -6),
        to: today,
        limit: 100,
      });
      expect(list.from).toBe(addDays(today, -6));
      expect(list.to).toBe(today);
      expect(list.count).toBe(activitiesInDays(6));
      for (const a of list.activities) expect(a.activity_id).toBeGreaterThan(0);
      expect(list.units.distance).toBe("km");
      const first = list.activities[0]!;

      const workout = await call<{ activity_id: number; sport: string; start: string; duration_s: number; avg_hr?: number }>(client, "garmin_get_workout", { activity_id: first.activity_id });
      expect(workout.activity_id).toBe(first.activity_id);
      expect(workout.sport).toBe(first.sport);
      expect(workout.start).toBe(first.start);
      expect(workout.duration_s).toBeGreaterThan(0);
      expect(workout.avg_hr).toBeGreaterThan(0);

      const stats = await call<{ count: number; groups: Array<{ key: string; count: number }> }>(client, "garmin_workout_stats", { group_by: "sport" });
      expect(stats.count).toBe(allActivities());
      expect(stats.groups.reduce((n, g) => n + g.count, 0)).toBe(allActivities());

      const fit = await client.callTool({ name: "garmin_export_workout_fit", arguments: { activity_id: first.activity_id } });
      expect(fit.isError).toBeFalsy();
      const parts = fit.content as Content;
      const file = Buffer.from(parts[1]!.resource!.blob!, "base64");
      expect(parts[1]!.resource).toMatchObject({ uri: `garmin://activities/${first.activity_id}.zip`, mimeType: "application/zip" });
      // A ZIP, as the Personal API serves it (not a bare FIT).
      expect(file.subarray(0, 2).toString("ascii")).toBe("PK");
      expect(JSON.parse(parts[0]!.text!)).toMatchObject({ activity_id: first.activity_id, bytes: file.length });

      const daily = await call<{ days: Array<{ date: string }>; totals: { steps: number } }>(client, "garmin_daily_activity", { from: addDays(today, -6), to: today });
      expect(daily.days.map((d) => d.date)).toEqual(Array.from({ length: 7 }, (_, i) => addDays(today, i - 6)));
      expect(daily.totals.steps).toBeGreaterThan(0);

      const heart = await call<{ count: number }>(client, "garmin_heart_rate", { from: addDays(today, -6), to: today });
      expect(heart.count).toBeGreaterThan(0);

      const sleep = await call<{ count: number; sleeps: Array<{ date: string; is_nap: boolean }> }>(client, "garmin_sleep", { from: addDays(today, -6), to: today });
      expect(sleep.count).toBe(sleep.sleeps.length);
      expect(sleep.sleeps.filter((s) => !s.is_nap).length).toBeGreaterThanOrEqual(4);
      for (const s of sleep.sleeps) expect(s.date >= addDays(today, -6) && s.date <= today, s.date).toBe(true);

      const stress = await call<{ count: number }>(client, "garmin_stress", { from: addDays(today, -6), to: today });
      expect(stress.count).toBeGreaterThan(0);

      const battery = await call<{ count: number }>(client, "garmin_body_battery", { from: addDays(today, -6), to: today });
      expect(battery.count).toBeGreaterThan(0);

      const hrv = await call<{ count: number }>(client, "garmin_hrv", { from: addDays(today, -6), to: today });
      expect(hrv.count).toBeGreaterThan(0);

      const weight = await call<{ count: number }>(client, "garmin_weight", { from: addDays(today, -6), to: today });
      expect(weight.count).toBeGreaterThan(0);

      const age = await call<{ fitness_age: { date: string; chronological_age: number | null; fitness_age?: number | null } }>(client, "garmin_fitness_age", { date: today });
      // The demo's row is its last day with data: today or the day before.
      expect(age.fitness_age.date >= addDays(today, -1) && age.fitness_age.date <= today, age.fitness_age.date).toBe(true);
      expect(age.fitness_age.chronological_age).toBeGreaterThan(10);
      expect(age.fitness_age.fitness_age ?? 0).toBeGreaterThan(10);
      expect(age.fitness_age.fitness_age ?? 0).toBeLessThan((age.fitness_age.chronological_age ?? 0) + 20);

      // Every data request carried a bearer token; the exchange carried the key.
      const sent = mock.requests.slice(requestsBefore);
      for (const r of sent) {
        if (r.path === TOKEN_PATH) expect(r.authorization).toMatch(/^ApiKey /);
        else expect(r.authorization).toMatch(/^Bearer /);
      }
      expect(stdioErr!.text()).toContain("ready (stdio)");
      expectNoSecrets(stdioErr!.text(), "stdio stderr", [MOCK_KEY, readCache().accessToken]);
    });

    it("refuses an unknown activity id and wrong arguments before anything is sent", async () => {
      const client = stdio!;
      // An activity id Garmin does not know: a clear "not found".
      expect(await callError(client, "garmin_get_workout", { activity_id: 999_999_999 })).toBe("Garmin has no activity with the id 999999999 for this account.");
      const before = mock.requests.length;
      expect(await callError(client, "garmin_list_workouts", { limit: 101 })).toMatch(/limit/);
      expect(await callError(client, "garmin_list_workouts", { occurrence: 1 })).toMatch(/occurrence|unrecognized/i);
      expect(mock.requests.length).toBe(before);
    });

    it("re-exchanges an expired token and saves the new token to the cache", async () => {
      const client = stdio!;
      const today = todayInZone(ZONE, new Date(mockStart));
      const before = readCache();
      const exchanges = mock.tokenExchanges;
      // Garmin ended the token early: the next request gets a 401 and the server re-exchanges.
      clock.t += 25 * 3_600_000;
      const page = await call<{ count: number }>(client, "garmin_list_workouts", { limit: 2, from: addDays(today, -12), to: today });
      expect(page.count).toBe(2);
      expect(mock.tokenExchanges - exchanges).toBe(1);
      const after = readCache();
      // A new token for the same key (the cache is written for the key's fingerprint).
      expect(after.accessToken).not.toBe(before.accessToken);
      expect(after.keyFingerprint).toBe(keyFingerprint(MOCK_KEY));
      expect(after.accessTokenExpiresAt).toBeGreaterThan(clock.t);
      expect(statSync(cache).mode & 0o777).toBe(0o600);
      // The next call uses the new token: no second exchange.
      await call(client, "garmin_list_workouts", { limit: 1 });
      expect(mock.tokenExchanges - exchanges).toBe(1);
      // Nothing the server logged holds a secret.
      expectNoSecrets(stdioErr!.text(), "stdio stderr", [MOCK_KEY, before.accessToken, after.accessToken]);
    });

    it("serves the tools over HTTP with a bearer token", async () => {
      const port = await freePort();
      const token = "it-http-token-0123456789abcdef";
      http = spawn(process.execPath, ["dist/index.js", "--http", "--port", String(port)], {
        env: cliEnv({ GARMIN_PERSONAL_API_KEY: MOCK_KEY, MCP_HTTP_TOKEN: token }),
        stdio: ["ignore", "ignore", "pipe"],
      });
      const stderr = collect(http.stderr);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`the HTTP server did not start: ${stderr.text()}`)), 20_000);
        http!.stderr!.on("data", () => {
          if (stderr.text().includes("listening")) {
            clearTimeout(timer);
            resolve();
          }
        });
        http!.on("exit", (code) => reject(new Error(`the HTTP server exited with ${code}: ${stderr.text()}`)));
      });
      const url = `http://127.0.0.1:${port}/mcp`;
      const anonymous = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
      expect(anonymous.status).toBe(401);

      const client = new Client({ name: "it-http", version: "1.0.0" });
      await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
      expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(ALL_TOOLS);
      expect(await call(client, "garmin_account_info")).toMatchObject({ display_name: MOCK_USERNAME, connected: true });
      const list = await call<{ count: number; activities: Array<{ activity_id: number }> }>(client, "garmin_list_workouts", { limit: 2, from: addDays(todayInZone(ZONE, new Date(mockStart)), -7), to: todayInZone(ZONE, new Date(mockStart)) });
      expect(list.count).toBe(2);
      expect(list.activities[0]!.activity_id).toBeGreaterThan(0);
      const sleep = await call<{ count: number }>(client, "garmin_sleep", { from: addDays(todayInZone(ZONE, new Date(mockStart)), -3), to: todayInZone(ZONE, new Date(mockStart)) });
      expect(sleep.count).toBeGreaterThan(0);
      await client.close();
      expectNoSecrets(stderr.text(), "HTTP stderr", [token, readCache().accessToken]);
    });
  });

  describe("in process", () => {
    /** A client of the real MCP server (in process), against the given mock. */
    async function inProcess(m: MockGarmin, logs: string[] = [], opts: { fetch?: typeof fetch } = {}): Promise<{ client: Client; services: Services }> {
      const config = loadConfig({ ...m.env(), GARMIN_TEST_NOW: String(mockStart), GARMIN_PERSONAL_API_KEY: MOCK_KEY, GARMIN_TIMEZONE: ZONE, GARMIN_CALLS_PER_MINUTE: "0" });
      // A limiter of its own: a block in one client's minute leaves the other clients alone.
      const services = createServices(config, { log: (line) => void logs.push(line), limiter: new CallLimiter({ perMinute: 0 }), ...(opts.fetch ? { fetch: opts.fetch } : {}) });
      opened.push(services);
      const server = createMcpServer(config, services, (line) => void logs.push(line));
      return { client: await connectClient(server, "it"), services };
    }

    /** A window of its own, so the response cache cannot serve it from an earlier call. The
     *  date is the server's frozen one (GARMIN_TEST_NOW = mockStart), not the real clock. */
    let daysBack = 0;
    const uncached = () => {
      const today = todayInZone(ZONE, new Date(mockStart));
      return { from: addDays(today, -(++daysBack + 30)), to: today };
    };

    it("serves a repeated read from memory, and reports a call limit answer once, blocking the rest", async () => {
      const logs: string[] = [];
      const { client } = await inProcess(mock, logs);
      await call(client, "garmin_account_info");
      const lists = searches();
      const first = await call<{ from: string; to: string }>(client, "garmin_list_workouts", { limit: 4, ...uncached() });
      // The same range no one else read: served from memory, not from the mock. The first call
      // sent the page and one more-request probe; the repeat sends nothing.
      expect(await call(client, "garmin_list_workouts", { limit: 4, from: first.from, to: first.to })).toEqual(first);
      expect(searches() - lists).toBe(2);
      const second = searches();
      expect(await call(client, "garmin_list_workouts", { limit: 4, from: first.from, to: first.to })).toEqual(first);
      expect(searches()).toBe(second);

      // The minute limit: 429 with a Retry-After longer than this server waits.
      const limited = await inProcess(mock, logs, {
        fetch: cannedSearch(429, JSON.stringify({ statusCode: 429, message: "Rate limit is exceeded." }), { "content-type": "application/json", "retry-after": "60" }),
      });
      await call(limited.client, "garmin_account_info"); // the exchange
      const exchanges = mock.tokenExchanges;
      const text1 = await callError(limited.client, "garmin_list_workouts", { limit: 5, ...uncached() });
      expect(text1).toContain("Garmin's rate limit for this key is reached (HTTP 429). Try again in 60 seconds.");
      // Until the wait is over, nothing is sent: the limiter says when to try again.
      const sent = searches();
      const text2 = await callError(limited.client, "garmin_list_workouts", { limit: 5, ...uncached() });
      expect(text2).toMatch(/^Garmin's call limit for this service is reached\. Try again in (59|60) seconds\.$/);
      expect(searches()).toBe(sent);
      // A call limit is never a sign-in problem: no exchange for a refused data call.
      expect(mock.tokenExchanges).toBe(exchanges);

      // The weekly quota: 403 with Azure's quota text, answered by a fresh client of its own.
      const quota = await inProcess(mock, logs, {
        fetch: cannedSearch(403, JSON.stringify({ statusCode: 403, message: "Out of call volume quota. Quota will be replenished in 2.03:04:05." }), {
          "content-type": "application/json",
          "retry-after": new Date(Date.now() + 2 * 86_400_000).toUTCString(),
        }),
      });
      await call(quota.client, "garmin_account_info"); // the exchange
      const quotaExchanges = mock.tokenExchanges;
      expect(await callError(quota.client, "garmin_list_workouts", { limit: 5, ...uncached() })).toMatch(/Garmin's rate limit for this key is reached \(HTTP 403\)\. Try again in 2 days\./);
      expect(mock.tokenExchanges).toBe(quotaExchanges);

      // The shared mock is fine: a client without the scripted answers gets its data.
      const ok = await inProcess(mock, logs);
      expect((await call<{ count: number }>(ok.client, "garmin_list_workouts", { limit: 6, ...uncached() })).count).toBe(6);
      expectNoSecrets(logs.join("\n"), "in-process log", [MOCK_KEY]);
    });

    it("tells the user to create a new key when Garmin refuses the key, and cools down before trying again", async () => {
      // A mock of its own: refusing every key here leaves the other tests alone.
      const clock2 = { t: Date.now() };
      const other = await startMockGarmin({ now: () => clock2.t });
      const logs: string[] = [];
      try {
        const { client, services } = await inProcess(other, logs);
        expect(await call(client, "garmin_account_info")).toMatchObject({ display_name: MOCK_USERNAME, connected: true });
        const exchanges = other.tokenExchanges;
        // The token expires, and Garmin no longer accepts the key at all.
        clock2.t += 25 * 3_600_000;
        other.denyKey = true;
        const text = await callError(client, "garmin_list_workouts", { limit: 2, from: addDays(todayInZone(ZONE, new Date(clock2.t)), -5), to: todayInZone(ZONE, new Date(clock2.t)) });
        expect(text).toContain("Your Garmin key is no longer valid.");
        expect(text).toContain("Create a new personal API key on connect.garmin.com");
        expect(text).toContain("set GARMIN_PERSONAL_API_KEY"); // there is no token cache to re-login
        expect(other.tokenExchanges).toBe(exchanges); // the refused exchange was sent, nothing succeeded
        // During the cool-down, calls fail at once without asking Garmin again.
        expect(await callError(client, "garmin_daily_activity", { from: addDays(todayInZone(ZONE, new Date(clock2.t)), -1), to: todayInZone(ZONE, new Date(clock2.t)) })).toContain("Your Garmin key is no longer valid.");
        expect(other.tokenExchanges).toBe(exchanges);
        // check=true still answers: not connected, and why.
        const info = await call<{ connected: boolean; check: { ok: boolean; error: string } }>(client, "garmin_account_info", { check: true });
        expect(info).toMatchObject({ connected: false, check: { ok: false } });
        expect(info.check.error).toContain("no longer valid");
        // The sink logged the problem; it holds no secret.
        const all = logs.join("\n");
        expect(all).toContain("no longer works");
        expectNoSecrets(all, "in-process log", [MOCK_KEY, ...services.tokenManager!.secrets()]);
      } finally {
        await other.close();
      }
    });

    it("never shows a token or key that Garmin echoes in an error", async () => {
      const logs: string[] = [];
      // A scripted 400 that repeats both secrets in its body, as a gateway error would.
      let secrets = [MOCK_KEY, "no-token-yet"];
      const echo = ((input: Request | URL | string, init?: RequestInit) => {
        const u = String(input instanceof Request ? input.url : input);
        if (u.includes(SEARCH_PATH)) {
          return new Response(JSON.stringify({ message: `Rejected Bearer ${secrets[1]} with key ${secrets[0]}` }), { status: 400, headers: { "content-type": "application/json" } });
        }
        return fetch(input as RequestInfo | URL, init ?? {});
      }) as typeof fetch;
      const { client, services } = await inProcess(mock, logs, { fetch: echo });
      await call(client, "garmin_account_info"); // the exchange: the manager now holds the token
      secrets = services.tokenManager!.secrets(); // [the key, the current token]
      expect(secrets).toHaveLength(2);
      const text = await callError(client, "garmin_list_workouts", { limit: 3, ...uncached() });
      expect(text).toContain("Garmin says the request is not valid");
      expect(text).toContain("Rejected Bearer *** with key ***");
      expectNoSecrets(text, "the tool error", secrets);
      expectNoSecrets(logs.join("\n"), "in-process log", secrets);
    });
  });
});
