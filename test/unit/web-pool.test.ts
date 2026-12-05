/**
 * The service pool keeps one Garmin session per user and connection. When the user connects
 * Garmin again, a session of the older connection can still be running (a tool call in flight).
 * It must never write over the new connection: neither a token it exchanged with the key nor a
 * "needs reconnect" mark when its own key stops working. And a working session must not be
 * blocked by the mark of another. Garmin is the in-process mock: nothing is ever sent to
 * Garmin. Invented data only.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyFingerprint } from "../../src/garmin/token.js";
import { createWebApp, type WebApp } from "../../src/web/server.js";
import { hashPassword } from "../../src/web/crypto.js";
import type { GarminAccountSettings } from "../../src/web/store.js";
import { fakeJwtExpiresAt, MOCK_KEY, MOCK_USERNAME, startMockGarmin, type MockGarmin } from "../helpers/mock-garmin.js";
import { Browser, connectGarmin, setBase } from "../helpers/web-client.js";

const PASSWORD = "correct horse battery";
const TOKEN_PATH = "/personalapitoken-service/personal-api/personal-api-key/token";

let mock: MockGarmin;
let web: WebApp;
let server: Server;
const athlete = new Browser();
let userId = "";

/** The mock's clock (epoch ms): advancing it expires its tokens without waiting 24 h. */
const clock = { t: Date.now() };

/**
 * The one token exchange `armGate` holds: `held` resolves when its request is captured,
 * `release` lets it go. Only the first exchange after arming is held (a reconnection meanwhile
 * must not wait for it).
 */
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

const store = () => web.ctx.store;
const user = () => store().getUser(userId)!;
/** The backend of the user's current pool entry. */
const backend = () => web.ctx.pool.get(user())!.services.backend!;

/**
 * A 7-day activity window no earlier call used (the pool caches answers for 30 minutes).
 * Fixed to the real time, not the mock's clock (which the tests advance by days: a window in
 * the moving frame could land on dates an earlier call already cached).
 */
const DAY = 86_400_000;
let daysBack = 0;
function fresh(limit = 100) {
  const from = new Date(Date.now() - (++daysBack + 6) * DAY).toISOString().slice(0, 10);
  const to = new Date(Date.now() - daysBack * DAY).toISOString().slice(0, 10);
  return { start: 0, limit, startDate: from, endDate: to };
}

beforeAll(async () => {
  server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  setBase(base);
  mock = await startMockGarmin({ now: () => clock.t });
  web = await createWebApp({
    publicUrl: new URL(base),
    host: "127.0.0.1",
    port: 0,
    dataDir: ":memory:",
    operator: mock.env(),
    garminFetch,
    // Many Garmin calls in a minute: no call limits (the web-limits tests check them).
    callLimits: { perMinute: 0, perUserPerDay: 0 },
    log: () => {},
  });
  server.on("request", web.app);
  expect((await athlete.signup("athlete@example.com", PASSWORD)).status).toBe(303);
  userId = store().getUserByEmail("athlete@example.com")!.id;
});

afterAll(async () => {
  gate = undefined;
  await new Promise<void>((r) => server.close(() => r()));
  await web.close();
  await mock.close();
});

/** "Connect Garmin" on the account page. */
async function connect(): Promise<GarminAccountSettings> {
  const run = await connectGarmin(athlete);
  expect(run.res.status).toBe(303);
  expect(run.res.headers.get("location")).toBe("/account?m=connected");
  return store().getGarminSettings(userId)!;
}

/** A stored connection with a bearer token the mock issued (no connect dance). */
async function storedConnection(connectedAt: number): Promise<GarminAccountSettings> {
  const res = await fetch(`${mock.url}${TOKEN_PATH}`, { method: "POST", headers: { authorization: `ApiKey ${MOCK_KEY}` } });
  const accessToken = (await res.text()).trim();
  return { personalKey: MOCK_KEY, keyFingerprint: keyFingerprint(MOCK_KEY), username: MOCK_USERNAME, accessToken, accessTokenExpiresAt: fakeJwtExpiresAt(accessToken)!, units: "metric", readOnly: false, connectedAt };
}

describe("a session of an older Garmin connection", () => {
  it("does not mark a new connection for reconnect when its own key is refused", async () => {
    const first = await connect();
    const old = backend();
    await old.listActivities(fresh());
    // The key still works, but the stored token has expired at Garmin (the mock's clock).
    clock.t += 25 * 3_600_000;
    const hold = armGate();
    const inFlight = old.listActivities(fresh()).then(
      () => undefined,
      (error: unknown) => error as Error,
    );
    await hold.held;
    // Meanwhile the user connects Garmin again on the account page (the key is accepted still).
    const second = await connect();
    expect(second.connectedAt).not.toBe(first.connectedAt);
    expect(second.accessToken).not.toBe(first.accessToken);
    // Now the key stops working, and the old session's exchange gets its answer.
    mock.denyKey = true;
    hold.release();
    // The old call fails, but the new connection is not touched.
    expect((await inFlight).message).toMatch(/key is no longer valid/i);
    mock.denyKey = false;
    expect(user().garminNeedsReconnect).toBe(false);
    expect(store().getGarminSettings(userId)).toEqual(second);
    // The new connection works, and the account page shows no expired banner.
    expect((await backend().listActivities(fresh())).length).toBeGreaterThan(0);
    expect((await athlete.page("/account")).html).not.toContain("no longer accepts your saved key");
  });

  it("does mark its own connection when its key stops working, and keeps the tokens", async () => {
    const current = store().getGarminSettings(userId)!;
    await backend().listActivities(fresh());
    mock.denyKey = true;
    clock.t += 25 * 3_600_000;
    await expect(backend().listActivities(fresh())).rejects.toThrow(/key is no longer valid/i);
    mock.denyKey = false;
    expect(user().garminNeedsReconnect).toBe(true);
    // Garmin has refused the key by mistake: the stored tokens are kept for a later try.
    expect(store().getGarminSettings(userId)).toEqual(current);
    await connect();
    expect(user().garminNeedsReconnect).toBe(false);
  });

  it("clears the mark when an exchange works again, without blocking calls", async () => {
    const current = store().getGarminSettings(userId)!;
    await backend().listActivities(fresh());
    store().setGarminNeedsReconnect(userId, true);
    // The mark does not stop a call: the token has expired, the key works, the mark goes.
    clock.t += 25 * 3_600_000;
    expect((await backend().listActivities(fresh())).length).toBeGreaterThan(0);
    expect(user().garminNeedsReconnect).toBe(false);
    // A token saved, not a new connection.
    expect(store().getGarminSettings(userId)!.connectedAt).toBe(current.connectedAt);
    expect(store().getGarminSettings(userId)!.accessToken).not.toBe(current.accessToken);
  });

  it("does not save tokens of an old session over a new connection", async () => {
    const first = store().getGarminSettings(userId)!;
    const old = backend();
    await old.listActivities(fresh());
    // The user connects again; then the old session's expired token gets re-exchanged.
    const second = await connect();
    expect(second.connectedAt).not.toBe(first.connectedAt);
    clock.t += 50 * 3_600_000;
    await old.listActivities(fresh());
    expect(store().getGarminSettings(userId)).toEqual(second);
    // The current connection's own re-exchange is saved, under its own connection.
    await backend().listActivities(fresh());
    const kept = store().getGarminSettings(userId)!;
    expect(kept.connectedAt).toBe(second.connectedAt);
    expect(kept.accessToken).not.toBe(second.accessToken);
    expect(user().garminNeedsReconnect).toBe(false);
  });

  it("gives every user's cache the pool's one memory budget, and a scan the minute's requests", async () => {
    const { ServicePool } = await import("../../src/web/accounts.js");
    const { CallLimiter } = await import("../../src/garmin/limiter.js");
    store().saveGarminSettings(userId, await storedConnection(3_000));
    const pool = new ServicePool(store(), { operator: mock.env(), cacheBytes: 4096, limiter: new CallLimiter({ perMinute: 7 }) });
    try {
      expect(pool.cacheBudget.maxBytes).toBe(4096);
      const services = pool.get(user())!.services;
      expect(pool.cacheBudget.size).toBe(1);
      expect((await services.backend!.listActivities(fresh(1))).length).toBeGreaterThan(0);
      expect(pool.cacheBudget.bytes).toBeGreaterThan(0);
      expect((services.activity as unknown as { opts: { maxScanRequests?: number } }).opts.maxScanRequests).toBe(7);
      // A rebuild for new settings keeps the cache, the budget and the scan limit.
      pool.rebuild(userId);
      const rebuilt = pool.get(user())!.services;
      expect(rebuilt.backend).toBe(services.backend);
      expect((rebuilt.activity as unknown as { opts: { maxScanRequests?: number } }).opts.maxScanRequests).toBe(7);
    } finally {
      await pool.closeAll();
    }
    expect(pool.cacheBudget.size).toBe(0);
    expect(pool.cacheBudget.bytes).toBe(0);
  });

  it("needs no operator Garmin settings for a connected user, and serves demo accounts", async () => {
    const { ServicePool } = await import("../../src/web/accounts.js");
    const pool = new ServicePool(store(), { operator: {}, demo: web.ctx.demo });
    try {
      // The personal API needs no keys of the operator: the user's key is enough.
      expect(pool.get(user())!.services.backend?.kind).toBe("garmin");
      // A real user without a connection gets no services (the endpoint answers "connect first").
      const guest = store().createUser("guest-pool@example.com", await hashPassword(PASSWORD), false);
      expect(pool.get(guest)).toBeUndefined();
      // Demo accounts get the in-memory demo data.
      const demo = store().createDemoUser("demo-pool@example.com", "x");
      expect(pool.get(demo)?.services.backend?.kind).toBe("demo");
    } finally {
      await pool.closeAll();
    }
  });
});
