/**
 * The demo account for app reviewers (docs/DESIGN.md section 10): sample Garmin data built into
 * the server, kept in memory and reset every day. Exercised end to end over HTTP, like a reviewer.
 *
 * The operator's Garmin addresses point at a local "trap" server that counts every request, and
 * fetch is spied on: a demo account must never reach the network. A normal user on the same server
 * is the control: connecting Garmin does reach the trap.
 */
import { createServer, type Server } from "node:http";
import net, { type AddressInfo } from "node:net";
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it, vi, type MockInstance } from "vitest";
import {
  DEMO_NAME,
  DEMO_TIME_ZONE,
  DEMO_USERNAME,
  DemoRegistry,
  lastDemoReset,
  nextDemoReset,
} from "../../src/demo/index.js";
import { hashPassword } from "../../src/web/crypto.js";
import { createWebApp, type WebApp } from "../../src/web/server.js";
import { Browser, connectGarmin, connectMcp, setBase, TestOAuthClient } from "../helpers/web-client.js";

const PASSWORD = "correct horse battery";
/** The demo account the admin creates. */
const DEMO_EMAIL = "demo@example.com";

let web: WebApp;
let server: Server;
let trap: Server;
let trapPort: number;
let fetchSpy: MockInstance;
let demo: DemoRegistry;
let userId = "";
let mcp: Client;
const browser = new Browser();
const store = () => web.ctx.store;

/** The text of a tool answer (the tools answer as JSON text, not structured content). */
function textOf(res: { content: Array<{ type: string; text?: string }> }): string {
  return res.content.map((c) => c.text ?? "").join("\n");
}

/** Every request the spied fetch sent to the trap server. */
const trapCalls = () =>
  fetchSpy.mock.calls.filter((c) => String(c[0] instanceof Request ? c[0].url : c[0]).includes(`127.0.0.1:${trapPort}`)).length;

beforeAll(async () => {
  // The trap: a server that refuses everything (503) but lets the tests count.
  trap = createServer((_req, res) => {
    res.writeHead(503).end();
  });
  await new Promise<void>((r) => trap.listen(0, "127.0.0.1", r));
  trapPort = (trap.address() as AddressInfo).port;

  server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  setBase(base);

  const real = fetch as unknown as (...a: unknown[]) => Promise<unknown>;
  fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((...args) => real(...(args as Parameters<typeof fetch>)));

  demo = new DemoRegistry();
  web = await createWebApp({
    publicUrl: new URL(base),
    host: "127.0.0.1",
    port: 0,
    dataDir: ":memory:",
    log: () => {},
    operator: {
      // Everything Garmin-shaped goes to the trap.
      GARMIN_API_URL: `http://127.0.0.1:${trapPort}`,
      GARMIN_UNITS: "imperial",
      GARMIN_TIMEZONE: "America/New_York",
    },
    demo,
  });
  server.on("request", web.app);

  // An admin creates the demo account; the page reveals the generated password once.
  store().createUser("admin@example.com", await hashPassword(PASSWORD), true);
  const admin = new Browser();
  expect((await admin.login("admin@example.com", PASSWORD)).status).toBe(303);
  const create = await admin.page("/admin");
  const created = await admin.post("/admin/demo", { _csrf: create.csrf, email: DEMO_EMAIL });
  expect(created.status).toBe(200);
  const match = (await created.text()).match(/<code id="secret">([^<]+)<\/code>/);
  expect(match).not.toBeNull();

  // The demo signs in with the revealed password.
  expect((await browser.login(DEMO_EMAIL, match![1])).status).toBe(303);
  userId = store().getUserByEmail(DEMO_EMAIL)!.id;
});

afterAll(async () => {
  demo.clear();
  await new Promise<void>((r) => server.close(() => r()));
  await new Promise<void>((r) => trap.close(() => r()));
  await web.close();
  vi.restoreAllMocks();
});

describe("the demo user's pages", () => {
  it("says on the account page that it is a demo account, and when the data is reset", async () => {
    const { res, html } = await browser.page("/account");
    expect(res.status).toBe(200);
    // The sidebar says it about every page.
    expect(html).toContain("Demo account with sample Garmin data.");
    // The demo section explains the sample data in words a reviewer understands.
    expect(html).toContain("This is a demo account. Its Garmin data is invented sample data built into this server");
    expect(html).toContain("Nothing is ever sent to Garmin.");
    expect(html).toContain(`Athlete: ${DEMO_NAME}. Garmin username: ${DEMO_USERNAME}. Time zone: ${DEMO_TIME_ZONE}.`);
    // The sample data is reset every day at 04:00 (Swiss time); the page shows the next reset.
    expect(html).toContain("reset every day at 04:00");
    expect(html).toContain("Next reset:");
  });

  it("never connects Garmin for a demo account, and never touches the network", async () => {
    const before = trapCalls();
    // The connect route refuses a demo account (the demo account page does not offer the form).
    const page = await browser.page("/account");
    const res = await browser.post("/account/garmin/connect", {
      _csrf: page.csrf,
      apiKey: "0f1e2d3c4b5a69780123456789abcdef0123456789abcdef0123456789abcdef",
      units: "metric",
      readOnly: "on",
    });
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("This is a demo account: it cannot be connected to a Garmin account.");
    // Remove: a no-op redirect, no error.
    const remove = await browser.post("/account/garmin/remove", { _csrf: page.csrf });
    expect(remove.status).toBe(303);
    expect(trapCalls()).toBe(before);
  });

  it("lets a normal account reach the network (the control)", async () => {
    // A normal sign-up creates an access request; an admin approves it.
    const control = new Browser();
    expect((await control.signup("runner@example.com", PASSWORD)).status).toBe(200);
    const admin = new Browser();
    expect((await admin.login("admin@example.com", PASSWORD)).status).toBe(303);
    const page = await admin.page("/admin");
    const request = store().listAccessRequests()[0]!;
    const approved = await admin.post("/admin/requests/action", { _csrf: page.csrf, id: request.id, action: "approve" });
    expect(approved.status).toBe(200);
    expect((await control.login("runner@example.com", PASSWORD)).status).toBe(303);

    await connectGarmin(control);
    // The exchange went to the operator's address (the trap), which refused it (503 busy).
    expect(trapCalls()).toBeGreaterThan(0);
    // The demo account still did not reach the network.
    expect(store().getUserByEmail(DEMO_EMAIL)!.hasGarmin).toBe(false);
  });
});

describe("an AI app on the demo account", () => {
  beforeAll(async () => {
    mcp = await connectMcp(new TestOAuthClient(browser));
  });

  it("offers every tool and says it is a demo account", async () => {
    const names = (await mcp.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual([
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
    ]);
    const info = JSON.parse(textOf(await mcp.callTool({ name: "garmin_account_info", arguments: {} }))) as Record<string, unknown>;
    expect(info.demo).toBe(true);
    expect(info.display_name).toBe(DEMO_NAME);
    expect(info.connected).toBe(true);
    // The demo is fixed: metric and the demo time zone, whatever the operator's defaults are.
    expect(info.units).toBe("metric");
    expect(info.time_zone).toBe(DEMO_TIME_ZONE);
  });

  it("serves the sample workouts and the FIT of one of them", async () => {
    const r = JSON.parse(textOf(await mcp.callTool({ name: "garmin_list_workouts", arguments: {} }))) as {
      activities: Array<{ activity_id: number }>;
    };
    expect(r.activities.length).toBeGreaterThan(0);
    const id = r.activities[0].activity_id;
    const fit = await mcp.callTool({ name: "garmin_export_workout_fit", arguments: { activity_id: id } });
    // The answer is a JSON summary, plus the file as an embedded resource.
    expect(fit.content?.some((c) => c.type === "resource")).toBe(true);
  });
});

describe("the reset of the demo data", () => {
  it("throws every change away when the admin resets it", async () => {
    const before = demo.peek(userId)!.generation;
    const admin = new Browser();
    expect((await admin.login("admin@example.com", PASSWORD)).status).toBe(303);
    const page = await admin.page("/admin");
    const run = await admin.post("/admin/demo/reset", { _csrf: page.csrf, id: userId });
    expect(run.status).toBe(303);
    const loc = run.headers.get("location")!;
    expect(new URL(loc, "http://localhost").searchParams.get("m")).toBe("demoreset");
    // A browser would follow the 303 (the flash comes from its ?m= parameter).
    const again = await admin.page(loc);
    expect(again.html).toContain("Demo data reset: the account has fresh sample data.");
    expect(demo.peek(userId)!.generation).toBe(before + 1);
    // Fresh sample data serves the same tools.
    const r = JSON.parse(textOf(await mcp.callTool({ name: "garmin_list_workouts", arguments: {} }))) as { activities: unknown[] };
    expect(r.activities.length).toBeGreaterThan(0);
  });

  it("resets itself every day at 04:00 (Swiss time), even if the server was asleep", async () => {
    // December in Switzerland is CET (UTC+1): 04:00 local is 03:00 UTC.
    const noon = new Date("2026-12-03T12:00:00Z");
    expect(nextDemoReset(noon, DEMO_TIME_ZONE, 4).toISOString()).toBe("2026-12-04T03:00:00.000Z");
    expect(lastDemoReset(noon, DEMO_TIME_ZONE, 4).toISOString()).toBe("2026-12-03T03:00:00.000Z");

    // A registry with its own clock: data generated before the daily boundary is replaced on the
    // next use (a timer that fired late cannot keep stale data alive).
    let t = Date.parse("2026-12-03T01:00:00Z"); // 02:00 local: before the boundary
    const reg = new DemoRegistry({ clock: () => new Date(t) });
    expect(reg.account("u1").generation).toBe(1);
    t = Date.parse("2026-12-03T04:00:00Z"); // 05:00 local: after the boundary
    expect(reg.account("u1").generation).toBe(2);
  });
});
