/**
 * Web mode end to end: a user signs up, connects their Garmin account by pasting a personal API
 * key (the in-process mock Garmin API, through the operator overrides), connects like Claude over
 * this server's OAuth and uses the tools with their own connection. A demo account gets the
 * built-in sample data and never reaches Garmin. Nothing is ever sent to Garmin.
 *
 *   GARMIN_MCP_IT=1 npm run test:integration
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeDemoData, type DemoActivityData } from "../../src/demo/activity-data.js";
import { DEMO_NAME, DEMO_TIME_ZONE, DEMO_USERNAME, DemoRegistry } from "../../src/demo/index.js";
import { addDays, formatInZone, todayInZone } from "../../src/util/dates.js";
import { createWebApp, type WebApp } from "../../src/web/server.js";
import { MOCK_DATA_DAYS, MOCK_KEY, MOCK_USERNAME, startMockGarmin, type MockGarmin } from "../helpers/mock-garmin.js";
import { Browser, connectGarmin, connectMcp, setBase, TestOAuthClient } from "../helpers/web-client.js";

const enabled = process.env.GARMIN_MCP_IT === "1";

const PASSWORD = "correct horse battery";
const ZONE = "Europe/Zurich";
/** The activity search (the data call of the connect-time test request). */
const SEARCH_PATH = "/activitylist-service/activities/search/activities";

let server: Server;
let base = "";
let web: WebApp;
let mock: MockGarmin;
/** The mock's clock (epoch ms): advancing it makes its tokens expire without waiting 24 h. */
const clock = { t: Date.now() };
/** The mock's clock when the demo data was generated (the data is deterministic per day). */
let mockStart = 0;
const demo = new DemoRegistry();
/** Every line the web service logged. */
const logs: string[] = [];
/** E-mail addresses used below (they must never reach the log). */
const emails: string[] = ["admin@example.com"];
const admin = new Browser();

async function call<T = Record<string, unknown>>(client: Client, name: string, args: Record<string, unknown> = {}): Promise<T> {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as { text: string }[])[0]!.text;
  if (res.isError) throw new Error(`${name}: ${text}`);
  return JSON.parse(text) as T;
}

async function callError(client: Client, name: string, args: Record<string, unknown> = {}): Promise<string> {
  const res = await client.callTool({ name, arguments: args });
  const text = (res.content as { text?: string }[]).map((c) => c.text ?? "").join(" ");
  expect(res.isError, `${name} should fail: ${text}`).toBe(true);
  return text;
}

/** How many of the mock's activities started in the last `daysBack` days (both ends included). */
function activitiesInDays(daysBack: number): number {
  const today = todayInZone(ZONE, new Date(mockStart));
  const data = makeDemoData(addDays(today, -(MOCK_DATA_DAYS - 1)), today, ZONE, mockStart);
  const from = addDays(today, -daysBack);
  return data.activities.filter((a: DemoActivityData) => {
    const local = a.wire.startTimeLocal ?? a.wire.startTimeGMT;
    if (!local) return false;
    const date = formatInZone(new Date(Date.parse(local)), ZONE).slice(0, 10);
    return date >= from && date <= today;
  }).length;
}

/** The activity-search answers of the mock. */
const dataCalls = () => mock.requests.filter((r) => r.path === SEARCH_PATH).length;

const userId = (email: string) => web.ctx.store.getUserByEmail(email)!.id;

/** The connected river (test 1), reused in test 2. */
let river: { browser: Browser; client: Client } | undefined;

/** Sign up, connect Garmin with the mock's key, then connect like Claude. */
async function athlete(email: string, connect: { readOnly?: boolean; units?: string; timeZone?: string } = {}): Promise<{ browser: Browser; client: Client }> {
  emails.push(email);
  const browser = new Browser();
  expect((await browser.signup(email, PASSWORD)).status).toBe(303);
  expect((await browser.page("/account")).html).toContain("Connect Garmin");
  const exchanges = mock.tokenExchanges;
  const calls = dataCalls();
  const run = await connectGarmin(browser, { units: connect.units ?? "metric", timeZone: ZONE, ...connect });
  expect(run.res.status).toBe(303);
  expect(run.res.headers.get("location")).toBe("/account?m=connected");
  expect(mock.tokenExchanges - exchanges).toBe(1);
  expect(dataCalls() - calls).toBe(1); // the one test request
  const page = await browser.page("/account?m=connected");
  expect(page.html).toContain("Garmin is connected. Your AI apps can use your Garmin data now.");
  expect(page.html).toContain(`<dt>Garmin profile</dt><dd>${MOCK_USERNAME}</dd>`);
  const settings = web.ctx.store.getGarminSettings(userId(email))!;
  expect(settings).toMatchObject({ username: MOCK_USERNAME, timeZone: ZONE, lastCheck: { activities: activitiesInDays(30) } });
  // The page shows the key masked, never the key or the token.
  expect(page.html).toContain(`<code>${MOCK_KEY.slice(0, 4)}…${MOCK_KEY.slice(-4)}</code>`);
  expect(page.html).not.toContain(MOCK_KEY);
  expect(page.html).not.toContain(settings.accessToken!);
  return { browser, client: await connectMcp(new TestOAuthClient(browser)) };
}

describe.skipIf(!enabled)("web mode against a mock Garmin API", () => {
  beforeAll(async () => {
    // Listen first, so the public URL holds the real port.
    server = createServer();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    setBase(base);
    mock = await startMockGarmin({ now: () => clock.t });
    mockStart = clock.t;
    // Many Garmin calls in a minute: no call limits (web-hardening.test.ts checks them). The
    // server's calendar clock is the mock's start: "today" never moves, even across midnight.
    web = await createWebApp({ publicUrl: new URL(base), host: "127.0.0.1", port: 0, dataDir: ":memory:", operator: { ...mock.env(), GARMIN_TEST_NOW: String(mockStart) }, demo, callLimits: { perMinute: 0, perUserPerDay: 0 }, log: (m) => void logs.push(m) });
    server.on("request", web.app);
    // The first account is the administrator; the others sign up freely.
    expect((await admin.signup("admin@example.com", PASSWORD)).status).toBe(303);
    web.ctx.store.saveSettings({ ...web.ctx.store.getSettings(), registration: "open" });
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await web.close();
    await mock.close();
    demo.clear();
  });

  it("lets a signed-up user connect Garmin and use their data through Claude", async () => {
    // river stays signed in and connected for the next test.
    river = await athlete("river@example.com", { readOnly: false });
    const client = river.client;
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names.sort()).toEqual(
      ["garmin_account_info", "garmin_body_battery", "garmin_daily_activity", "garmin_export_workout_fit", "garmin_fitness_age", "garmin_get_workout", "garmin_heart_rate", "garmin_hrv", "garmin_list_workouts", "garmin_sleep", "garmin_stress", "garmin_weight", "garmin_workout_stats"].sort(),
    );

    const today = todayInZone(ZONE, new Date(mockStart)); // the server's frozen clock
    const info = await call(client, "garmin_account_info", { check: true });
    expect(info).toMatchObject({ display_name: MOCK_USERNAME, connected: true, demo: false, read_only: true, units: "metric", time_zone: ZONE, today, check: { ok: true, workouts_last_30_days: activitiesInDays(29) } });
    const list = await call<{ count: number; activities: Array<{ activity_id: number; sport: string }> }>(client, "garmin_list_workouts", { limit: 5 });
    expect(list.count).toBe(Math.min(5, activitiesInDays(29)));
    const workout = await call<{ activity_id: number; sport: string }>(client, "garmin_get_workout", { activity_id: list.activities[0]!.activity_id });
    expect(workout).toMatchObject({ activity_id: list.activities[0]!.activity_id, sport: list.activities[0]!.sport });
    const sleep = await call<{ count: number }>(client, "garmin_sleep", { from: addDays(today, -3), to: today });
    expect(sleep.count).toBeGreaterThan(0);
    const daily = await call<{ days: unknown[] }>(client, "garmin_daily_activity", { from: addDays(today, -3), to: today });
    expect(daily.days).toHaveLength(4);
    const fit = await client.callTool({ name: "garmin_export_workout_fit", arguments: { activity_id: list.activities[0]!.activity_id } });
    expect(fit.isError).toBeFalsy();
    expect((fit.content as { type: string; resource?: { mimeType?: string } }[]).some((c) => c.type === "resource" && c.resource?.mimeType === "application/zip")).toBe(true);

    expect(web.ctx.store.recentActivity(userId("river@example.com")).map((a) => a.tool)).toEqual(expect.arrayContaining(["garmin_get_workout", "garmin_list_workouts", "garmin_account_info"]));
    // river's client stays open: the next test reuses it (the web session does not end with it).
  });

  it("keeps each user's connection and settings apart", async () => {
    const lee = await athlete("lee@example.com", { units: "imperial", readOnly: true });
    const riverSettings = web.ctx.store.getGarminSettings(userId("river@example.com"))!;
    const leeSettings = web.ctx.store.getGarminSettings(userId("lee@example.com"))!;
    expect(leeSettings.connectedAt).toBeGreaterThanOrEqual(riverSettings.connectedAt);
    // Each user's choices apply to their own connection only.
    expect(leeSettings).toMatchObject({ units: "imperial", readOnly: true });
    expect(riverSettings).toMatchObject({ units: "metric", readOnly: false });
    // The Personal API is read-only for both, whatever the user chose.
    expect(await call(lee.client, "garmin_account_info")).toMatchObject({ display_name: MOCK_USERNAME, read_only: true, units: "imperial", time_zone: ZONE });
    expect(await call(river!.client, "garmin_account_info")).toMatchObject({ display_name: MOCK_USERNAME, read_only: true, units: "metric", time_zone: ZONE });
    expect((await call<{ units: { distance: string } }>(lee.client, "garmin_list_workouts", { limit: 1 })).units.distance).toBe("mi");
    expect((await call<{ units: { distance: string } }>(river!.client, "garmin_list_workouts", { limit: 1 })).units.distance).toBe("km");
    await lee.client.close();
    await river!.client.close();
  });

  it("asks the user to paste a new key once Garmin stops accepting the saved key", async () => {
    const { browser, client } = await athlete("again@example.com");
    // The token expires, and Garmin no longer accepts the key at all.
    clock.t += 25 * 3_600_000;
    mock.denyKey = true;
    const text = await callError(client, "garmin_list_workouts", { limit: 1 });
    expect(text).toContain("Your Garmin key is no longer valid.");
    expect(text).toContain(`Connect Garmin again at ${base}/account`);
    const id = userId("again@example.com");
    expect(web.ctx.store.getUser(id)!.garminNeedsReconnect).toBe(true);
    // The stored key is kept (a refused key needs a new one; the settings stay).
    expect(web.ctx.store.getGarminSettings(id)!.personalKey).toBeTruthy();
    expect((await browser.page("/account")).html).toContain("Garmin no longer accepts your saved key");
    // Pasting a working key again fixes it.
    mock.denyKey = false;
    expect((await connectGarmin(browser)).res.headers.get("location")).toBe("/account?m=connected");
    expect(web.ctx.store.getUser(id)!.garminNeedsReconnect).toBe(false);
    expect((await call<{ count: number }>(client, "garmin_list_workouts", { limit: 1 })).count).toBe(1);
    await client.close();
  });

  it("removes the connection without telling Garmin, and then explains the setup", async () => {
    const { browser, client } = await athlete("leaving@example.com");
    // The Personal API has no deauthorize: removing sends nothing to Garmin.
    const calls = mock.requests.length;
    const { csrf } = await browser.page("/account");
    expect((await browser.post("/account/garmin/remove", { _csrf: csrf })).headers.get("location")).toBe("/account?m=removed");
    expect(mock.requests.length).toBe(calls);
    expect(web.ctx.store.getUser(userId("leaving@example.com"))!.hasGarmin).toBe(false);
    expect(web.ctx.store.getGarminSettings(userId("leaving@example.com"))).toBeUndefined();
    const res = await client.callTool({ name: "garmin_list_workouts", arguments: {} });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toContain(`Connect your Garmin account first at ${base}/account`);
    await client.close();
  });

  it("gives a demo account sample data, and it never reaches Garmin", async () => {
    const page = await admin.page("/admin");
    const created = await admin.post("/admin/demo", { _csrf: page.csrf, email: "reviewer@example.com" });
    expect(created.status).toBe(200);
    emails.push("reviewer@example.com");
    const password = (await created.text()).match(/<code id="secret">([^<]+)<\/code>/)![1]!;
    const reviewer = new Browser();
    expect((await reviewer.login("reviewer@example.com", password)).status).toBe(303);
    expect((await reviewer.page("/account")).html).toContain("This is a demo account.");

    const requests = mock.requests.length;
    const client = await connectMcp(new TestOAuthClient(reviewer));
    const info = await call(client, "garmin_account_info", { check: true });
    expect(info).toMatchObject({ display_name: DEMO_NAME, connected: true, demo: true, time_zone: DEMO_TIME_ZONE, check: { ok: true } });
    const list = await call<{ count: number; activities: Array<{ activity_id: number }> }>(client, "garmin_list_workouts", { limit: 10 });
    expect(list.count).toBeGreaterThan(5);
    const fit = await client.callTool({ name: "garmin_export_workout_fit", arguments: { activity_id: list.activities[0]!.activity_id } });
    expect(fit.isError).toBeFalsy();
    // Nothing went to the mock.
    expect(mock.requests.length).toBe(requests);
    await client.close();
  });

  it("never writes a key, a token or an e-mail address to the log", async () => {
    // A key Garmin does not know: the connect is refused and nothing is saved.
    const bad = new Browser();
    emails.push("badkey@example.com");
    expect((await bad.signup("badkey@example.com", PASSWORD)).status).toBe(303);
    const rejected = await connectGarmin(bad, { key: "invented-key-that-garmin-does-not-know-1234567890" });
    expect(rejected.res.status).toBe(400);
    expect(rejected.res.headers.get("location")).toBeNull();
    expect(web.ctx.store.getGarminSettings(userId("badkey@example.com"))).toBeUndefined();

    // A tool call that fails: its error and the log line hold no secret.
    const { client } = await athlete("tool@example.com");
    await expect(call(client, "garmin_get_workout", { activity_id: 999_999_999 })).rejects.toThrow("Garmin has no activity with the id 999999999 for this account.");
    await client.close();

    const all = logs.join("\n");
    // The flows above did log (else this test would check nothing).
    expect(all).toContain("A user saved a Garmin connection");
    expect(all).toContain("Tool garmin_get_workout failed");
    expect(all).toContain("was not accepted while connecting");
    const secrets = [
      MOCK_KEY,
      ...emails.map((e) => e),
      ...emails.map((e) => web.ctx.store.getUserByEmail(e)).flatMap((u) => (u ? [web.ctx.store.getGarminSettings(u.id)?.accessToken ?? ""] : [])).filter((t) => t.length > 0),
    ];
    for (const secret of secrets) expect(all.includes(secret), `the log holds ${secret.slice(0, 4)}...`).toBe(false);
    // Nothing shaped like a JWT (header.payload).
    expect(all).not.toMatch(/eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}/);
  });
});
