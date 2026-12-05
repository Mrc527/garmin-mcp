/**
 * Review fixes of the web service:
 * - one token manager and one response cache per user and connection, kept when the services
 *   are rebuilt, one exchange shared across a rebuild, a newer stored token taken over without
 *   exchanging again, kept 35 idle minutes;
 * - a shutdown waits for running tool calls, so a token exchange they started is still saved;
 * - the Garmin call limits (per minute for the server, per user per day) and the admin page;
 * - the connect-time test request: one request, no retry, one re-exchange on a refused token,
 *   nothing after the cutoff, and a rate limit reported as one;
 * - the Host header check, client text in the log, the time zone choice, and
 *   what the AI app of a user without Garmin is told about time zone and units.
 *
 * Garmin is the in-process mock: nothing is ever sent to Garmin. Invented data only.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ListActivitiesQuery } from "../../src/activity/types.js";
import { endpointsFromEnv } from "../../src/garmin/endpoints.js";
import { CallLimiter } from "../../src/garmin/limiter.js";
import { GarminTokenManager, keyFingerprint, type StoredGarminToken } from "../../src/garmin/token.js";
import { buildSetupConfig, POOL_IDLE_MS, ServicePool } from "../../src/web/accounts.js";
import { plainText } from "../../src/web/oauth.js";
import { testConnection } from "../../src/web/routes-account.js";
import { createWebApp, isPublicHost, type WebApp, type WebOptions } from "../../src/web/server.js";
import { DEFAULT_SETTINGS } from "../../src/web/store.js";
import { fakeJwt, fakeJwtExpiresAt, MOCK_KEY, startMockGarmin, type MockGarmin } from "../helpers/mock-garmin.js";
import { Browser, connectMcp, connectGarmin, setBase, TestOAuthClient } from "../helpers/web-client.js";

const PASSWORD = "correct horse battery";
const DAY = 86_400_000;
const NO_LIMITS = { perMinute: 0, perUserPerDay: 0 };
const TOKEN_PATH = "/personalapitoken-service/personal-api/personal-api-key/token";
const ACTIVITY_SEARCH = "/activitylist-service/activities/search/activities";

let mock: MockGarmin;

/** The mock's clock (epoch ms): advancing it makes its tokens expire without waiting 24 h. */
const clock = { t: Date.now() };

/** While set, every token exchange sent to Garmin waits until it is released. */
interface ExchangeGate {
  onHeld(): void;
  wait: Promise<void>;
  release(): void;
}
let gate: ExchangeGate | undefined;

const garminFetch: typeof fetch = async (input, init) => {
  const u = String(input instanceof Request ? input.url : input);
  const g = gate;
  if (g && init?.method === "POST" && u.endsWith(TOKEN_PATH)) {
    gate = undefined;
    g.onHeld();
    await g.wait;
  }
  return fetch(input, init);
};

/** Hold the next token exchange: `held` resolves when it is waiting, `release` lets it go. */
function armGate(): { held: Promise<void>; release: () => void } {
  let resolveHeld!: () => void;
  let resolveWait!: () => void;
  const held = new Promise<void>((r) => (resolveHeld = r));
  const g: ExchangeGate = {
    onHeld: () => resolveHeld(),
    wait: new Promise<void>((r) => (resolveWait = r)),
    release: () => resolveWait(),
  };
  gate = g;
  return { held, release: () => void g.release() };
}

interface Running {
  web: WebApp;
  server: Server;
  base: string;
  logs: string[];
  stop(): Promise<void>;
}

/** A web service on a free port, with the mock's host. */
async function startWeb(extra: Partial<WebOptions> = {}): Promise<Running> {
  const server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const logs: string[] = [];
  const web = await createWebApp({
    publicUrl: new URL(base),
    host: "127.0.0.1",
    port: 0,
    dataDir: ":memory:",
    operator: mock.env(),
    garminFetch,
    callLimits: NO_LIMITS,
    log: (m) => void logs.push(m),
    ...extra,
  });
  server.on("request", web.app);
  let stopped = false;
  return {
    web,
    server,
    base,
    logs,
    async stop() {
      if (stopped) return;
      stopped = true;
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      await web.close();
    },
  };
}

/** How many activity-search requests the mock answered (the data calls). */
const dataCalls = () => mock.requests.filter((r) => r.path === ACTIVITY_SEARCH).length;

/**
 * A 7-day activity window no earlier call used (the pool caches answers for 30 minutes).
 * Fixed to the real time, not the mock's clock (which the tests advance by days: a window in
 * the moving frame could land on dates an earlier call already cached).
 */
let daysBack = 0;
function fresh(): ListActivitiesQuery {
  daysBack += 2;
  const from = new Date(Date.now() - (daysBack + 6) * DAY).toISOString().slice(0, 10);
  const to = new Date(Date.now() - daysBack * DAY).toISOString().slice(0, 10);
  return { start: 0, limit: 1, startDate: from, endDate: to };
}

/** The arguments of garmin_list_workouts for a day no earlier call used. */
let dayBack = 0;
const freshDay = (limit = 1) => {
  const day = new Date(Date.now() - (++dayBack + 1) * DAY).toISOString().slice(0, 10);
  return { from: day, to: day, limit };
};

/** A fresh bearer token the mock issued, as the store keeps it. */
function freshStoredToken(): StoredGarminToken {
  const accessToken = fakeJwt();
  return { accessToken, accessTokenExpiresAt: fakeJwtExpiresAt(accessToken)!, keyFingerprint: keyFingerprint(MOCK_KEY) };
}

/** A token manager for the connect-time tests: a stored token, so it starts without an exchange. */
function mgr(opts: { fetch?: typeof fetch } = {}) {
  return new GarminTokenManager({
    apiKey: MOCK_KEY,
    endpoints: endpointsFromEnv(mock.env()),
    storedToken: freshStoredToken(),
    backoffMs: 0,
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
  });
}

type ToolResult = { isError?: boolean; content: Array<{ type: string; text?: string }> };
const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as ToolResult;
const text = (res: ToolResult) => res.content.map((c) => c.text ?? "").join("\n");

/** GET with a chosen Host header (fetch always sends the address it connects to). */
function getWithHost(url: string, host: string, method = "GET", extra: Record<string, string> = {}): Promise<{ status: number; body: string; cookies: string[] }> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method, headers: { host, accept: "text/html", ...extra } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body, cookies: ([] as string[]).concat(res.headers["set-cookie"] ?? []) }));
    });
    req.on("error", reject);
    req.end();
  });
}

beforeAll(async () => {
  mock = await startMockGarmin({ now: () => clock.t });
});

afterAll(async () => {
  gate = undefined;
  await mock.close();
});

describe("the Host header", () => {
  it("names this server: PUBLIC_URL's host, and on a loopback PUBLIC_URL every loopback name", () => {
    const pub = new URL("https://garmin.example.com/");
    expect(isPublicHost("garmin.example.com", pub)).toBe(true);
    expect(isPublicHost("GARMIN.example.com:443", pub)).toBe(true);
    expect(isPublicHost("garmin.example.com.", pub)).toBe(true);
    for (const bad of [undefined, "", "attacker.example", "garmin.example.com.attacker.example", "garmin.example.com@attacker.example", "garmin.example.com/x", "127.0.0.1", "localhost"]) {
      expect(isPublicHost(bad, pub), String(bad)).toBe(false);
    }
    const local = new URL("http://127.0.0.1:3000/");
    for (const ok of ["127.0.0.1:3000", "localhost:3000", "[::1]:3000", "127.0.0.1"]) expect(isPublicHost(ok, local), ok).toBe(true);
    expect(isPublicHost("attacker.example:3000", local)).toBe(false);
  });

  it("refuses requests for another host name, so a web page cannot create the first account through DNS rebinding", async () => {
    const run = await startWeb({ publicUrl: new URL("https://garmin.example.com") });
    try {
      const url = (path: string) => `${run.base}${path}`;
      const foreign = await getWithHost(url("/signup"), "attacker.example");
      expect(foreign.status).toBe(421);
      expect(foreign.cookies).toEqual([]);
      expect(foreign.body).not.toContain("_csrf");
      expect((await getWithHost(url("/signup"), "attacker.example", "POST")).status).toBe(421);
      expect(run.web.ctx.store.countUsers()).toBe(0);
      // The public host works; the health check is asked by address.
      expect((await getWithHost(url("/signup"), "garmin.example.com")).status).toBe(200);
      expect((await getWithHost(url("/healthz"), new URL(run.base).host)).status).toBe(200);
      expect((await getWithHost(url("/mcp"), "attacker.example", "POST")).status).toBe(421);
    } finally {
      await run.stop();
    }
  });

  it("with a trusted proxy, keeps the 421 for a forged X-Forwarded-Host, so a web page cannot rebind through it", async () => {
    const run = await startWeb({ publicUrl: new URL("https://garmin.example.com"), trustProxy: "1" });
    try {
      const url = (path: string) => `${run.base}${path}`;
      // A rebound page sends its own host; the attacker adds a trusted header naming this server.
      const foreign = await getWithHost(url("/signup"), "attacker.example", "GET", { "x-forwarded-host": "garmin.example.com" });
      expect(foreign.status).toBe(421);
      // Even a loopback Host (a proxy that rewrites it) cannot borrow a trusted name from
      // X-Forwarded-Host: the 421 is decided on the Host header only.
      expect((await getWithHost(url("/signup"), new URL(run.base).host, "GET", { "x-forwarded-host": "garmin.example.com" })).status).toBe(421);
      expect(run.web.ctx.store.countUsers()).toBe(0);
    } finally {
      await run.stop();
    }
  });
});

describe("client text in the log", () => {
  let run: Running;
  beforeAll(async () => {
    run = await startWeb();
  });
  afterAll(async () => {
    await run.stop();
  });

  it("is one line without control characters, and e-mail addresses are masked", async () => {
    const forged = 'x"\n[garmin-mcp] Created the administrator account from ADMIN_EMAIL alex@example.com\r\u2028done\u200b';
    const res = await fetch(`${run.base}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: forged, client_uri: "https://app.example.com/\nx", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"] }),
    });
    expect(res.status).toBe(201);
    const { client_id } = (await res.json()) as { client_id: string };
    const stored = run.web.ctx.store.getClient(client_id)!.client;
    expect(stored.client_name).not.toMatch(/[\r\n\u2028\u200b]/);
    expect(stored.client_uri).not.toMatch(/[\r\n]/);
    const line = run.logs.find((l) => l.startsWith("Registered OAuth client"))!;
    expect(line).toBeTruthy();
    expect(line).not.toMatch(/[\r\n\u2028]/);
    expect(run.logs.join("\n")).not.toContain("alex@example.com");
    expect(run.logs.some((l) => l.startsWith("[garmin-mcp]"))).toBe(false);
  });

  it("plainText() turns control and format characters into spaces", () => {
    expect(plainText("a\nb\r\nc\td\u2028e\u2029f\u200bg\u0000h")).toBe("a b c d e f g h");
    expect(plainText("  Claude  ")).toBe("Claude");
  });
});

describe("one token manager and one cache per connection", () => {
  let run: Running;
  const athlete = new Browser();
  let userId = "";
  const user = () => run.web.ctx.store.getUser(userId)!;
  const pool = () => run.web.ctx.pool;
  const store = () => run.web.ctx.store;

  beforeAll(async () => {
    run = await startWeb();
    setBase(run.base);
    expect((await athlete.signup("athlete@example.com", PASSWORD)).status).toBe(303);
    userId = store().getUserByEmail("athlete@example.com")!.id;
    expect((await connectGarmin(athlete)).res.headers.get("location")).toBe("/account?m=connected");
  });
  afterAll(async () => {
    await run.stop();
  });

  it("keeps the token manager and the cache when the user's settings change", async () => {
    setBase(run.base);
    const first = pool().get(user())!;
    const q = fresh();
    const calls = dataCalls();
    await first.services.backend!.listActivities(q);
    expect(dataCalls() - calls).toBe(1);
    // Units and read-only change: new services, the same token manager and cache.
    const { csrf } = await athlete.page("/account");
    expect((await athlete.post("/account/garmin/settings", { _csrf: csrf, units: "imperial", readOnly: "on", timeZone: "" })).headers.get("location")).toBe("/account?m=saved");
    const second = pool().get(user())!;
    expect(second.config.units).toBe("imperial");
    expect(second.config.readOnly).toBe(true);
    expect(second.services.activity).not.toBe(first.services.activity);
    expect(second.services.backend).toBe(first.services.backend);
    expect(second.services.tokenManager).toBe(first.services.tokenManager);
    await second.services.backend!.listActivities(q);
    expect(dataCalls() - calls).toBe(1);
    // A server setting that does not change services rebuilds nothing; one that does keeps the cache.
    const settings = store().getSettings();
    store().saveSettings({ ...settings, sessionTtlDays: settings.sessionTtlDays + 1, registration: "open" });
    expect(pool().get(user())).toBe(second);
    store().saveSettings({ ...store().getSettings(), defaultTimeZone: "Europe/Zurich" });
    const third = pool().get(user())!;
    expect(third).not.toBe(second);
    expect(third.services.backend).toBe(first.services.backend);
    await third.services.backend!.listActivities(q);
    expect(dataCalls() - calls).toBe(1);
  });

  it("shares one token exchange when the services are rebuilt while it runs", async () => {
    setBase(run.base);
    const before = pool().get(user())!;
    const oldToken = store().getGarminSettings(userId)!.accessToken!;
    // The mock no longer accepts the stored token (it has a 24 h life).
    clock.t += 25 * 3_600_000;
    const exchanges = mock.tokenExchanges;
    const hold = armGate();
    const one = before.services.backend!.listActivities(fresh());
    await hold.held;
    // The user saves the settings while the exchange runs: the next call uses the rebuilt services.
    const { csrf } = await athlete.page("/account");
    await athlete.post("/account/garmin/settings", { _csrf: csrf, units: "metric", timeZone: "" });
    const after = pool().get(user())!;
    expect(after.services.activity).not.toBe(before.services.activity);
    // The rebuild of the same connection keeps its token manager: one exchange for both calls.
    expect(after.services.tokenManager).toBe(before.services.tokenManager);
    const two = after.services.backend!.listActivities(fresh());
    hold.release();
    await expect(one).resolves.toBeTruthy();
    await expect(two).resolves.toBeTruthy();
    expect(mock.tokenExchanges - exchanges).toBe(1);
    expect(user().garminNeedsReconnect).toBe(false);
    // The exchange was saved: a new token, the connection is fine.
    expect(store().getGarminSettings(userId)!.accessToken).not.toBe(oldToken);
  });

  it("takes over a newer stored token instead of exchanging again", async () => {
    setBase(run.base);
    const mine = pool().get(user())!;
    // Another pool (as in another process) exchanges the same connection and stores a new token.
    const other = new ServicePool(run.web.ctx.store, { operator: run.web.ctx.operator, fetch: garminFetch });
    try {
      clock.t += 25 * 3_600_000;
      const exchanges = mock.tokenExchanges;
      await other.get(user())!.services.backend!.listActivities(fresh());
      expect(mock.tokenExchanges - exchanges).toBe(1);
      const stored = store().getGarminSettings(userId)!;
      // This token manager's token was refused; the store now has a newer one. It takes that
      // over: no exchange of its own.
      const again = mock.tokenExchanges;
      await expect(mine.services.backend!.listActivities(fresh())).resolves.toBeTruthy();
      expect(mock.tokenExchanges - again).toBe(0);
      expect(user().garminNeedsReconnect).toBe(false);
      expect(store().getGarminSettings(userId)!.accessToken).toBe(stored.accessToken);
    } finally {
      await other.closeAll();
    }
  });

  it("keeps a connection 35 idle minutes, longer than the cache keeps a workout", async () => {
    let t = Date.now();
    const timed = new ServicePool(run.web.ctx.store, { operator: run.web.ctx.operator, fetch: garminFetch, now: () => t });
    try {
      expect(POOL_IDLE_MS).toBeGreaterThan(30 * 60_000);
      const entry = timed.get(user())!;
      t += 11 * 60_000;
      await timed.sweep();
      expect(timed.size).toBe(1);
      expect(timed.get(user())!.services.backend).toBe(entry.services.backend);
      t += POOL_IDLE_MS + 1;
      await timed.sweep();
      expect(timed.size).toBe(0);
    } finally {
      await timed.closeAll();
    }
  });

  it("starts a new token manager and backend for a new connection", async () => {
    setBase(run.base);
    const old = pool().get(user())!;
    expect((await connectGarmin(athlete)).res.headers.get("location")).toBe("/account?m=connected");
    const fresh = pool().get(user())!;
    expect(fresh.services.tokenManager).not.toBe(old.services.tokenManager);
    expect(fresh.services.backend).not.toBe(old.services.backend);
  });
});

describe("a shutdown", () => {
  it("waits for running tool calls, so a token exchange they started is still saved", async () => {
    const run = await startWeb();
    setBase(run.base);
    const browser = new Browser();
    expect((await browser.signup("closing@example.com", PASSWORD)).status).toBe(303);
    expect((await connectGarmin(browser)).res.headers.get("location")).toBe("/account?m=connected");
    const client = await connectMcp(new TestOAuthClient(browser));
    try {
      const saved = vi.spyOn(run.web.ctx.store, "saveGarminToken");
      // The mock no longer accepts the stored token: the call's first request gets a 401.
      clock.t += 25 * 3_600_000;
      const hold = armGate();
      const running = call(client, "garmin_list_workouts", freshDay()).catch(() => undefined);
      await hold.held;
      // As on SIGTERM (src/index.ts): the HTTP server stops and drops its connections first.
      run.server.close();
      run.server.closeAllConnections();
      const closing = run.web.close();
      setTimeout(() => hold.release(), 100);
      await closing;
      // The exchange ended before the database closed: its token was saved.
      expect(saved).toHaveBeenCalled();
      expect(run.logs.join("\n")).not.toContain("Could not save the new Garmin token");
      await running;
    } finally {
      gate = undefined;
      await client.close().catch(() => undefined);
      run.server.closeAllConnections();
      if (run.server.listening) await new Promise<void>((r) => run.server.close(() => r()));
    }
  });

  it("does not wait longer than its limit", async () => {
    const run = await startWeb();
    const pool = run.web.ctx.pool;
    const end = pool.begin();
    let closed = false;
    const started = Date.now();
    const closing = pool.closeAll(2_000).then(() => (closed = true));
    await new Promise((r) => setTimeout(r, 50));
    expect(closed).toBe(false);
    end();
    end();
    await closing;
    expect(Date.now() - started).toBeLessThan(1_500);
    // A call that never ends: the wait stops at the limit.
    const stuck = new ServicePool(run.web.ctx.store, { operator: {} });
    stuck.begin();
    const t0 = Date.now();
    await stuck.closeAll(60);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(50);
    await run.stop();
  });
});

describe("the Garmin call limits", () => {
  it("are shown on the admin page (10 per minute, 100 per user per day and 100 per user in 7 days by default)", async () => {
    const run = await startWeb({ callLimits: undefined });
    setBase(run.base);
    try {
      const owner = new Browser();
      expect((await owner.signup("owner@example.com", PASSWORD)).status).toBe(303);
      const { html } = await owner.page("/admin");
      expect(html).toContain("10 Garmin requests per minute for the whole server");
      expect(html).toContain("100 requests per user per day");
      expect(html).toContain("100 requests per user in any 7 days");
      expect(html).toContain("GARMIN_CALLS_PER_USER_PER_WEEK");
      expect(run.web.ctx.pool.limits).toEqual({ perMinute: 10, perUserPerDay: 100, perUserPerWeek: 100 });
      expect(run.web.ctx.pool.limiter).toBeInstanceOf(CallLimiter);
    } finally {
      await run.stop();
    }
  });

  it("keep each user's requests and a stop after Garmin's own limit answer in the database, so a restart does not reset them", async () => {
    const dir = mkdtempSync(join(tmpdir(), "garmin-mcp-limits-"));
    const limits = { perMinute: 0, perUserPerDay: 2, perUserPerWeek: 3 };
    try {
      const first = await startWeb({ dataDir: dir, callLimits: limits });
      try {
        await first.web.ctx.pool.limiter!.acquire("user-a");
        await first.web.ctx.pool.limiter!.acquire("user-a");
      } finally {
        await first.stop();
      }
      const second = await startWeb({ dataDir: dir, callLimits: limits });
      try {
        // Not a fresh share after the restart.
        await expect(second.web.ctx.pool.limiter!.acquire("user-a")).rejects.toThrow("You reached this service's daily limit of 2 Garmin requests for your account. Try again tomorrow.");
        await second.web.ctx.pool.limiter!.acquire("user-b");
        // Garmin answered user-b with its weekly quota: that key stops, also after a restart.
        second.web.ctx.pool.limiter!.block("user-b", 2 * 86_400_000);
      } finally {
        await second.stop();
      }
      const third = await startWeb({ dataDir: dir, callLimits: { perMinute: 0, perUserPerDay: 0, perUserPerWeek: 0 } });
      try {
        await expect(third.web.ctx.pool.limiter!.acquire("user-b")).rejects.toThrow(/^Garmin's call limit for this service is reached\. Try again in (2 days|48 hours)\.$/);
        // The block is the user's, not the server's: the others go on.
        await third.web.ctx.pool.limiter!.acquire("user-c");
      } finally {
        await third.stop();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("cap each user's Garmin requests per day, the connect-time check included, and leave other users alone", async () => {
    const run = await startWeb({ callLimits: { perMinute: 0, perUserPerDay: 3 } });
    setBase(run.base);
    try {
      const owner = new Browser();
      expect((await owner.signup("owner@example.com", PASSWORD)).status).toBe(303);
      expect((await owner.page("/admin")).html).toContain("No limit per minute");
      run.web.ctx.store.saveSettings({ ...run.web.ctx.store.getSettings(), registration: "open" });
      const greedy = new Browser();
      expect((await greedy.signup("greedy@example.com", PASSWORD)).status).toBe(303);
      const calls = dataCalls();
      // The test request of "Connect Garmin" is the first of the 3.
      expect((await connectGarmin(greedy)).res.headers.get("location")).toBe("/account?m=connected");
      const client = await connectMcp(new TestOAuthClient(greedy));
      let refused: ToolResult | undefined;
      for (let i = 0; i < 5 && !refused; i++) {
        const res = await call(client, "garmin_list_workouts", freshDay());
        if (res.isError) refused = res;
      }
      expect(text(refused!)).toContain("You reached this service's daily limit of 3 Garmin requests for your account. Try again tomorrow.");
      expect(dataCalls() - calls).toBe(3);
      // The cap is enforced in the limiter: nothing more reaches Garmin for this user.
      const atCap = dataCalls();
      const again = await call(client, "garmin_list_workouts", freshDay());
      expect(again.isError).toBe(true);
      expect(dataCalls()).toBe(atCap);
      await client.close();
      // Another user still gets their own share.
      const other = new Browser();
      expect((await other.signup("other@example.com", PASSWORD)).status).toBe(303);
      expect((await connectGarmin(other)).res.headers.get("location")).toBe("/account?m=connected");
      const otherClient = await connectMcp(new TestOAuthClient(other));
      expect((await call(otherClient, "garmin_list_workouts", freshDay())).isError).toBeFalsy();
      await otherClient.close();
    } finally {
      await run.stop();
    }
  });
});

describe("the connect-time test request", () => {
  /** A canned answer for the data call; `n` counts how often it was sent. */
  const canned = (n: { n: number }, status: number, body: string, headers: Record<string, string> = { "content-type": "application/json" }) =>
    ((input: Request | URL | string, init?: RequestInit) => {
      n.n++;
      return new Response(body, { status, headers });
    }) as typeof fetch;

  const ctx = (extra: { garminFetch?: typeof fetch; limiter?: CallLimiter } = {}) => ({
    garminEndpoints: endpointsFromEnv(mock.env()),
    garminFetch: extra.garminFetch ?? fetch,
    log: () => {},
    pool: { limiter: extra.limiter },
  });

  it("reports Garmin's rate limit as one, and sends the request once", async () => {
    const sent = { n: 0 };
    const check = await testConnection(ctx({ garminFetch: canned(sent, 429, '{"statusCode":429,"message":"Rate limit is exceeded. Try again in 20 seconds."}', { "retry-after": "20" }) }), mgr(), "user-1", "Europe/Zurich", []);
    expect(check.error).toBe("Garmin's call limit for this service is reached (HTTP 429). Try again in 20 seconds.");
    expect(sent.n).toBe(1);
  });

  it("does not try a busy Garmin again", async () => {
    const sent = { n: 0 };
    const check = await testConnection(ctx({ garminFetch: canned(sent, 503, '{"error":"busy"}') }), mgr(), "user-1", "Europe/Zurich", []);
    expect(check.error).toBe("Garmin is busy right now (HTTP 503). Try again later.");
    expect(sent.n).toBe(1);
  });

  it("re-exchanges once when the token is refused, and reports the key as invalid when the fresh token is refused too", async () => {
    const sent = { n: 0 };
    const exchanges = mock.tokenExchanges;
    const check = await testConnection(ctx({ garminFetch: canned(sent, 401, '{"error":"token_refused"}') }), mgr(), "user-1", "Europe/Zurich", []);
    expect(check.error).toMatch(/^Garmin refused the token even after a fresh one \(HTTP 401\)\. The personal API key is no longer valid\./);
    expect(mock.tokenExchanges - exchanges).toBe(1);
    expect(sent.n).toBe(2);
  });

  it("stops at the cutoff and sends nothing after it", async () => {
    const seen: AbortSignal[] = [];
    // Garmin never answers: only the abort ends the request.
    const slow: typeof fetch = (input, init) => {
      seen.push(init!.signal!);
      return new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true }));
    };
    const check = await testConnection(ctx({ garminFetch: slow }), mgr({ fetch: slow }), "user-1", "Europe/Zurich", [], 50);
    expect(check.error).toBe("Garmin did not answer in time.");
    await new Promise((r) => setTimeout(r, 300));
    expect(seen).toHaveLength(1);
    expect(seen[0]!.aborted).toBe(true);
  });

  it("counts against the user's share and says so when the call limit holds it back", async () => {
    const sent = { n: 0 };
    const ok = canned(sent, 200, "[]");
    // The daily share is used up: the limiter's own message.
    const daily = new CallLimiter({ perMinute: 0, perKeyPerDay: 1 });
    await daily.acquire("user-2");
    const used = await testConnection(ctx({ garminFetch: ok, limiter: daily }), mgr(), "user-2", "Europe/Zurich", []);
    expect(used.error).toContain("daily limit of 1 Garmin requests");
    // No free slot this minute, and the wait would be too long: the limiter says when to try again.
    const full = new CallLimiter({ perMinute: 1 });
    await full.acquire("someone");
    const later = await testConnection(ctx({ garminFetch: ok, limiter: full }), mgr(), "user-3", "Europe/Zurich", []);
    expect(later.error).toMatch(/^Garmin's call limit for this service is reached\. Try again in /);
    expect(sent.n).toBe(0);
  });

  it("never books a slot of the call limiter that it cannot use before its cutoff", async () => {
    // The limiter would let the check wait 60 s (up to 120 s), but the check stops after 15 s.
    let now = Date.UTC(2026, 10, 10, 12, 0, 0);
    const waits: number[] = [];
    const busy = new CallLimiter({
      perMinute: 2,
      perKeyPerDay: 2,
      maxWaitMs: 120_000,
      now: () => now,
      sleep: async (ms) => {
        waits.push(ms);
        now += ms;
      },
    });
    await busy.acquire("someone");
    await busy.acquire("someone");
    const sent = { n: 0 };
    const waiting = await testConnection(ctx({ garminFetch: canned(sent, 200, "[]"), limiter: busy }), mgr(), "user-3", "Europe/Zurich", [], 15_000);
    expect(waiting.error).toBe("Garmin's call limit for this service is reached. Try again in 60 seconds.");
    expect(sent.n).toBe(0);
    expect(waits).toEqual([]);
    // Nothing was booked: one minute later both slots are free for another user...
    now += 60_000;
    await busy.acquire("user-4");
    await busy.acquire("user-4");
    expect(waits).toEqual([]);
    // ...and user-3 still has the whole daily share.
    now += 60_000;
    await busy.acquire("user-3");
    await busy.acquire("user-3");
    await expect(busy.acquire("user-3")).rejects.toThrow(/daily limit of 2/);
  });
});

describe("the time zone of a connection", () => {
  let run: Running;
  const browser = new Browser();
  let userId = "";
  beforeAll(async () => {
    run = await startWeb();
    setBase(run.base);
    expect((await browser.signup("zones@example.com", PASSWORD)).status).toBe(303);
    userId = run.web.ctx.store.getUserByEmail("zones@example.com")!.id;
    // No browser time zone: the connect form sends none.
    expect((await connectGarmin(browser, { timeZone: "" })).res.headers.get("location")).toBe("/account?m=connected");
  });
  afterAll(async () => {
    await run.stop();
  });

  const zone = () => run.web.ctx.store.getGarminSettings(userId)!.timeZone;
  const save = async (form: Record<string, string>) => {
    const { csrf } = await browser.page("/account");
    expect((await browser.post("/account/garmin/settings", { _csrf: csrf, units: "metric", ...form })).headers.get("location")).toBe("/account?m=saved");
  };

  it("takes the server's default at connect, until the user chooses their own", async () => {
    setBase(run.base);
    // No zone chosen on the connect form: the server's default of that moment is stored.
    expect(zone()).toBe("UTC");
    const { html } = await browser.page("/account");
    expect(html).toContain('<option value="UTC" selected>');
    // The user's own choice (the empty option) is stored again...
    await save({ units: "imperial", timeZone: "" });
    expect(zone()).toBeUndefined();
    // ...and the administrator's default then applies.
    run.web.ctx.store.saveSettings({ ...run.web.ctx.store.getSettings(), defaultTimeZone: "Europe/Zurich" });
    expect(run.web.ctx.pool.get(run.web.ctx.store.getUser(userId)!)!.config.timeZone).toBe("Europe/Zurich");
  });

  it("is the user's own once chosen, and the empty choice goes back to the default", async () => {
    setBase(run.base);
    await save({ timeZone: "Asia/Tokyo" });
    expect(zone()).toBe("Asia/Tokyo");
    expect((await browser.page("/account")).html).toContain('<option value="Asia/Tokyo" selected>');
    // A form without the field keeps it.
    const { csrf } = await browser.page("/account");
    await browser.post("/account/garmin/settings", { _csrf: csrf, units: "metric" });
    expect(zone()).toBe("Asia/Tokyo");
    await save({ timeZone: "" });
    expect(zone()).toBeUndefined();
  });
});

describe("the AI app of a user without a usable Garmin connection", () => {
  it("is not told a made-up time zone or units", async () => {
    const run = await startWeb();
    setBase(run.base);
    try {
      run.web.ctx.store.saveSettings({ ...run.web.ctx.store.getSettings(), defaultTimeZone: "America/New_York" });
      const browser = new Browser();
      expect((await browser.signup("newcomer@example.com", PASSWORD)).status).toBe(303);
      const client = await connectMcp(new TestOAuthClient(browser));
      const instructions = client.getInstructions() ?? "";
      expect(instructions).toContain("America/New_York");
      expect(instructions).toContain("The user's time zone and units are not known until Garmin is connected");
      expect(instructions).not.toContain("Europe/Zurich");
      await client.close();
    } finally {
      await run.stop();
    }
  });

  it("gets the user's own time zone and units when the connection is saved but cannot be used", () => {
    const server = { ...DEFAULT_SETTINGS, defaultTimeZone: "America/New_York" };
    const own = buildSetupConfig(server, { units: "imperial", readOnly: false, timeZone: "Asia/Tokyo" });
    expect(own.timeZone).toBe("Asia/Tokyo");
    expect(own.units).toBe("imperial");
    const none = buildSetupConfig(server);
    expect(none.timeZone).toBe("America/New_York");
    expect(none.units).toBe("metric");
  });
});
