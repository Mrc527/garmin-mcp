/**
 * The "not open yet" reply to access requests (the waitlist switch in the server settings), and
 * the admin button that sends it to everyone already waiting. A fake sender records the e-mails.
 * Invented test data only.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { escapeHtml } from "../../src/util/text.js";
import { t } from "../../src/web/i18n/index.js";
import { CONTACT_EMAIL } from "../../src/web/operator.js";
import { RequestNotices, type NoticeMail, type NoticeSender } from "../../src/web/request-notices.js";
import { MAX_ACCESS_REQUESTS } from "../../src/web/routes-auth.js";
import { createWebApp, type WebApp, type WebOptions } from "../../src/web/server.js";
import { DEFAULT_SETTINGS } from "../../src/web/store.js";
import { Browser, setBase } from "../helpers/web-client.js";

const DAY = 86_400_000;
const PASSWORD = "correct horse battery";
const APP = "MCP for Garmin";
let web: WebApp;
let server: Server;
let base = "";
const admin = new Browser();
const logs: string[] = [];
const sent: NoticeMail[] = [];
/** Every send the fake sender was asked for, failed ones included. */
let attempts = 0;
/** What the next sends do: undefined sends, an error is thrown. */
let failWith: Error | ((mail: NoticeMail) => Error | undefined) | undefined;
/** While set, sends wait for it (a mail server that has not answered yet). */
let hold: Promise<void> | undefined;
const smtpError = (code: string, responseCode?: number, command?: string) =>
  Object.assign(new Error(code), { code, ...(responseCode ? { responseCode } : {}), ...(command ? { command } : {}) });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  setBase(base);
  web = await createWebApp({
    publicUrl: new URL(base),
    host: "127.0.0.1",
    port: 0,
    dataDir: ":memory:",
    operator: { GARMIN_API_URL: "http://127.0.0.1:1" },
    log: (m) => logs.push(m),
    sendNotice: async (mail) => {
      attempts++;
      if (hold) await hold;
      const error = typeof failWith === "function" ? failWith(mail) : failWith;
      if (error) throw error;
      sent.push(mail);
    },
    notifyFrom: "notify@example.com",
    // The e-mails to administrators wait an hour: only the waitlist e-mails go out in these tests.
    noticeTiming: { delayMs: 3_600_000, gapMs: 0, retryMs: [3_600_000], waitlistGapMs: 0 },
  });
  server.on("request", web.app);
  expect((await admin.signup("admin@example.com", PASSWORD)).status).toBe(303);
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await web.close();
});

afterEach(() => {
  failWith = undefined;
  hold = undefined;
  attempts = 0;
  sent.length = 0;
  store().rejectAllAccessRequests();
  store().saveSettings({ ...store().getSettings(), waitlistReply: false });
});

const store = () => web.ctx.store;
const setWaitlist = (on: boolean) => store().saveSettings({ ...store().getSettings(), waitlistReply: on });
/** An access request straight in the database (the sign-up form allows 5 per IP and day). */
const request = (email: string, lang = "en") => {
  const user = store().createUser(email, "x", false, { note: "please let me in, see https://example.org" });
  store().setLang(user.id, lang);
  return user;
};
const mailsTo = (email: string) => sent.filter((m) => m.to === email);
let admins = 0;
/** A signed-in administrator of its own: the button allows 5 presses per person and quarter hour. */
const newAdmin = () => {
  const user = store().createUser(`admin-${++admins}@example.com`, "x", true);
  const browser = new Browser();
  browser.jar.set("gm_session", store().createSession(user.id, 1).cookie);
  return browser;
};
const sendAll = async (as = newAdmin()) => {
  const { csrf } = await as.page("/admin");
  return as.post("/admin/requests/waitlist", { _csrf: csrf });
};
const BUTTON = 'action="/admin/requests/waitlist"';

/** Another web app on its own port (its own sign-up limits), signed in as its first administrator. */
async function withApp(options: Partial<WebOptions>, fn: (app: WebApp, boss: Browser) => Promise<void>): Promise<void> {
  const app = await createWebApp({ publicUrl: new URL(base), host: "127.0.0.1", port: 0, dataDir: ":memory:", operator: {}, log: () => {}, ...options });
  const http = createServer(app.app);
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  try {
    setBase(`http://127.0.0.1:${(http.address() as AddressInfo).port}`);
    const boss = new Browser();
    expect((await boss.signup("boss@example.com", PASSWORD)).status).toBe(303);
    await fn(app, boss);
  } finally {
    setBase(base);
    await new Promise<void>((r) => http.close(() => r()));
    await app.close();
  }
}

describe("the waitlist switch", () => {
  it("is off by default: a request gets no e-mail, and the page says requests expire after 30 days", async () => {
    expect(DEFAULT_SETTINGS.waitlistReply).toBe(false);
    const visitor = new Browser();
    const res = await visitor.signup("off@example.com", PASSWORD);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(t("auth.requestSent.expiry"));
    expect(html).not.toContain(t("auth.requestSent.notOpen", { app: APP }));
    await sleep(100);
    expect(attempts).toBe(0);
    expect(store().getUserByEmail("off@example.com")!.waitlistMailedAt).toBeUndefined();
  });

  it("is saved from the settings form, and the admin page shows it", async () => {
    const { csrf, html } = await admin.page("/admin");
    expect(html).toContain('<input type="checkbox" name="waitlistReply" >');
    const res = await admin.post("/admin/settings", {
      _csrf: csrf,
      registration: "approval",
      waitlistReply: "on",
      allowDynamicRegistration: "on",
      allowClientMetadataDocuments: "on",
      defaultTimeZone: "UTC",
      accessTokenTtlMinutes: "60",
      refreshTokenTtlDays: "60",
      sessionTtlDays: "14",
    });
    expect(res.status).toBe(303);
    expect(store().getSettings().waitlistReply).toBe(true);
    request("shown@example.com");
    const after = (await admin.page("/admin")).html;
    expect(after).toContain('<input type="checkbox" name="waitlistReply" checked>');
    expect(after).toContain(t("admin.waitlist.active", { app: APP }));
  });

  it("e-mails a new request once, in its language, without the person typed text, and answers before the e-mail is out", async () => {
    setWaitlist(true);
    let release!: () => void;
    hold = new Promise<void>((r) => (release = r));
    const visitor = new Browser();
    await visitor.page("/signup?lang=it");
    const res = await visitor.signup("waiting-it@example.com", PASSWORD, { note: "Typed-note-7731, see https://example.org" });
    // The answer came while the mail server still holds the e-mail.
    expect(res.status).toBe(200);
    expect(await res.text()).toContain(escapeHtml(t("auth.requestSent.notOpen", { app: APP }, "it")));
    await vi.waitFor(() => expect(attempts).toBe(1));
    expect(sent).toEqual([]);
    release();
    await vi.waitFor(() => expect(mailsTo("waiting-it@example.com")).toHaveLength(1), { timeout: 2000 });
    const mail = mailsTo("waiting-it@example.com")[0]!;
    expect(mail.from).toBe("notify@example.com");
    expect(mail.replyTo).toBe(CONTACT_EMAIL);
    expect(mail.subject).toBe(t("admin.waitlist.mail.subject", { app: APP }, "it"));
    expect(mail.text).toContain(t("admin.waitlist.mail.notOpen", { app: APP }, "it"));
    expect(mail.text).toContain(t("admin.waitlist.mail.later", { app: APP }, "it"));
    expect(mail.text).toContain(t("common.footer.disclaimer", undefined, "it"));
    expect(mail.text).not.toContain("Typed-note-7731");
    expect(mail.text).not.toContain("example.org");
    expect(mail.html).toBeUndefined();
    const person = store().getUserByEmail("waiting-it@example.com")!;
    await vi.waitFor(() => expect(store().getUser(person.id)!.waitlistMailedAt).toBeTypeOf("number"));
    expect(logs).toContain('"Not open yet" e-mail sent for an access request');
    expect(logs.join("\n")).not.toContain("waiting-it@example.com");

    // Queued again (a second press, a second request): nobody hears twice.
    expect(web.ctx.notices.waitlist([person.id])).toBe(1);
    await sleep(100);
    expect(mailsTo("waiting-it@example.com")).toHaveLength(1);
  });

  it("answers an address that already has an account like any other, and e-mails nobody", async () => {
    setWaitlist(true);
    const res = await new Browser().signup("admin@example.com", PASSWORD);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain(t("auth.requestSent.notOpen", { app: APP }));
    await sleep(100);
    expect(attempts).toBe(0);
  });

  it("keeps open requests past 30 days while it is on, and deletes them again once it is off", () => {
    const old = request("old@example.com");
    store().db.prepare("UPDATE users SET created_at = ? WHERE id = ?").run(Date.now() - 31 * DAY, old.id);
    setWaitlist(true);
    store().cleanup();
    expect(store().getUser(old.id)?.pending).toBe(true);
    setWaitlist(false);
    store().cleanup();
    expect(store().getUser(old.id)).toBeUndefined();
  });

  it("counts only the last 30 days against the cap on open requests while it is on", async () => {
    await withApp({}, async (app) => {
      const s = app.ctx.store;
      s.saveSettings({ ...s.getSettings(), waitlistReply: true });
      for (let i = 0; i < MAX_ACCESS_REQUESTS; i++) s.createUser(`kept-${i}@example.com`, "x", false, { note: "" });
      s.db.prepare("UPDATE users SET created_at = ? WHERE pending = 1").run(Date.now() - 31 * DAY);
      // Old requests are kept but no longer block new people.
      expect((await new Browser().signup("new-one@example.com", PASSWORD)).status).toBe(200);
      expect(s.getUserByEmail("new-one@example.com")?.pending).toBe(true);
      for (let i = 1; i < MAX_ACCESS_REQUESTS; i++) s.createUser(`recent-${i}@example.com`, "x", false, { note: "" });
      // A full window still refuses.
      expect((await new Browser().signup("one-too-many@example.com", PASSWORD)).status).toBe(429);
      expect(s.getUserByEmail("one-too-many@example.com")).toBeUndefined();
    });
  });
});

describe("the button that e-mails everyone waiting", () => {
  it("e-mails each open request that has not had it, once, and marks them on the admin page", async () => {
    setWaitlist(true);
    request("first@example.com", "de");
    request("second@example.com");
    const page = (await admin.page("/admin")).html;
    expect(page).toContain(BUTTON);
    expect(page).toContain(`E-mail the 2 people who have not been told that ${APP} is not open yet`);
    const res = await sendAll();
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Sending the e-mail to 2 people in the background.");
    await vi.waitFor(() => expect(sent).toHaveLength(2), { timeout: 2000 });
    expect(mailsTo("first@example.com")[0]!.subject).toBe(t("admin.waitlist.mail.subject", { app: APP }, "de"));
    expect(mailsTo("second@example.com")[0]!.subject).toBe(`Your request for ${APP}`);
    expect(mailsTo("second@example.com")[0]!.text).toContain("is not open yet: I am still working on it.");
    await vi.waitFor(() => expect(store().listWaitlistUnmailed()).toEqual([]), { timeout: 2000 });

    const after = (await admin.page("/admin")).html;
    expect(after.split(t("admin.waitlist.mailed")).length - 1).toBe(2);
    expect(after).not.toContain(BUTTON);
    // Asked again: nobody is left, and nobody hears twice.
    const again = await sendAll();
    expect(await again.text()).toContain(t("admin.waitlist.nothing"));
    await sleep(100);
    expect(sent).toHaveLength(2);
  });

  it("is hidden and refused while the switch is off, so nobody is promised news and then deleted", async () => {
    request("switch-off@example.com");
    expect((await admin.page("/admin")).html).not.toContain(BUTTON);
    const res = await sendAll();
    expect(await res.text()).toContain(t("admin.waitlist.off", { app: APP }));
    await sleep(100);
    expect(attempts).toBe(0);
  });

  it("stops at a mail server that refuses the sign-in, and leaves the rest for a later press", async () => {
    setWaitlist(true);
    request("auth-1@example.com");
    request("auth-2@example.com");
    request("auth-3@example.com");
    failWith = smtpError("EAUTH", 535);
    await sendAll();
    await vi.waitFor(() => expect(logs).toContain('Stopped sending the "not open yet" e-mail; 2 left for later'), { timeout: 2000 });
    await sleep(100);
    // One sign-in, not one per person.
    expect(attempts).toBe(1);
    expect(logs).toContain('"Not open yet" e-mail for an access request failed (auth)');
    expect(store().listWaitlistUnmailed()).toHaveLength(3);
    expect((await admin.page("/admin")).html).toContain(BUTTON);
    failWith = undefined;
    await sendAll();
    await vi.waitFor(() => expect(sent).toHaveLength(3), { timeout: 2000 });
  });

  it("goes on past an address the mail server refuses for good", async () => {
    setWaitlist(true);
    for (const email of ["refused-1@example.com", "accepted-1@example.com", "refused-2@example.com", "accepted-2@example.com"]) request(email);
    failWith = (mail) => (mail.to.startsWith("refused-") ? smtpError("EENVELOPE", 550, "RCPT TO") : undefined);
    await sendAll();
    // A success in between starts the count of refusals in a row again.
    await vi.waitFor(() => expect(sent.map((m) => m.to)).toEqual(["accepted-1@example.com", "accepted-2@example.com"]), { timeout: 2000 });
    expect(store().listWaitlistUnmailed().map((u) => u.email)).toEqual(["refused-1@example.com", "refused-2@example.com"]);
    // The refused ones are not offered again.
    expect((await admin.page("/admin")).html).not.toContain(BUTTON);
  });

  it("skips refused addresses on the next press, so they cannot hold up the people after them", async () => {
    setWaitlist(true);
    logs.length = 0;
    for (const email of ["bad-1@example.com", "bad-2@example.com", "bad-3@example.com", "good@example.com"]) request(email);
    failWith = (mail) => (mail.to.startsWith("bad-") ? smtpError("EENVELOPE", 550, "RCPT TO") : undefined);
    await sendAll();
    await vi.waitFor(() => expect(logs).toContain('Stopped sending the "not open yet" e-mail; 2 left for later'), { timeout: 2000 });
    expect(attempts).toBe(2);
    // The next press skips bad-1 and bad-2; after the stop, one refusal (bad-3) no longer stops the run.
    await sendAll();
    await vi.waitFor(() => expect(mailsTo("good@example.com")).toHaveLength(1), { timeout: 2000 });
    expect(attempts).toBe(4);
    expect((await admin.page("/admin")).html).not.toContain(BUTTON);
  });

  it("stops when the mail server refuses the sender, or two recipients in a row", async () => {
    setWaitlist(true);
    logs.length = 0;
    for (const n of [1, 2, 3]) request(`sender-${n}@example.com`);
    // 553 at MAIL FROM: NOTIFY_FROM is not allowed; every e-mail would be refused the same way.
    failWith = smtpError("EENVELOPE", 553, "MAIL FROM");
    await sendAll();
    await vi.waitFor(() => expect(logs).toContain('Stopped sending the "not open yet" e-mail; 2 left for later'), { timeout: 2000 });
    await sleep(100);
    expect(attempts).toBe(1);
    // 554 relay refusals come at RCPT TO for every recipient: the second one in a row stops the run.
    attempts = 0;
    failWith = smtpError("EENVELOPE", 554, "RCPT TO");
    await sendAll();
    await vi.waitFor(() => expect(logs).toContain('Stopped sending the "not open yet" e-mail; 1 left for later'), { timeout: 2000 });
    await sleep(100);
    expect(attempts).toBe(2);
    expect(store().listWaitlistUnmailed()).toHaveLength(3);
  });

  it("leaves out addresses that are not ordinary ones", async () => {
    setWaitlist(true);
    // Older versions accepted such addresses in requests.
    const odd = store().createUser("https://evil.example/x?y=@a.co", "x", false, { note: "" });
    expect((await admin.page("/admin")).html).not.toContain(BUTTON);
    expect(await (await sendAll()).text()).toContain(t("admin.waitlist.nothing"));
    expect(web.ctx.notices.waitlist([odd.id])).toBe(1);
    await sleep(100);
    expect(attempts).toBe(0);
    expect(store().getUser(odd.id)!.waitlistMailedAt).toBeUndefined();
  });

  it("refuses the form without the CSRF token", async () => {
    setWaitlist(true);
    request("csrf@example.com");
    const res = await newAdmin().post("/admin/requests/waitlist", { _csrf: "wrong" });
    expect(res.status).toBe(400);
    await sleep(100);
    expect(attempts).toBe(0);
  });

  it("allows an administrator 5 presses per quarter hour", async () => {
    setWaitlist(true);
    const boss = newAdmin();
    for (let i = 0; i < 5; i++) expect((await sendAll(boss)).status).toBe(200);
    expect((await sendAll(boss)).status).toBe(429);
  });

  it("is only for administrators", async () => {
    setWaitlist(true);
    request("not-for-users@example.com");
    const user = new Browser();
    const someone = store().createUser("plain-user@example.com", "x", false);
    const session = store().createSession(someone.id, 1);
    user.jar.set("gm_session", session.cookie);
    const res = await user.post("/admin/requests/waitlist", { _csrf: session.csrf });
    expect(res.status).toBe(403);
    await sleep(100);
    expect(attempts).toBe(0);
    store().deleteUser(someone.id);
  });

  it("says so on the admin page when no mail server is set up", async () => {
    await withApp({}, async (app, boss) => {
      app.ctx.store.saveSettings({ ...app.ctx.store.getSettings(), waitlistReply: true });
      app.ctx.store.createUser("nomail@example.com", "x", false, { note: "" });
      const { csrf, html } = await boss.page("/admin");
      expect(html).not.toContain(BUTTON);
      const res = await boss.post("/admin/requests/waitlist", { _csrf: csrf });
      expect(await res.text()).toContain(t("admin.waitlist.cannotSend", { reason: t("admin.notices.problem.noSmtp") }));
    });
  });
});

describe("sending in the background", () => {
  const notices = (send: NoticeSender, waitlistGapMs = 0) =>
    new RequestNotices({ store: store(), publicUrl: new URL(base), log: () => {}, from: "notify@example.com", send, delayMs: 3_600_000, waitlistGapMs });

  it("skips a request that was answered before its turn came", async () => {
    const a = request("turn-a@example.com");
    const b = request("turn-b@example.com");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const mails: NoticeMail[] = [];
    const n = notices(async (m) => {
      mails.push(m);
      await gate;
    });
    try {
      expect(n.waitlist([a.id, b.id, a.id])).toBe(2);
      await vi.waitFor(() => expect(mails).toHaveLength(1));
      expect(store().approveAccessRequest(b.id)).toBe(true);
      release();
      await vi.waitFor(() => expect(store().getUser(a.id)!.waitlistMailedAt).toBeTypeOf("number"));
      await sleep(50);
      expect(mails.map((m) => m.to)).toEqual(["turn-a@example.com"]);
    } finally {
      await n.close();
      store().deleteUser(b.id);
    }
  });

  it("pauses between two e-mails", async () => {
    const ids = [request("gap-a@example.com").id, request("gap-b@example.com").id];
    const at: number[] = [];
    const n = notices(async () => void at.push(Date.now()), 150);
    try {
      n.waitlist(ids);
      await vi.waitFor(() => expect(at).toHaveLength(2), { timeout: 2000 });
      expect(at[1]! - at[0]!).toBeGreaterThanOrEqual(140);
    } finally {
      await n.close();
    }
  });

  it("finishes the e-mail being sent at close, and sends none of the queued ones", async () => {
    const first = request("close-a@example.com");
    const second = request("close-b@example.com");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const mails: NoticeMail[] = [];
    const n = notices(async (m) => {
      mails.push(m);
      await gate;
    }, 60_000);
    n.waitlist([first.id, second.id]);
    await vi.waitFor(() => expect(mails).toHaveLength(1));
    const closing = n.close();
    release();
    const started = Date.now();
    await closing;
    // The close limit was not waited out (no pause starts after close).
    expect(Date.now() - started).toBeLessThan(1000);
    expect(store().getUser(first.id)!.waitlistMailedAt).toBeTypeOf("number");
    await sleep(50);
    expect(mails.map((m) => m.to)).toEqual(["close-a@example.com"]);
    expect(store().getUser(second.id)!.waitlistMailedAt).toBeUndefined();
  });

  it("ends the pause between two e-mails at close, and sends none of the queued ones", async () => {
    const first = request("pause-a@example.com");
    const second = request("pause-b@example.com");
    const mails: NoticeMail[] = [];
    const n = notices(async (m) => void mails.push(m), 60_000);
    n.waitlist([first.id, second.id]);
    await vi.waitFor(() => expect(store().getUser(first.id)!.waitlistMailedAt).toBeTypeOf("number"));
    // The run is now in its minute-long pause before the second e-mail.
    await sleep(50);
    const started = Date.now();
    await n.close();
    expect(Date.now() - started).toBeLessThan(1000);
    await sleep(50);
    expect(mails.map((m) => m.to)).toEqual(["pause-a@example.com"]);
    expect(store().getUser(second.id)!.waitlistMailedAt).toBeUndefined();
  });

  it("queues nothing without a mail server or after close", async () => {
    const id = request("never@example.com").id;
    const plain = new RequestNotices({ store: store(), publicUrl: new URL(base), log: () => {} });
    expect(plain.waitlist([id])).toBe(0);
    const mails: NoticeMail[] = [];
    const closed = notices(async (m) => void mails.push(m));
    await closed.close();
    expect(closed.waitlist([id])).toBe(0);
    await sleep(50);
    expect(mails).toEqual([]);
  });
});
