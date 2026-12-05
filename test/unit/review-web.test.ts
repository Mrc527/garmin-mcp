/**
 * Review tests for rules of the web service that no other test guarded:
 * - the operator log never holds personal keys, tokens or e-mail addresses (DESIGN section 9),
 *   through "Connect Garmin" (a refused key, a busy token service, done), a re-exchange whose
 *   save to the store fails, and a key Garmin stops accepting;
 * - the administrator's forced read-only hides the one tool read-only can switch off (the file
 *   download) from every account (also demo accounts), where it is enforced: the MCP tool list;
 * - the outcome of "Connect Garmin" is explained on the page, and nothing a user typed ends up
 *   in a URL.
 *
 * Garmin is the in-process mock: nothing is ever sent to Garmin. Invented data only.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Client } from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { keyFingerprint } from "../../src/garmin/token.js";
import { en } from "../../src/web/i18n/en/index.js";
import { CATALOGS, type MessageKey } from "../../src/web/i18n/index.js";
import { createWebApp, type WebApp } from "../../src/web/server.js";
import { fakeJwt, fakeJwtExpiresAt, MOCK_KEY, startMockGarmin, type MockGarmin } from "../helpers/mock-garmin.js";
import { Browser, connectMcp, connectGarmin, setBase, TestOAuthClient } from "../helpers/web-client.js";

const PASSWORD = "correct horse battery";
/** These tests make many Garmin calls in a minute: no call limits. */
const NO_LIMITS = { perMinute: 0, perUserPerDay: 0 };

let web: WebApp;
let server: Server;
let mock: MockGarmin;
let base = "";
const logs: string[] = [];
const admin = new Browser();
const savedItalian = CATALOGS.it;

beforeAll(async () => {
  // Italian is a marked copy of English, with every {placeholder} outside the marks: a value
  // put into a message must then be marked itself (a catalog text) to count as translated.
  const marked: Partial<Record<MessageKey, string>> = {};
  for (const [key, text] of Object.entries(en)) {
    marked[key as MessageKey] = text.includes("<") ? `⟦${text}⟧` : text.split(/(\{\w+\})/).map((part) => (!part || /^\{\w+\}$/.test(part) ? part : `⟦${part}⟧`)).join("");
  }
  CATALOGS.it = marked;

  server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  setBase(base);
  mock = await startMockGarmin();
  web = await createWebApp({ publicUrl: new URL(base), host: "127.0.0.1", port: 0, dataDir: ":memory:", operator: mock.env(), callLimits: NO_LIMITS, log: (m) => void logs.push(m) });
  server.on("request", web.app);
  expect((await admin.signup("admin@example.com", PASSWORD)).status).toBe(303);
  web.ctx.store.saveSettings({ ...web.ctx.store.getSettings(), registration: "open" });
});

afterAll(async () => {
  CATALOGS.it = savedItalian;
  vi.restoreAllMocks();
  await new Promise<void>((r) => server.close(() => r()));
  await web.close();
  await mock.close();
});

type ToolResult = { isError?: boolean; content: Array<{ type: string; text?: string }> };

async function callTool(client: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  return (await client.callTool({ name, arguments: args })) as ToolResult;
}

/** A new web user, connected to Garmin and to MCP like Claude. */
async function connectedUser(email: string, opts: Parameters<typeof connectGarmin>[1] = {}): Promise<{ browser: Browser; client: Client; id: string }> {
  const browser = new Browser();
  expect((await browser.signup(email, PASSWORD)).status).toBe(303);
  expect((await connectGarmin(browser, opts)).res.headers.get("location")).toBe("/account?m=connected");
  const client = await connectMcp(new TestOAuthClient(browser));
  return { browser, client, id: web.ctx.store.getUserByEmail(email)!.id };
}

/**
 * A workout list query no earlier call used: one day further back each time. The services read
 * pages of 100 workouts and cache them for 2 minutes, so only another time window needs Garmin.
 */
let daysBack = 0;
const freshList = () => {
  const day = new Date(Date.now() - ++daysBack * 86_400_000).toISOString().slice(0, 10);
  return { from: day, to: day, limit: 1 };
};

describe("the forced read-only of the administrator", () => {
  it("hides the file download of every account, demo accounts too, and shows read_only", async () =>
    // The personal API is read-only: every tool is a read. Only the file download is one an
    // operator can still switch off, and the administrator's switch is what this test exercises.
    (async () => {
      // A user who chose read-only off: gets the download.
      const user = await connectedUser("reader@example.com", { readOnly: false });
      // A demo account (never connected: its setup server offers the same tools).
      const { csrf } = await admin.page("/admin");
      const created = await admin.post("/admin/demo", { _csrf: csrf, email: "reviewer@example.com" });
      const demoPassword = (await created.text()).match(/<code id="secret">([^<]+)<\/code>/)![1]!;
      const reviewer = new Browser();
      expect((await reviewer.login("reviewer@example.com", demoPassword)).status).toBe(303);
      const demo = await connectMcp(new TestOAuthClient(reviewer));

      const clients: Array<[string, Client]> = [
        ["user", user.client],
        ["demo", demo],
      ];
      for (const [who, client] of clients) {
        const tools = (await client.listTools()).tools;
        expect(tools.every((t) => t.annotations?.readOnlyHint === true), who).toBe(true);
        expect(tools.map((t) => t.name), who).toContain("garmin_export_workout_fit");
      }

      web.ctx.store.saveSettings({ ...web.ctx.store.getSettings(), forceReadOnly: true });
      try {
        for (const [who, client] of clients) {
          const tools = (await client.listTools()).tools;
          const names = tools.map((t) => t.name);
          expect(names, who).toContain("garmin_list_workouts");
          expect(names, who).not.toContain("garmin_export_workout_fit");
          expect(tools.every((t) => t.annotations?.readOnlyHint === true), who).toBe(true);
          const info = await callTool(client, "garmin_account_info");
          expect(info.isError, who).toBeFalsy();
          expect(JSON.parse(info.content[0]!.text!).read_only, who).toBe(true);
          // A hidden tool cannot be called either (an AI app may have cached the tool list): an
          // unknown tool is a protocol error (-32602).
          await expect(callTool(client, "garmin_export_workout_fit", { activity_id: 1 }), who).rejects.toThrow(/Tool garmin_export_workout_fit not found/);
        }
      } finally {
        web.ctx.store.saveSettings({ ...web.ctx.store.getSettings(), forceReadOnly: false });
      }
      for (const [who, client] of clients) expect((await client.listTools()).tools.map((t) => t.name), who).toContain("garmin_export_workout_fit");
      await user.client.close();
      await demo.close();
    })());
});

describe("the operator log", () => {
  it("never holds personal keys, tokens or e-mail addresses", async () => {
    const before = logs.length;
    const browser = new Browser();
    expect((await browser.signup("athlete@example.com", PASSWORD)).status).toBe(303);
    const id = web.ctx.store.getUserByEmail("athlete@example.com")!.id;
    const client = await connectMcp(new TestOAuthClient(browser));
    const secrets = new Set<string>([MOCK_KEY, "athlete@example.com", "admin@example.com"]);
    const rememberStored = () => {
      const s = web.ctx.store.getGarminSettings(id);
      if (s?.accessToken) secrets.add(s.accessToken);
    };
    /** Store an expired token for this connection and rebuild the services around it. */
    const expireStored = () => {
      const s = web.ctx.store.getGarminSettings(id)!;
      const expired = fakeJwt({ ttlS: -3600 });
      secrets.add(expired);
      expect(web.ctx.store.saveGarminToken(id, { accessToken: expired, accessTokenExpiresAt: fakeJwtExpiresAt(expired)!, keyFingerprint: s.keyFingerprint }, s.connectedAt)).toBe(true);
      void web.ctx.pool.invalidate(id);
    };

    // A tool call before the connection: the setup answer names the user's address.
    expect((await callTool(client, "garmin_account_info")).isError).toBe(true);

    // "Connect Garmin": a key Garmin refuses, a busy token service, then right.
    mock.denyKey = true;
    try {
      expect((await connectGarmin(browser)).res.status).toBe(400);
    } finally {
      mock.denyKey = false;
    }
    mock.busy = true;
    try {
      expect((await connectGarmin(browser)).res.status).toBe(400);
    } finally {
      mock.busy = false;
    }
    expect((await connectGarmin(browser)).res.headers.get("location")).toBe("/account?m=connected");
    rememberStored();

    // A stored token that expired: re-exchanged from the key, saved by the token sink.
    expireStored();
    expect((await callTool(client, "garmin_list_workouts", freshList())).isError).toBeFalsy();
    rememberStored();

    // The same, with a store that cannot save the new token: the call still works, the failure
    // is only logged.
    expireStored();
    const noSave = vi.spyOn(web.ctx.store, "saveGarminToken").mockImplementation(() => {
      throw new Error("database is locked");
    });
    try {
      expect((await callTool(client, "garmin_list_workouts", freshList())).isError).toBeFalsy();
      expect(noSave).toHaveBeenCalled();
    } finally {
      noSave.mockRestore();
    }
    expect(logs.join("\n")).toContain("Could not save the new Garmin token");

    // Garmin no longer accepts the key: the connection is marked for a new key, the call fails.
    mock.denyKey = true;
    expireStored();
    expect((await callTool(client, "garmin_list_workouts", freshList())).isError).toBe(true);
    expect(web.ctx.store.getUser(id)!.garminNeedsReconnect).toBe(true);
    // A second call while the key is refused fails at once, without another request to Garmin.
    const refused = mock.tokenExchanges;
    expect((await callTool(client, "garmin_list_workouts", freshList())).isError).toBe(true);
    expect(mock.tokenExchanges).toBe(refused);
    mock.denyKey = false;

    // Connect again (a new key would be pasted; the same key works here), with a store that
    // cannot mark the connection: the refusal is still reported, the mark is not written.
    expect((await connectGarmin(browser)).res.headers.get("location")).toBe("/account?m=connected");
    rememberStored();
    const unmarkable = vi.spyOn(web.ctx.store, "setGarminNeedsReconnect").mockImplementation(() => {
      throw new Error("database is locked");
    });
    try {
      mock.denyKey = true;
      expireStored();
      expect((await callTool(client, "garmin_list_workouts", freshList())).isError).toBe(true);
      expect(unmarkable).toHaveBeenCalled();
    } finally {
      mock.denyKey = false;
      unmarkable.mockRestore();
    }
    expect((await connectGarmin(browser)).res.headers.get("location")).toBe("/account?m=connected");

    // Remove (nothing is sent to Garmin with a stored key: the connection is dropped here).
    const { csrf } = await browser.page("/account");
    expect((await browser.post("/account/garmin/remove", { _csrf: csrf })).headers.get("location")).toBe("/account?m=removed");
    await client.close();

    const all = logs.slice(before).join("\n");
    // The flows above did log (else this test would check nothing).
    expect(all).toContain("The Garmin key of a user was not accepted while connecting");
    expect(all).toContain("A user saved a Garmin connection");
    expect(all).toContain("A user removed their Garmin connection");
    expect(all).toContain("Could not save the new Garmin token");
    expect(all).toContain("The Garmin key of a user no longer works");
    expect(all).toContain("Could not mark a Garmin connection for reconnect");
    expect(all).toMatch(/Tool garmin_account_info failed/);
    expect(all).toMatch(/Tool garmin_list_workouts failed/);
    for (const secret of [...secrets]) expect(all.includes(secret), `the log holds ${secret.slice(0, 6)}...`).toBe(false);
    // Bearer tokens are JWT-shaped.
    expect(all).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}/);
  });
});

describe("the outcome of Connect Garmin on a translated page", () => {
  /** The flash box of a page, with every marked (translated) text removed. */
  function untranslated(html: string): string {
    const box = html.match(/<div class="flash (?:ok|error|info)" role="status">([\s\S]*?)<\/div>/);
    expect(box, "the page shows a message").not.toBeNull();
    let text = box![1]!;
    for (let previous = ""; previous !== text; ) {
      previous = text;
      text = text.replace(/⟦[^⟦⟧]*⟧/g, " ");
    }
    return text.replace(/&[a-z#0-9]+;/gi, " ").replace(/[\s.,:;!?()]+/g, " ").trim();
  }

  it("is explained on the page, and no key ends up in a URL", async () => {
    const italian = new Browser();
    italian.jar.set("gm_lang", "it");
    expect((await italian.signup("italiano@example.com", PASSWORD)).status).toBe(303);
    const outcomes: string[] = [];

    // A key Garmin refuses: a 400 with the account page, the reason in the text the AI apps
    // get (English, like those errors), nothing in a URL.
    mock.denyKey = true;
    let run = await connectGarmin(italian);
    mock.denyKey = false;
    expect(run.res.status).toBe(400);
    expect(run.location).toBeUndefined();
    outcomes.push("400");
    // The 400 re-renders the account page with the reason in the flash box.
    const refusedPage = await run.res.text();
    expect(refusedPage).toContain('<html lang="it">');
    expect(refusedPage).toContain("Your Garmin key is no longer valid.");

    // A busy token service: a 400 with a neutral text.
    mock.busy = true;
    run = await connectGarmin(italian);
    mock.busy = false;
    expect(run.res.status).toBe(400);
    outcomes.push("400");
    expect(await run.res.text()).toContain("Garmin&#39;s token service is busy right now.");

    // The key works but the test request fails: a 303 with a short code, catalog texts explain.
    mock.refuseTokens = true;
    try {
      run = await connectGarmin(italian);
    } finally {
      mock.refuseTokens = false;
    }
    expect(run.res.status).toBe(303);
    expect(run.location!.pathname).toBe("/account");
    expect(run.location!.search).toBe("?m=checkfailed");
    outcomes.push("/account?m=checkfailed");
    const failedPage = (await italian.page("/account?m=checkfailed")).html;
    expect(failedPage).toContain('<html lang="it">');
    expect(untranslated(failedPage)).toBe("");
    expect(failedPage).toContain(`⟦${en["account.flash.checkFailed"]}⟧`);

    // Then the same, with a working token service.
    run = await connectGarmin(italian);
    expect(run.res.status).toBe(303);
    expect(run.location!.pathname).toBe("/account");
    expect(run.location!.search).toBe("?m=connected");
    outcomes.push("/account?m=connected");
    const okPage = (await italian.page("/account?m=connected")).html;
    expect(okPage).toContain('<html lang="it">');
    expect(untranslated(okPage)).toBe("");
    expect(okPage).toContain(`⟦${en["account.flash.connected"]}⟧`);
    expect(outcomes).toEqual(["400", "400", "/account?m=checkfailed", "/account?m=connected"]);
  });
});
