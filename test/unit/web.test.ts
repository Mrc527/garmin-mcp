/**
 * Web mode: accounts, the Garmin connection, admin, OAuth (as used by Claude custom connectors)
 * and the per-user MCP endpoint, exercised over real HTTP with the SDK's OAuth client. Garmin is
 * the in-process mock (test/helpers/mock-garmin.ts): nothing is ever sent to Garmin.
 *
 * The connection is a personal API key the user pastes (connect.garmin.com): the server
 * exchanges it for a bearer token, reads the profile, counts the activities of the last 30 days
 * as a test request, and saves the key encrypted. There is no OAuth against the user's Garmin.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { addDays, formatInZone, todayInZone } from "../../src/util/dates.js";
import { makeDemoData } from "../../src/demo/activity-data.js";
import { keyFingerprint } from "../../src/garmin/token.js";
import { buildUserConfig } from "../../src/web/accounts.js";
import { SecretBox } from "../../src/web/crypto.js";
import { createWebApp, type WebApp } from "../../src/web/server.js";
import { DEFAULT_SETTINGS, type GarminAccountSettings } from "../../src/web/store.js";
import { fakeJwt, fakeJwtExpiresAt, MOCK_DATA_DAYS, MOCK_KEY, MOCK_TIME_ZONE, MOCK_USERNAME, startMockGarmin, type MockGarmin } from "../helpers/mock-garmin.js";
import { Browser, connectMcp, connectGarmin, setBase, TestOAuthClient } from "../helpers/web-client.js";
import { messagesOf } from "../helpers/mcp-client.js";

/** A personal API key (invented test data; never accepted by the mock). */
const INVENTED_KEY = "a1b2c3d4e5f60718293a4b5c6d7e8f901234567890abcdef1234567890abcdef12";

/** A stored Garmin connection (invented test data; never connected for real). */
const garminSettings: GarminAccountSettings = {
  personalKey: INVENTED_KEY,
  keyFingerprint: keyFingerprint(INVENTED_KEY),
  username: "invented-runner",
  units: "metric",
  readOnly: false,
  connectedAt: 1_700_000_000_000,
};

const DAY = 86_400_000;
const SEARCH_PATH = "/activitylist-service/activities/search/activities";

let web: WebApp;
let server: Server;
let base = "";

let metadataServer: Server;
let metadataUrl = "";
let mock: MockGarmin;
const logs: string[] = [];

beforeAll(async () => {
  // Listen first so the public URL (OAuth issuer) contains the real port.
  server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  setBase(base);
  // The mock plays personal.connectapi.garmin.com; the server is pointed at it, never at Garmin.
  mock = await startMockGarmin();
  web = await createWebApp({
    publicUrl: new URL(base),
    host: "127.0.0.1",
    port: 0,
    dataDir: ":memory:",
    allowPrivateClientMetadata: true,
    // Never reach real Garmin from tests: the mock's host.
    operator: mock.env(),
    // Many Garmin calls in a minute: no call limits (web-limits tests check them).
    callLimits: { perMinute: 0, perUserPerDay: 0 },
    log: (m) => void logs.push(m),
  });
  server.on("request", web.app);

  metadataServer = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    const id = `${metadataUrl.replace(/\/oauth\/client\.json$/, "")}${req.url}`;
    const redirect_uris = ["https://claude.ai/api/mcp/auth_callback"];
    // Like ChatGPT's document: prefers private_key_jwt, also supports none.
    if (req.url === "/oauth/jwt-or-none.json") {
      res.end(JSON.stringify({ client_id: id, client_name: "Jwt Or None", redirect_uris, token_endpoint_auth_method: "private_key_jwt", token_endpoint_auth_methods_supported: ["none", "private_key_jwt"] }));
    } else if (req.url === "/oauth/jwt-only.json") {
      res.end(JSON.stringify({ client_id: id, client_name: "Jwt Only", redirect_uris, token_endpoint_auth_method: "private_key_jwt" }));
    } else {
      res.end(JSON.stringify({ client_id: metadataUrl, client_name: "Metadata Client", redirect_uris, token_endpoint_auth_method: "none" }));
    }
  });
  await new Promise<void>((r) => metadataServer.listen(0, "127.0.0.1", r));
  metadataUrl = `http://127.0.0.1:${(metadataServer.address() as AddressInfo).port}/oauth/client.json`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await new Promise<void>((r) => metadataServer.close(() => r()));
  await web.close();
  await mock.close();
});

/** The JSON text of a tool answer. */
const text = (res: unknown) => JSON.stringify((res as { content?: unknown }).content);
const json = (res: unknown) => JSON.parse((res as { content: { text: string }[] }).content[0]!.text) as Record<string, unknown>;

/**
 * Arguments of a workout list for a day no earlier call read: the services cache pages of
 * workouts for 30 minutes, so only another time window needs Garmin.
 */
let daysBack = 60;
const freshWindow = (limit: number) => {
  const day = new Date(Date.now() - ++daysBack * DAY).toISOString().slice(0, 10);
  return { from: day, to: day, limit };
};

/** Activities of the mock that started in the last 30 days (what the connect check counts). */
const recentWorkouts = () => {
  const today = todayInZone(MOCK_TIME_ZONE, new Date(Date.now()));
  const data = makeDemoData(addDays(today, -(MOCK_DATA_DAYS - 1)), today, MOCK_TIME_ZONE, Date.now());
  return data.activities.filter((a) => {
    const local = a.wire.startTimeLocal ?? a.wire.startTimeGMT;
    if (!local) return false;
    const ms = Date.parse(local);
    if (!Number.isFinite(ms)) return false;
    const date = formatInZone(new Date(ms), MOCK_TIME_ZONE).slice(0, 10);
    return date >= addDays(today, -30) && date <= today;
  }).length;
};

/** How many times the mock's data endpoints were asked for the activity search. */
const searchCalls = () => mock.requests.filter((r) => r.path === SEARCH_PATH).length;

const PASSWORD = "correct horse battery";

describe("discovery", () => {
  it("returns 401 with resource metadata for unauthenticated MCP requests", async () => {
    const res = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(`resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`);
  });

  it("publishes protected resource and authorization server metadata", async () => {
    const prm = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
    expect(prm).toMatchObject({ resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: ["garmin"], resource_name: "Garmin workouts and health data" });
    const root = (await (await fetch(`${base}/.well-known/oauth-protected-resource`)).json()) as { resource: string };
    expect(root.resource).toBe(`${base}/mcp`);
    const as = (await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json()) as { token_endpoint_auth_methods_supported: string[] };
    expect(as).toMatchObject({
      issuer: base,
      authorization_endpoint: `${base}/authorize`,
      token_endpoint: `${base}/token`,
      registration_endpoint: `${base}/register`,
      code_challenge_methods_supported: ["S256"],
      client_id_metadata_document_supported: true,
      scopes_supported: ["garmin"],
    });
    expect(as.token_endpoint_auth_methods_supported).toEqual(["none"]);
  });
});

describe("accounts and the Garmin connection", () => {
  const admin = new Browser();
  const adminId = () => web.ctx.store.getUserByEmail("admin@example.com")!.id;

  it("makes the first account the administrator", async () => {
    const res = await admin.signup("Admin@Example.com", PASSWORD);
    expect(res.status).toBe(303);
    // New servers ask for approval; these tests use open sign-up (see web-access-requests.test.ts).
    expect(web.ctx.store.getSettings().registration).toBe("approval");
    web.ctx.store.saveSettings({ ...web.ctx.store.getSettings(), registration: "open" });
    expect(res.headers.get("location")).toBe("/account?m=welcome");
    const { html } = await admin.page("/account");
    expect(html).toContain("admin@example.com");
    expect(html).toContain(`${base}/mcp`);
    expect(html).toContain("Connect your Garmin account below to get started.");
    // The connect form: the personal API key (a password field, never prefilled) and the settings.
    expect(html).toContain('<form method="post" action="/account/garmin/connect">');
    expect(html).toContain('<input id="garmin-key" name="apiKey" type="password" autocomplete="off" spellcheck="false" required placeholder="Paste your key">');
    expect(html).not.toContain(`value="${MOCK_KEY}"`);
    // The time zone goes into a select (the browser's zone is chosen by the page script).
    expect(html).toContain('<select id="timeZone-connect" name="timeZone" data-browser-tz>');
    // The page's own time: the key is personal to the user, so nothing points to another site.
    expect(html).toContain("your Garmin password never comes here");
    const adminPage = await admin.page("/admin");
    expect(adminPage.res.status).toBe(200);
    expect(adminPage.html).toContain("Administration");
  });

  it("keeps the form and its redirect to same-site targets in the CSP", async () => {
    // The connect form posts to this site; the personal API key is sent to Garmin by the server,
    // never by the browser. So no other origin may be allowed anywhere.
    for (const path of ["/account", "/account/security"]) {
      const res = await admin.fetch(path);
      expect(res.headers.get("content-security-policy"), path).toMatch(/form-action 'self'$/);
    }
  });

  it("rejects forms without a valid CSRF token", async () => {
    const requests = mock.requests.length;
    const res = await admin.post("/account/garmin/connect", { _csrf: "wrong" });
    expect(res.status).toBe(400);
    expect(mock.requests.length).toBe(requests);
    expect(web.ctx.store.getGarminSettings(adminId())).toBeUndefined();
  });

  it("requires sign-in for account pages and blocks non-admins from /admin", async () => {
    const anon = new Browser();
    const res = await anon.fetch("/account");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/login?next=%2Faccount");
    const security = await anon.fetch("/account/security");
    expect(security.status).toBe(303);
    expect(security.headers.get("location")).toBe("/login?next=%2Faccount%2Fsecurity");
    const user = new Browser();
    expect((await user.signup("user@example.com", PASSWORD)).status).toBe(303);
    expect((await user.fetch("/admin")).status).toBe(403);
  });

  it("rejects wrong passwords and duplicate accounts", async () => {
    const b = new Browser();
    expect((await b.login("user@example.com", "wrong password!!")).status).toBe(401);
    expect((await b.signup("user@example.com", PASSWORD)).status).toBe(400);
    expect((await b.login("user@example.com", PASSWORD)).status).toBe(303);
  });

  it("connects Garmin: one key paste, one token exchange, one test request", async () => {
    const exchanges = mock.tokenExchanges;
    const searches = searchCalls();
    // The user unchecks the read-only box (it starts checked) and names their time zone.
    const run = await connectGarmin(admin, { readOnly: false, timeZone: "Europe/Zurich" });
    expect(run.res.status).toBe(303);
    expect(run.res.headers.get("location")).toBe("/account?m=connected");
    expect(mock.tokenExchanges - exchanges).toBe(1);
    expect(searchCalls() - searches).toBe(1);
    // The key went as "ApiKey", the data with the bearer token (never the other way round).
    const tokenReq = mock.requests[mock.requests.length - 1]!;
    expect(tokenReq.path).toBe(SEARCH_PATH);
    expect(mock.requests.filter((r) => r.path.endsWith("/token")).at(-1)!.authorization).toBe(`ApiKey ${MOCK_KEY}`);
    expect(tokenReq.authorization).toMatch(/^Bearer /);
    // Saved: the key (encrypted at rest), the profile name, the settings and the test request.
    const settings = web.ctx.store.getGarminSettings(adminId())!;
    expect(settings).toMatchObject({ username: MOCK_USERNAME, personalKey: MOCK_KEY, keyFingerprint: keyFingerprint(MOCK_KEY), units: "metric", readOnly: false, timeZone: "Europe/Zurich" });
    expect(settings.accessToken).toBeTruthy();
    expect(settings.accessTokenExpiresAt).toBeGreaterThan(Date.now());
    expect(settings.lastCheck).toMatchObject({ activities: recentWorkouts() });
    expect(settings.lastCheck!.error).toBeUndefined();
    expect(settings.lastCheck!.more).toBeUndefined();
    // Encrypted at rest.
    const row = web.ctx.store.db.prepare("SELECT service_enc FROM users WHERE id = ?").get(adminId()) as { service_enc: string };
    expect(row.service_enc.startsWith("v1:")).toBe(true);
    expect(row.service_enc).not.toContain(MOCK_KEY);
    expect(row.service_enc).not.toContain(settings.accessToken!);
    // The page shows what was saved (masked) without calling Garmin.
    const before = mock.requests.length;
    const page = await admin.page("/account?m=connected");
    expect(mock.requests.length).toBe(before);
    expect(page.html).toContain("Garmin is connected. Your AI apps can use your Garmin data now.");
    expect(page.html).toContain(`<dt>Garmin profile</dt><dd>${MOCK_USERNAME}</dd>`);
    expect(page.html).toContain(`<code>${MOCK_KEY.slice(0, 4)}…${MOCK_KEY.slice(-4)}</code>`);
    expect(page.html).not.toContain(MOCK_KEY);
    expect(page.html).not.toContain(settings.accessToken!);
    expect(page.html).toMatch(new RegExp(`Activities in the last 30 days</dt><dd>${recentWorkouts()} <span class="muted">\\(counted when you connected`));
    expect(page.html).toContain("Reconnect");
    expect(page.html).toContain("Remove Garmin connection");
    // No secret in the operator log.
    expect(logs.join("\n")).not.toContain(MOCK_KEY);
    expect(logs.join("\n")).not.toContain(settings.accessToken!);
  });

  it("keeps the user's own time zone on a reconnect", async () => {
    const run = await connectGarmin(admin);
    expect(run.res.headers.get("location")).toBe("/account?m=connected");
    expect(web.ctx.store.getGarminSettings(adminId())).toMatchObject({ username: MOCK_USERNAME, timeZone: "Europe/Zurich", units: "metric" });
  });

  it("says so when Garmin does not accept the key, and saves nothing", async () => {
    const saved = web.ctx.store.getGarminSettings(adminId());
    const exchanges = mock.tokenExchanges;
    mock.denyKey = true;
    let res: Response;
    try {
      res = (await connectGarmin(admin)).res;
    } finally {
      mock.denyKey = false;
    }
    expect(res.status).toBe(400);
    expect(mock.tokenExchanges).toBe(exchanges);
    expect(web.ctx.store.getGarminSettings(adminId())).toEqual(saved);
    // The reason, without the key, on the page the form came back with.
    const page = await res.text();
    expect(page).toContain("Your Garmin key is no longer valid.");
    expect(page).toContain(`Connect Garmin again at ${base}/account.`);
    expect(page).not.toContain(MOCK_KEY);
    expect(logs.join("\n")).not.toContain(MOCK_KEY);
  });

  it("says so when the token service is busy, and saves nothing", async () => {
    const saved = web.ctx.store.getGarminSettings(adminId());
    mock.busy = true;
    let res: Response;
    try {
      res = (await connectGarmin(admin)).res;
    } finally {
      mock.busy = false;
    }
    expect(res.status).toBe(400);
    expect(web.ctx.store.getGarminSettings(adminId())).toEqual(saved);
    // The flash is escaped for HTML: the apostrophe comes out as &#39;.
    expect(await res.text()).toContain("Garmin&#39;s token service is busy right now. Try again later.");
  });

  it("saves the connection when Garmin refuses the test request, and says why", async () => {
    mock.refuseTokens = true;
    const run = await connectGarmin(admin);
    expect(run.res.headers.get("location")).toBe("/account?m=checkfailed");
    const settings = web.ctx.store.getGarminSettings(adminId())!;
    expect(settings.lastCheck?.error).toBeTruthy();
    expect(settings.lastCheck?.activities).toBeUndefined();
    const { html } = await admin.page("/account?m=checkfailed");
    expect(html).toContain("Garmin is connected and saved, but the test request failed.");
    expect(html).toContain("The test request when you connected failed:");
    mock.refuseTokens = false;
    // Connect again: the check works this time.
    expect((await connectGarmin(admin)).res.headers.get("location")).toBe("/account?m=connected");
    expect(web.ctx.store.getGarminSettings(adminId())!.lastCheck!.error).toBeUndefined();
  });

  it("saves units, read-only and time zone without calling Garmin", async () => {
    const { store } = web.ctx;
    const before = store.getGarminSettings(adminId())!;
    const requests = mock.requests.length;
    const { csrf, html } = await admin.page("/account");
    expect(html).toContain('<select id="timeZone-saved" name="timeZone" >');
    expect(html).toContain('<option value="Pacific/Kiritimati" >Pacific/Kiritimati</option>');
    const saved = await admin.post("/account/garmin/settings", { _csrf: csrf, units: "imperial", readOnly: "on", timeZone: "Pacific/Kiritimati" });
    expect(saved.status).toBe(303);
    expect(saved.headers.get("location")).toBe("/account?m=saved");
    expect(store.getGarminSettings(adminId())).toEqual({ ...before, units: "imperial", readOnly: true, timeZone: "Pacific/Kiritimati" });
    // An unknown zone is refused and nothing changes; units other than metric/imperial are ignored.
    const bad = await admin.post("/account/garmin/settings", { _csrf: csrf, units: "auto", timeZone: "Mars/Olympus" });
    expect(bad.status).toBe(400);
    expect(await bad.text()).toContain("Unknown time zone.");
    await admin.post("/account/garmin/settings", { _csrf: csrf, units: "auto", timeZone: "Europe/Zurich" });
    expect(store.getGarminSettings(adminId())).toMatchObject({ units: "imperial", readOnly: false, timeZone: "Europe/Zurich" });
    await admin.post("/account/garmin/settings", { _csrf: csrf, units: "metric" });
    expect(mock.requests.length).toBe(requests);
  });

  it("keeps a fresh stored token, and marks a connection whose key no longer works", async () => {
    const { store } = web.ctx;
    const id = adminId();
    const current = store.getGarminSettings(id)!;
    // The key expired at Garmin: the mark and the page say the user must paste a new one.
    store.setGarminNeedsReconnect(id, true);
    const { csrf, html } = await admin.page("/account");
    expect(html).toContain("Garmin no longer accepts your saved key");
    expect(html).toContain("Connect Garmin again");
    // A settings change keeps the mark.
    await admin.post("/account/garmin/settings", { _csrf: csrf, units: "metric" });
    expect(store.getUser(id)!.garminNeedsReconnect).toBe(true);
    // An exchange that worked (a fresh token for the stored key) clears the mark, without
    // rebuilding the services.
    const updatedAt = store.getUser(id)!.serviceUpdatedAt;
    expect(store.saveGarminToken(id, { accessToken: "at-new", keyFingerprint: current.keyFingerprint }, current.connectedAt)).toBe(true);
    expect(store.getUser(id)).toMatchObject({ serviceUpdatedAt: updatedAt, garminNeedsReconnect: false });
    expect(store.getGarminSettings(id)).toMatchObject({ accessToken: "at-new", username: MOCK_USERNAME });
    // A token issued for another key is never saved.
    expect(store.saveGarminToken(id, { accessToken: "at-other", keyFingerprint: keyFingerprint("another-invented-key-0123456789") }, current.connectedAt)).toBe(false);
    // Tokens of an older connection are not saved over a newer one.
    expect(store.saveGarminToken(id, { accessToken: "at-old", keyFingerprint: current.keyFingerprint }, 1)).toBe(false);
    expect(store.getGarminSettings(id)!.accessToken).toBe("at-new");
  });

  it("removes the connection without calling Garmin (the key only works on connect.garmin.com)", async () => {
    // A fresh connection (the last test replaced the token with an invented one).
    expect((await connectGarmin(admin)).res.headers.get("location")).toBe("/account?m=connected");
    const requests = mock.requests.length;
    const { csrf } = await admin.page("/account");
    const res = await admin.post("/account/garmin/remove", { _csrf: csrf });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/account?m=removed");
    expect(mock.requests.length).toBe(requests);
    expect(web.ctx.store.getUser(adminId())!.hasGarmin).toBe(false);
    expect((await admin.page("/account?m=removed")).html).toContain("Your Garmin connection was removed.");
  });

  it("stores the connection encrypted and only shows the key masked", async () => {
    const id = adminId();
    web.ctx.store.saveGarminSettings(id, { ...garminSettings, accessToken: "at-secret-invented-value" });
    const row = web.ctx.store.db.prepare("SELECT service_enc FROM users WHERE email = 'admin@example.com'").get() as { service_enc: string };
    expect(row.service_enc.startsWith("v1:")).toBe(true);
    expect(row.service_enc).not.toContain(INVENTED_KEY);
    expect(row.service_enc).not.toContain("at-secret-invented-value");
    expect(row.service_enc).not.toContain("invented-runner");
    expect(web.ctx.store.getGarminSettings(id)).toMatchObject({ username: "invented-runner", personalKey: INVENTED_KEY });
    const { html } = await admin.page("/account");
    expect(html).not.toContain(INVENTED_KEY);
    expect(html).not.toContain("at-secret-invented-value");
    expect(html).toContain("invented-runner");
    expect(html).toContain(`<code>${INVENTED_KEY.slice(0, 4)}…${INVENTED_KEY.slice(-4)}</code>`);
    // Without a test call on record, the count is unknown (the page never asks Garmin).
    expect(html).toContain('<dt>Activities in the last 30 days</dt><dd><span class="muted">unknown</span></dd>');
    web.ctx.store.saveGarminSettings(id, undefined);
  });

  it("lets a second user connect too, with their own past of the same key", async () => {
    const other = new Browser();
    expect((await other.signup("other@example.com", PASSWORD)).status).toBe(303);
    expect((await connectGarmin(other, { timeZone: "Asia/Tokyo" })).res.headers.get("location")).toBe("/account?m=connected");
    const otherId = web.ctx.store.getUserByEmail("other@example.com")!.id;
    expect(web.ctx.store.getGarminSettings(otherId)).toMatchObject({ username: MOCK_USERNAME, timeZone: "Asia/Tokyo", personalKey: MOCK_KEY });
  });
});

describe("OAuth and MCP", () => {
  const userBrowser = new Browser();
  let oauth: TestOAuthClient;
  let client: Client;
  const userId = () => web.ctx.store.getUserByEmail("user@example.com")!.id;

  beforeAll(async () => {
    await userBrowser.login("user@example.com", PASSWORD);
  });

  it("connects like Claude: registration, consent, token, MCP", async () => {
    oauth = new TestOAuthClient(userBrowser);
    client = await connectMcp(oauth);
    expect(oauth.info?.client_id).toBeTruthy();
    expect(oauth.savedTokens?.access_token).toMatch(/^gm_at_/);
    expect(oauth.savedTokens?.refresh_token).toMatch(/^gm_rt_/);
    // No Garmin connection yet: the full (stable) tool list is offered, every call explains the setup.
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).toContain("garmin_account_info");
    expect(tools).toContain("garmin_export_workout_fit");
    const info = await client.callTool({ name: "garmin_account_info", arguments: {} });
    expect(info.isError).toBe(true);
    expect(text(info)).toContain(`Connect your Garmin account first at ${base}/account`);
    expect(text(info)).toContain("not connected yet");
  });

  it("connects Garmin from the consent page and comes back to it", async () => {
    const o = new TestOAuthClient(userBrowser);
    // Start an authorization by hand to stop on the consent page.
    const authorize = `${base}/authorize?${new URLSearchParams({
      client_id: (await (await fetch(`${base}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(o.clientMetadata) })).json() as { client_id: string }).client_id,
      redirect_uri: o.redirectUrl,
      response_type: "code",
      code_challenge: "x".repeat(43),
      code_challenge_method: "S256",
      resource: `${base}/mcp`,
    })}`;
    const consentUrl = (await userBrowser.fetch(authorize)).headers.get("location")!;
    const consent = await userBrowser.page(consentUrl);
    const link = `/account?next=${encodeURIComponent(consentUrl)}`;
    expect(consent.html).toContain(`<a href="${link}">Connect it now</a>`);
    const run = await connectGarmin(userBrowser, { from: link, timeZone: "UTC" });
    expect(run.location?.pathname + run.location?.search).toBe(consentUrl);
    expect(web.ctx.store.getUser(userId())!.hasGarmin).toBe(true);
    expect((await userBrowser.page(consentUrl)).html).not.toContain("Connect it now");
  });

  it("uses the user's own Garmin connection once it is saved", async () => {
    const tools = (await client.listTools()).tools.map((t) => t.name);
    // The user connected with the form's default (read-only): the export tool is hidden.
    expect(tools).toEqual(expect.arrayContaining(["garmin_account_info", "garmin_list_workouts", "garmin_sleep"]));
    expect(tools).not.toContain("garmin_export_workout_fit");
    const info = await client.callTool({ name: "garmin_account_info", arguments: {} });
    expect(info.isError, text(info)).toBeFalsy();
    expect(json(info)).toMatchObject({ display_name: MOCK_USERNAME, connected: true, demo: false, units: "metric" });
    expect(web.ctx.store.recentActivity(userId())[0]).toMatchObject({ tool: "garmin_account_info", ok: true });
    const list = await client.callTool({ name: "garmin_list_workouts", arguments: { limit: 5 } });
    expect(list.isError, text(list)).toBeFalsy();
    expect(json(list).count).toBe(5);
  });

  it("serves 2026-07-28 requests with each token's own account, and refuses a bad token", async () => {
    const adminBrowser = new Browser();
    expect((await adminBrowser.login("admin@example.com", PASSWORD)).status).toBe(303);
    const adminOauth = new TestOAuthClient(adminBrowser);
    await (await connectMcp(adminOauth)).close();
    const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
    const call = (token: string) =>
      fetch(`${base}/mcp`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/call",
          "mcp-name": "garmin_account_info",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "garmin_account_info", arguments: {}, _meta: meta } }),
      });
    const resultOf = async (res: Response) => {
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/^application\/json/);
      return ((await res.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }).result;
    };
    // The user has a Garmin connection; the administrator has none.
    const mine = await resultOf(await call(oauth.savedTokens!.access_token));
    expect(mine.isError).toBeFalsy();
    expect(JSON.parse(mine.content[0]!.text)).toMatchObject({ display_name: MOCK_USERNAME, connected: true });
    const admins = await resultOf(await call(adminOauth.savedTokens!.access_token));
    expect(admins.isError).toBe(true);
    expect(admins.content[0]!.text).toContain("admin@example.com");
    expect(admins.content[0]!.text).not.toContain(MOCK_USERNAME);

    const bad = await call("not-a-token");
    expect(bad.status).toBe(401);
    expect(bad.headers.get("www-authenticate")).toContain(`resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`);

    // Browsers ask first: the headers 2026-07-28 requests carry must be allowed.
    const preflight = await fetch(`${base}/mcp`, { method: "OPTIONS", headers: { origin: "https://claude.ai", "access-control-allow-method": "POST", "access-control-request-method": "POST", "access-control-request-headers": "mcp-method, mcp-name" } });
    expect(preflight.status).toBe(204);
    for (const h of ["mcp-protocol-version", "mcp-method", "mcp-name", "authorization"]) expect(preflight.headers.get("access-control-allow-headers")).toContain(h);
  });

  it("accepts tool calls big enough for a 5 MB file, and refuses larger ones", async () => {
    const post = (bytes: number) =>
      fetch(`${base}/mcp`, {
        headers: { authorization: `Bearer ${oauth.savedTokens!.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
        method: "POST",
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: { padding: "x".repeat(bytes) } } }),
      });
    expect((await post(6 * 1024 * 1024)).status).toBe(200);
    expect((await post(9 * 1024 * 1024)).status).toBe(413);
  });

  it("serves /mcp through the SDK handler, and refuses oversized tool input, large batches and GET", async () => {
    const auth = { authorization: `Bearer ${oauth.savedTokens!.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" };
    const post = (body: unknown) => fetch(`${base}/mcp`, { method: "POST", headers: auth, body: JSON.stringify(body) });
    const list = await post({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(list.status).toBe(200);
    expect(list.headers.get("content-type")).toBe("text/event-stream");
    expect(list.headers.get("access-control-allow-origin")).toBe("*");
    const [answer] = (await messagesOf(list)) as Array<{ id: number; result: { tools: Array<{ name: string }> } }>;
    expect(answer!.id).toBe(1);
    expect(answer!.result.tools.map((t) => t.name)).toContain("garmin_account_info");

    const oversized = await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "garmin_list_workouts", arguments: { sports: Array(10_001).fill("x") } } });
    expect(await messagesOf(oversized)).toEqual([expect.objectContaining({ id: 2, result: expect.objectContaining({ isError: true, content: [expect.objectContaining({ text: expect.stringMatching(/maximum of 10000 elements/) })] }) })]);

    const batch = await post(Array.from({ length: 21 }, (_, i) => ({ jsonrpc: "2.0", id: i, method: "ping" })));
    expect(batch.status).toBe(400);

    // A body express.json does not parse is refused (mcp-transport.test.ts checks the SDK never reads it).
    const plain = await fetch(`${base}/mcp`, { method: "POST", headers: { ...auth, "content-type": "text/plain" }, body: "x".repeat(1024 * 1024) });
    expect(plain.status).toBe(415);

    for (const method of ["GET", "DELETE"]) {
      const res = await fetch(`${base}/mcp`, { method, headers: { authorization: auth.authorization, accept: "text/event-stream" } });
      expect(res.status, method).toBe(405);
      expect(res.headers.get("allow")).toBe("POST");
    }
  });

  it("hides the export tool when the user turns on read-only", async () => {
    const { csrf } = await userBrowser.page("/account");
    await userBrowser.post("/account/garmin/settings", { _csrf: csrf, units: "metric", readOnly: "on" });
    const tools = (await client.listTools()).tools.map((t) => t.name);
    expect(tools).toContain("garmin_list_workouts");
    expect(tools).not.toContain("garmin_export_workout_fit");
    const { csrf: c2 } = await userBrowser.page("/account");
    await userBrowser.post("/account/garmin/settings", { _csrf: c2, units: "metric" });
    expect((await client.listTools()).tools.map((t) => t.name)).toContain("garmin_export_workout_fit");
  });

  it("uses the user's own time zone for today's date", async () => {
    const zone = "Pacific/Kiritimati";
    const { csrf } = await userBrowser.page("/account");
    expect((await userBrowser.post("/account/garmin/settings", { _csrf: csrf, units: "metric", timeZone: zone })).headers.get("location")).toBe("/account?m=saved");
    const info = json(await client.callTool({ name: "garmin_account_info", arguments: {} }));
    expect(info).toMatchObject({ time_zone: zone, today: todayInZone(zone) });
    // The user's key and settings, the operator's host override; the real Garmin hosts only when unset.
    const server = { ...DEFAULT_SETTINGS, defaultTimeZone: "Europe/Zurich" };
    expect(buildUserConfig({ ...garminSettings, timeZone: zone }, server, {}).timeZone).toBe(zone);
    expect(buildUserConfig(garminSettings, server, {}).timeZone).toBe("Europe/Zurich");
    const config = buildUserConfig(garminSettings, server, mock.env());
    expect(config.garmin.personalKey).toBe(INVENTED_KEY);
    expect(config.garmin.endpoints.apiUrl).toBe(mock.url);
    expect(config.secrets).toEqual(expect.arrayContaining([INVENTED_KEY]));
  });

  it("re-exchanges an expired token from the stored key, without rebuilding the services", async () => {
    const id = userId();
    const before = web.ctx.store.getGarminSettings(id)!;
    const updatedAt = web.ctx.store.getUser(id)!.serviceUpdatedAt;
    // The stored token is already expired (the key is still valid): the next call exchanges it once.
    const expired = fakeJwt({ ttlS: -3600 });
    expect(web.ctx.store.saveGarminToken(id, { accessToken: expired, accessTokenExpiresAt: fakeJwtExpiresAt(expired)!, keyFingerprint: keyFingerprint(MOCK_KEY) }, before.connectedAt)).toBe(true);
    await web.ctx.pool.invalidate(id);
    const exchanges = mock.tokenExchanges;
    const list = await client.callTool({ name: "garmin_list_workouts", arguments: freshWindow(3) });
    expect(list.isError, text(list)).toBeFalsy();
    expect(mock.tokenExchanges - exchanges).toBe(1);
    const after = web.ctx.store.getGarminSettings(id)!;
    // The fresh token is kept, the connection (and its running services) is not.
    expect(after.accessToken).not.toBe(expired);
    expect(after.connectedAt).toBe(before.connectedAt);
    expect(web.ctx.store.getUser(id)!.serviceUpdatedAt).toBe(updatedAt);
    // The next call needs no new exchange.
    expect((await client.callTool({ name: "garmin_list_workouts", arguments: freshWindow(4) })).isError).toBeFalsy();
    expect(mock.tokenExchanges - exchanges).toBe(1);
  });

  it("asks the user to connect again when Garmin no longer accepts the stored key", async () => {
    const id = userId();
    // The token is refused, and the key is refused too: the connection is over.
    mock.refuseTokens = true;
    mock.denyKey = true;
    let failed;
    try {
      failed = await client.callTool({ name: "garmin_list_workouts", arguments: freshWindow(6) });
    } finally {
      mock.refuseTokens = false;
      mock.denyKey = false;
    }
    expect(failed.isError).toBe(true);
    // The call that finds the dead key already says where to paste a new one.
    expect(text(failed)).toContain("Your Garmin key is no longer valid");
    expect(text(failed)).toContain(`Connect Garmin again at ${base}/account.`);
    expect(web.ctx.store.getUser(id)!.garminNeedsReconnect).toBe(true);
    // Tool calls are not blocked by the mark: during the cool-down they fail at once, without a request.
    const requests = mock.requests.length;
    const info = await client.callTool({ name: "garmin_list_workouts", arguments: freshWindow(7) });
    expect(info.isError).toBe(true);
    expect(text(info)).toContain(`Connect Garmin again at ${base}/account.`);
    expect(mock.requests.length).toBe(requests);
    // The account page says so, and pasting a key again fixes it.
    const { html } = await userBrowser.page("/account");
    expect(html).toContain("Garmin no longer accepts your saved key");
    expect((await connectGarmin(userBrowser)).res.headers.get("location")).toBe("/account?m=connected");
    expect(web.ctx.store.getUser(id)!.garminNeedsReconnect).toBe(false);
    expect((await client.callTool({ name: "garmin_list_workouts", arguments: freshWindow(8) })).isError).toBeFalsy();
  });

  it("refreshes expired access tokens and rotates the refresh token", async () => {
    const before = oauth.savedTokens!;
    web.ctx.store.db.prepare("UPDATE oauth_tokens SET expires_at = 0 WHERE kind = 'access'").run();
    const tools = await client.listTools();
    expect(tools.tools.length).toBeGreaterThan(0);
    expect(oauth.savedTokens!.access_token).not.toBe(before.access_token);
    expect(oauth.savedTokens!.refresh_token).not.toBe(before.refresh_token);

    // A retry with the previous refresh token right after rotation is tolerated (timeouts)...
    const retry = await fetch(`${base}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: before.refresh_token!, client_id: oauth.info!.client_id }),
    });
    expect(retry.status).toBe(200);
    // ...but only once: any further reuse revokes the whole grant.
    const replay = await fetch(`${base}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: before.refresh_token!, client_id: oauth.info!.client_id }),
    });
    expect(replay.status).toBe(400);
    expect(((await replay.json()) as { error: string }).error).toBe("invalid_grant");
    const after = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${oauth.savedTokens!.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(after.status).toBe(401);
  });

  it("lets users see and revoke connected apps", async () => {
    const o = new TestOAuthClient(userBrowser);
    const c = await connectMcp(o);
    const { html, csrf } = await userBrowser.page("/account/connections");
    expect(html).toContain("Claude");
    const family = html.match(/name="family" value="([^"]+)"/)![1]!;
    await userBrowser.post("/account/connections/revoke", { _csrf: csrf, family });
    await expect(c.listTools()).rejects.toThrow();
  });

  it("returns access_denied when the user denies", async () => {
    const o = new TestOAuthClient(userBrowser, "deny");
    await expect(connectMcp(o)).rejects.toThrow();
    expect(o.authCode).toBeUndefined();
  });

  it("supports client ID metadata documents", async () => {
    const verifier = "a".repeat(64);
    const challenge = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))).toString("base64url");
    const authorize = new URL(`${base}/authorize`);
    authorize.search = new URLSearchParams({
      client_id: metadataUrl,
      redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      response_type: "code",
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "xyz",
      resource: `${base}/mcp`,
    }).toString();
    const res = await userBrowser.fetch(authorize.href);
    expect(res.status).toBe(302);
    const consent = await userBrowser.page(res.headers.get("location")!);
    expect(consent.html).toContain("Metadata Client");
    const request = consent.html.match(/name="request" value="([^"]+)"/)![1]!;
    const done = await userBrowser.post("/oauth/consent", { _csrf: consent.csrf, request, decision: "allow" });
    const code = new URL(done.headers.get("location")!).searchParams.get("code")!;
    const token = await fetch(`${base}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: metadataUrl, redirect_uri: "https://claude.ai/api/mcp/auth_callback", resource: `${base}/mcp` }),
    });
    expect(token.status).toBe(200);
    const body = (await token.json()) as { access_token: string };
    expect(body.access_token).toMatch(/^gm_at_/);
    // Codes are single use.
    const again = await fetch(`${base}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, client_id: metadataUrl }),
    });
    expect(again.status).toBe(400);
  });

  it("accepts metadata documents that also support public sign-in, and only those", async () => {
    const authorizeAs = (clientId: string) =>
      userBrowser.fetch(
        `${base}/authorize?${new URLSearchParams({
          client_id: clientId,
          redirect_uri: "https://claude.ai/api/mcp/auth_callback",
          response_type: "code",
          code_challenge: "x".repeat(43),
          code_challenge_method: "S256",
          resource: `${base}/mcp`,
        })}`,
      );
    const ok = await authorizeAs(metadataUrl.replace("client.json", "jwt-or-none.json"));
    expect(ok.status).toBe(302);
    expect((await userBrowser.page(ok.headers.get("location")!)).html).toContain("Jwt Or None");
    const refused = await authorizeAs(metadataUrl.replace("client.json", "jwt-only.json"));
    expect(refused.status).toBe(400);
    expect(await refused.text()).toContain("Only public clients");
  });

  it("rejects authorizations for other resources", async () => {
    const bad = await fetch(`${base}/authorize?${new URLSearchParams({
      client_id: oauth.info!.client_id,
      redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      response_type: "code",
      code_challenge: "x".repeat(43),
      code_challenge_method: "S256",
      resource: "https://evil.example.com/mcp",
    })}`, { redirect: "manual" });
    expect(bad.status).toBe(302);
    expect(bad.headers.get("location")).toContain("error=invalid_target");
  });
});

describe("administration", () => {
  const admin = new Browser();
  beforeAll(async () => {
    await admin.login("admin@example.com", PASSWORD);
  });

  it("closes registration and issues single-use invite codes", async () => {
    let { csrf } = await admin.page("/admin");
    await admin.post("/admin/settings", { _csrf: csrf, registration: "invite", allowDynamicRegistration: "on", allowClientMetadataDocuments: "on", defaultTimeZone: "UTC", accessTokenTtlMinutes: "60", refreshTokenTtlDays: "60", sessionTtlDays: "14" });
    expect(web.ctx.store.getSettings().registration).toBe("invite");
    const visitor = new Browser();
    expect((await visitor.signup("new@example.com", PASSWORD)).status).toBe(400);
    ({ csrf } = await admin.page("/admin"));
    const created = await (await admin.post("/admin/invites", { _csrf: csrf, note: "for new", days: "7" })).text();
    const code = created.match(/<code id="secret">([^<]+)<\/code>/)![1]!;
    expect((await visitor.signup("new@example.com", PASSWORD, { invite: code })).status).toBe(303);
    const other = new Browser();
    expect((await other.signup("third@example.com", PASSWORD, { invite: code })).status).toBe(400);

    ({ csrf } = await admin.page("/admin"));
    await admin.post("/admin/settings", { _csrf: csrf, registration: "closed", allowDynamicRegistration: "on", defaultTimeZone: "UTC", accessTokenTtlMinutes: "60", refreshTokenTtlDays: "60", sessionTtlDays: "14" });
    expect((await new Browser().fetch("/signup")).status).toBe(403);
  });

  it("restricts which apps may connect", async () => {
    const { csrf } = await admin.page("/admin");
    await admin.post("/admin/settings", { _csrf: csrf, registration: "closed", allowDynamicRegistration: "on", allowedRedirectHosts: "example.org", defaultTimeZone: "UTC", accessTokenTtlMinutes: "60", refreshTokenTtlDays: "60", sessionTtlDays: "14" });
    const reg = await fetch(`${base}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "x", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], token_endpoint_auth_method: "none" }),
    });
    expect(reg.status).toBe(400);
    const ok = await fetch(`${base}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "y", redirect_uris: ["https://app.example.org/cb"], token_endpoint_auth_method: "none" }),
    });
    expect(ok.status).toBe(201);
  });

  it("shows the Garmin card: personal keys, the servers, the limits", async () => {
    const { html } = await admin.page("/admin");
    expect(html).toContain('<h2>Garmin API <span class="badge ok">Personal API</span></h2>');
    expect(html).toContain("Each user connects with their own personal API key");
    // The operator's host override (the mock) is shown as a custom server for tests.
    expect(html).toContain("custom servers for tests");
    // No operator limits here: the setup above disabled them.
    expect(html).toContain("No limit per minute");
    expect(html).toContain("No daily limit per user");
    // The page holds no credential to leak.
    expect(html).not.toContain(MOCK_KEY);
  });

  it("shows the Garmin state of each user and counts the connected ones", async () => {
    const user = web.ctx.store.getUserByEmail("user@example.com")!;
    expect(user.hasGarmin).toBe(true);
    const connected = web.ctx.store.listUsers().filter((u) => u.hasGarmin && !u.garminNeedsReconnect && !u.demo).length;
    expect(connected).toBe(2);
    let { html } = await admin.page("/admin");
    expect(html).toContain(`(${connected} with Garmin connected)`);
    expect(html).toContain("<th>Garmin</th>");
    expect(html).toMatch(/user@example\.com[\s\S]*?<span class="badge ok">connected<\/span>/);
    expect(html).toMatch(/admin@example\.com[\s\S]*?<span class="badge warn">not connected<\/span>/);
    web.ctx.store.setGarminNeedsReconnect(user.id, true);
    ({ html } = await admin.page("/admin"));
    expect(html).toContain(`(${connected - 1} with Garmin connected)`);
    expect(html).toMatch(/user@example\.com[\s\S]*?<span class="badge bad">needs reconnect<\/span>/);
    web.ctx.store.setGarminNeedsReconnect(user.id, false);
    // A connection that cannot be decrypted (the master key changed) cannot be used: it is not
    // counted and needs a new connection.
    const { hashPassword } = await import("../../src/web/crypto.js");
    const locked = web.ctx.store.createUser("key-changed@example.com", await hashPassword(PASSWORD), false);
    const otherKey = new SecretBox(randomBytes(32));
    web.ctx.store.db.prepare("UPDATE users SET service_enc = ?, service_updated_at = 1 WHERE id = ?").run(otherKey.seal(JSON.stringify(garminSettings), locked.id), locked.id);
    expect(web.ctx.store.getUser(locked.id)!.hasGarmin).toBe(true);
    expect(web.ctx.store.unreadableGarminUserIds()).toEqual(new Set([locked.id]));
    ({ html } = await admin.page("/admin"));
    expect(html).toContain(`(${connected} with Garmin connected)`);
    expect(html).toMatch(/key-changed@example\.com[\s\S]*?<span class="badge bad">needs reconnect<\/span>/);
    web.ctx.store.deleteUser(locked.id);
  });

  it("runs the public setup self-test", async () => {
    const { csrf } = await admin.page("/admin");
    const html = await (await admin.post("/admin/selftest", { _csrf: csrf })).text();
    expect(html).toContain("MCP endpoint answers 401 with discovery header");
    expect(html).toContain("/.well-known/oauth-authorization-server");
    // The Garmin servers here are the mock: shown as custom servers for tests, never contacted.
    expect(html).toContain("Garmin servers");
    expect(html).toContain("custom servers for tests");
  });

  it("deletes a user with a connection, without calling Garmin", async () => {
    const other = web.ctx.store.getUserByEmail("other@example.com")!;
    expect(other.hasGarmin).toBe(true);
    const requests = mock.requests.length;
    const { csrf } = await admin.page("/admin");
    expect((await admin.post("/admin/users/action", { _csrf: csrf, id: other.id, action: "delete" })).headers.get("location")).toBe("/admin?m=user");
    expect(web.ctx.store.getUser(other.id)).toBeUndefined();
    // The personal API has no deauthorize: the key only works on connect.garmin.com, where the
    // user can delete it. Nothing is sent.
    expect(mock.requests.length).toBe(requests);
  });

  it("shows when each user registered, before the last sign-in", async () => {
    const user = web.ctx.store.getUserByEmail("user@example.com")!;
    const setDates = web.ctx.store.db.prepare("UPDATE users SET created_at = ?, last_login_at = ? WHERE id = ?");
    setDates.run(Date.UTC(2024, 2, 5, 6, 7), Date.UTC(2025, 3, 8, 9, 10), user.id);
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2025, 3, 29, 9, 10));
    try {
      const { html } = await admin.page("/admin");
      const table = html.slice(html.indexOf("<h2>Users</h2>")).split("</table>")[0]!;
      expect(table).toMatch(/<th>Registered<\/th><th>Last sign-in<\/th>/);
      const row = table.split("</tr>").find((r) => r.includes("<td>user@example.com"))!;
      const cell = (iso: string, exact: string, text: string) => `<td><time class="date" datetime="${iso}" title="${exact}" tabindex="0">${text}</time></td>`;
      expect(row.replace(/<\/td>\s+<td>/g, "</td><td>")).toContain(
        cell("2024-03-05T06:07:00.000Z", "2024-03-05 06:07 UTC", "1 year ago") + cell("2025-04-08T09:10:00.000Z", "2025-04-08 09:10 UTC", "3 weeks ago"),
      );
    } finally {
      clock.mockRestore();
      setDates.run(user.createdAt, user.lastLoginAt ?? null, user.id);
    }
  });

  it("disables users, which revokes their sessions and tokens", async () => {
    const victim = new Browser();
    await victim.login("user@example.com", PASSWORD);
    const user = web.ctx.store.getUserByEmail("user@example.com")!;
    const { csrf } = await admin.page("/admin");
    await admin.post("/admin/users/action", { _csrf: csrf, id: user.id, action: "disable" });
    expect(web.ctx.store.getUser(user.id)!.disabled).toBe(true);
    expect((await victim.fetch("/account")).status).toBe(303);
    const login = await new Browser().login("user@example.com", PASSWORD);
    expect(login.status).toBe(403);
    expect(await login.text()).toContain("This account is disabled.");
  });

  it("never lets the last administrator be removed", async () => {
    const adminUser = web.ctx.store.getUserByEmail("admin@example.com")!;
    const { csrf, html } = await admin.page("/account/security");
    expect(html).toContain("Delete account");
    const res = await admin.post("/account/delete", { _csrf: csrf, confirm: "admin@example.com" });
    expect(res.status).toBe(400);
    expect(web.ctx.store.getUser(adminUser.id)).toBeTruthy();
  });

  it("sends security headers on pages", async () => {
    const res = await admin.fetch("/account");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(res.headers.get("set-cookie") ?? "").not.toMatch(/SameSite=None/);
  });
});

describe("account deletion by the user", () => {
  it("deletes the account and its key, without calling Garmin", async () => {
    web.ctx.store.saveSettings({ ...web.ctx.store.getSettings(), registration: "open", allowedRedirectHosts: [] });
    const b = new Browser();
    expect((await b.signup("leaving@example.com", PASSWORD)).status).toBe(303);
    expect((await connectGarmin(b)).res.headers.get("location")).toBe("/account?m=connected");
    const requests = mock.requests.length;
    const { csrf } = await b.page("/account/security");
    const res = await b.post("/account/delete", { _csrf: csrf, confirm: "leaving@example.com" });
    expect(res.headers.get("location")).toBe("/");
    expect(web.ctx.store.getUserByEmail("leaving@example.com")).toBeUndefined();
    // The key is deleted here; at Garmin it only stops working on connect.garmin.com.
    expect(mock.requests.length).toBe(requests);
  });
});

describe("client metadata SSRF protection", () => {
  it("classifies private addresses in every notation", async () => {
    const { isPrivateAddress } = await import("../../src/web/oauth.js");
    for (const ip of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.1.1", "::1", "::", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:a9fe:a9fe", "0:0:0:0:0:ffff:a9fe:a9fe", "64:ff9b::a9fe:a9fe", "2002:a9fe:a9fe::1", "fe80::1", "fd12::1", "::127.0.0.1", "not-an-ip"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ["160.79.104.10", "8.8.8.8", "2606:4700::1111", "::ffff:8.8.8.8"]) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
  });
});

describe("storage robustness", () => {
  it("asks users to connect again when the stored connection cannot be decrypted, instead of failing", async () => {
    web.ctx.store.saveSettings({ ...web.ctx.store.getSettings(), allowedRedirectHosts: [] });
    const { hashPassword } = await import("../../src/web/crypto.js");
    web.ctx.store.createUser("lock@example.com", await hashPassword(PASSWORD), false);
    const b = new Browser();
    expect((await b.login("lock@example.com", PASSWORD)).status).toBe(303);
    const user = web.ctx.store.getUserByEmail("lock@example.com")!;
    web.ctx.store.saveGarminSettings(user.id, garminSettings);
    // Simulate a changed master key: the stored ciphertext no longer opens.
    web.ctx.store.db.prepare("UPDATE users SET service_enc = 'v1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' WHERE id = ?").run(user.id);
    const page = await b.page("/account");
    expect(page.res.status).toBe(200);
    expect(page.html).toContain("cannot be read");
    expect(page.html).toContain('action="/account/garmin/connect"');
    const client = await connectMcp(new TestOAuthClient(b));
    const res = await client.callTool({ name: "garmin_account_info", arguments: {} });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("cannot be decrypted");
    expect(text(res)).toContain(`Connect Garmin again at ${base}/account`);
    await client.close();
  });

  it("stores only small, bounded data for dynamic registrations", async () => {
    const reg = await fetch(`${base}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "x".repeat(5_000), redirect_uris: ["https://app.example.org/cb"], token_endpoint_auth_method: "client_secret_post", extra_field: "y".repeat(2_000) }),
    });
    expect(reg.status).toBe(201);
    const huge = await fetch(`${base}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "x".repeat(50_000), redirect_uris: ["https://app.example.org/cb"] }),
    });
    expect(huge.status).toBe(413);
    const body = (await reg.json()) as { client_id: string; client_secret?: string };
    expect(body.client_secret).toBeUndefined();
    const row = web.ctx.store.db.prepare("SELECT length(data) AS n FROM oauth_clients WHERE client_id = ?").get(body.client_id) as { n: number };
    expect(row.n).toBeLessThan(2_000);
  });

  it("recognizes Anthropic's outbound ranges", async () => {
    const { isAnthropicAddress } = await import("../../src/web/routes-oauth.js");
    expect(isAnthropicAddress("160.79.104.10")).toBe(true);
    expect(isAnthropicAddress("::ffff:153.61.210.1")).toBe(true);
    expect(isAnthropicAddress("8.8.8.8")).toBe(false);
  });
});

describe("a server without a host override", () => {
  let bare: WebApp;
  let bareServer: Server;
  let bareBase = "";
  const bareLogs: string[] = [];

  beforeAll(async () => {
    bareServer = createServer();
    await new Promise<void>((r) => bareServer.listen(0, "127.0.0.1", r));
    bareBase = `http://127.0.0.1:${(bareServer.address() as AddressInfo).port}`;
    // No GARMIN_API_URL: users' requests would go to the real Garmin. The personal API needs no
    // operator credential, so the server is fully set up already.
    bare = await createWebApp({
      publicUrl: new URL(bareBase),
      host: "127.0.0.1",
      port: 0,
      dataDir: ":memory:",
      operator: {},
      log: (m) => void bareLogs.push(m),
    });
    bareServer.on("request", bare.app);
  });

  afterAll(async () => {
    await new Promise<void>((r) => bareServer.close(() => r()));
    await bare.close();
    setBase(base);
  });

  it("starts, and the account page offers the connect form with the personal key", async () => {
    expect(bareLogs.join("\n")).not.toContain("warning");
    setBase(bareBase);
    const admin = new Browser();
    expect((await admin.signup("admin@example.com", PASSWORD)).status).toBe(303);
    const { html, res } = await admin.page("/account");
    expect(html).toContain("Connect your Garmin account below to get started.");
    expect(html).toContain('<form method="post" action="/account/garmin/connect">');
    expect(html).toContain("your Garmin password never comes here");
    expect(res.headers.get("content-security-policy")).toMatch(/form-action 'self'$/);
  });
});
