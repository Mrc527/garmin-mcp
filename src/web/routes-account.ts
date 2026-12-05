/**
 * Account pages: the Garmin connection, connected apps, activity and security.
 *
 * "Connect Garmin" is a form: the user pastes their personal API key (connect.garmin.com, shown
 * once when created). The server exchanges it for a bearer token, reads the profile settings and
 * sends one test request that counts the activities of the last 30 days, then saves the key
 * encrypted (see store.ts). This server never sees the Garmin password. Showing the page never
 * calls Garmin: it shows what was saved at connect time.
 */

import express, { type Request, type Response, type Router } from "express";
import type { UnitChoice, WireSettings } from "../activity/types.js";
import { DEMO_NAME, DEMO_TIME_ZONE, DEMO_USERNAME } from "../demo/index.js";
import { GarminApi } from "../garmin/api.js";
import { formatWait, retryAfterMs } from "../garmin/http.js";
import { withWaitBudget } from "../garmin/limiter.js";
import { apiKey, GarminTokenManager, keyFingerprint } from "../garmin/token.js";
import { addDays, isValidTimeZone, todayInZone } from "../util/dates.js";
import { describeError, redact, redactForLog, UserFacingError } from "../util/errors.js";
import { connectCard } from "./connect.js";
import { bool, consentReturn, page, returnTo, SIGNED_OUT, str, type WebContext } from "./context.js";
import { hashPassword, verifyPassword } from "./crypto.js";
import { avatar, formatDate, html, type SafeHtml } from "./html.js";
import { t, th, type MessageKey } from "./i18n/index.js";
import { serviceIcon, type Service } from "./icons.js";
import { passwordProblem } from "./routes-auth.js";
import { csrfOk, formBody, locals, perUserLimit, requireUser, setCookie } from "./session.js";
import type { GarminAccountSettings, GarminConnectionCheck } from "./store.js";

const UNIT_CHOICES: readonly UnitChoice[] = ["metric", "imperial"];
const UNIT_LABELS: Record<UnitChoice, MessageKey> = {
  metric: "account.garmin.units.metric",
  imperial: "account.garmin.units.imperial",
};

function unitChoice(value: unknown): UnitChoice | undefined {
  return UNIT_CHOICES.find((u) => u === value);
}

let timeZones: string[] | undefined;
/** Every time zone the server knows, "UTC" first. */
function allTimeZones(): string[] {
  // Intl's list leaves out "UTC" itself; without it the form would show the first zone instead.
  timeZones ??= ["UTC", ...Intl.supportedValuesOf("timeZone").filter((tz) => tz !== "UTC")];
  return timeZones;
}

/** The test request at connect time lists at most this many activities (one request). */
export const CHECK_LIMIT = 100;
/** The connect form waits this long for the test request; nothing is sent to Garmin after it. */
export const CHECK_TIMEOUT_MS = 15_000;

/** Thrown instead of waiting for a second try: the test request is sent once. */
class NoRetry extends Error {}

/** Why the test request failed, as the account page shows it (English, no secrets). */
function checkError(error: unknown, state: { timedOut: boolean; sent: boolean; answer?: { status: number; wait?: number } }, secrets: string[]): string {
  if (state.timedOut) {
    // Still waiting for a free slot of this service's call limit: nothing was sent.
    return state.sent ? "Garmin did not answer in time." : "This service is at its Garmin call limit right now, so the test request was not sent.";
  }
  if (error instanceof NoRetry) {
    const answer = state.answer;
    if (answer?.status === 429) {
      return `Garmin's call limit for this service is reached (HTTP 429). ${answer.wait !== undefined ? `Try again in ${formatWait(answer.wait)}.` : "Try again later."}`;
    }
    if (answer && answer.status >= 500) return `Garmin is busy right now (HTTP ${answer.status}). Try again later.`;
    return "Could not reach Garmin. Try again later.";
  }
  return redact(error instanceof UserFacingError ? error.message : describeError(error), secrets);
}

/**
 * The test request right after the key exchange: the activities of the last 30 days, with the
 * fresh bearer token. It is sent once: no retry, and it counts against the user's share of the
 * call limit. After `timeoutMs` the connect goes on, and nothing more is sent. A refused request
 * does not stop the connection: it is saved with the error.
 */
export async function testConnection(
  ctx: Pick<WebContext, "garminEndpoints" | "garminFetch" | "garminNow" | "log"> & { pool: Pick<WebContext["pool"], "limiter"> },
  manager: GarminTokenManager,
  userId: string,
  timeZone: string,
  secrets: string[],
  timeoutMs = CHECK_TIMEOUT_MS,
): Promise<GarminConnectionCheck> {
  const base = ctx.garminFetch ?? fetch;
  const stop = new AbortController();
  const state: { timedOut: boolean; sent: boolean; answer?: { status: number; wait?: number } } = { timedOut: false, sent: false };
  // Every request of the check goes through here: after the cutoff, nothing more is sent.
  const checkFetch: typeof fetch = async (input, init) => {
    if (stop.signal.aborted) throw stop.signal.reason;
    state.sent = true;
    const res = await base(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, stop.signal]) : stop.signal });
    const wait = retryAfterMs(res);
    state.answer = { status: res.status, ...(wait !== undefined ? { wait } : {}) };
    return res;
  };
  const api = new GarminApi({
    token: manager,
    endpoints: ctx.garminEndpoints,
    log: ctx.log,
    fetch: checkFetch,
    // A retry would wait (Retry-After, backoff) and spend more calls: the first answer counts.
    sleep: () => Promise.reject(new NoRetry()),
    timeZone,
    ...(ctx.pool.limiter ? { limiter: ctx.pool.limiter, limiterKey: userId } : {}),
  });
  const at = Date.now();
  let timer: NodeJS.Timeout | undefined;
  const cutoff = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      state.timedOut = true;
      stop.abort(new DOMException("The test request took too long.", "TimeoutError"));
      reject(stop.signal.reason);
    }, timeoutMs);
  });
  const today = todayInZone(timeZone, new Date(ctx.garminNow?.() ?? Date.now()));
  // The request never waits for a slot of the call limiter past half the cutoff: a slot booked for
  // a request that the cutoff then stops would count against the limits for nothing.
  const request = withWaitBudget(Math.floor(timeoutMs / 2), () =>
    api.listActivities({ start: 0, limit: CHECK_LIMIT, startDate: addDays(today, -30), endDate: today, sortOrder: "desc" }),
  );
  // Once the cutoff won, the request may still end (it sends nothing more): ignore its outcome.
  request.catch(() => undefined);
  let check: GarminConnectionCheck;
  try {
    const list = await Promise.race([request, cutoff]);
    check = { at, activities: list.length, ...(list.length >= CHECK_LIMIT ? { more: true } : {}) };
  } catch (error) {
    check = { at, error: checkError(error, state, secrets) };
  } finally {
    clearTimeout(timer);
  }
  await api.close().catch(() => undefined);
  return check;
}

export function accountRoutes(ctx: WebContext): Router {
  const r = express.Router();
  const form = formBody();
  r.use("/account", requireUser);
  const sensitive = perUserLimit(20);
  const fetchOpt = ctx.garminFetch ? { fetch: ctx.garminFetch } : {};

  const readOnlyBox = (checked: boolean, enforced: boolean) =>
    html`<label class="check"><input type="checkbox" name="readOnly" ${checked || enforced ? "checked" : ""} ${enforced ? "disabled" : ""}>
      <span>${t("account.garmin.readOnly")} <span class="hint">${enforced ? t("account.garmin.readOnlyEnforced") : t("account.garmin.readOnlyHint")}</span></span></label>`;

  const unitsField = (id: string, units: UnitChoice) =>
    html`<label for="${id}">${t("account.garmin.units")}<span class="hint">${t("account.garmin.unitsHint")}</span></label>
      <select id="${id}" name="units">${UNIT_CHOICES.map((u) => html`<option value="${u}" ${u === units ? "selected" : ""}>${t(UNIT_LABELS[u])}</option>`)}</select>`;

  /**
   * The time zone select. The first option (an empty value) is the server's default: a user who
   * never chose a zone keeps following it, also after saving units or read-only. With
   * `browser`, the browser's own zone is selected when the user never chose one (app.js).
   */
  const timeZoneField = (id: string, timeZone: string | undefined, serverDefault: string, browser = false) => {
    const list = allTimeZones();
    const options = !timeZone || list.includes(timeZone) ? list : [timeZone, ...list];
    return html`<label for="${id}">${t("account.garmin.timeZone")}<span class="hint">${t("account.garmin.timeZoneHint")}</span></label>
      <select id="${id}" name="timeZone" ${browser ? "data-browser-tz" : ""}><option value="" ${timeZone ? "" : "selected"}>${t("account.garmin.timeZoneDefault", { timeZone: serverDefault })}</option>${options.map((tz) => html`<option value="${tz}" ${tz === timeZone ? "selected" : ""}>${tz}</option>`)}</select>`;
  };

  const tile = (service: Service, name: MessageKey, text: MessageKey, state: SafeHtml) =>
    html`<div class="tile"><div class="tile-head">${serviceIcon(service, "lg")}<strong>${t(name)}</strong></div><p>${t(text)}</p>${state}</div>`;

  // The file export is hidden while read-only (the default), so the tile does not promise it then.
  const tiles = (state: SafeHtml, exportable: boolean) =>
    html`<div class="tiles">
        ${tile("workouts", "account.service.workouts", exportable ? "account.tile.workoutsWithExport" : "account.tile.workouts", state)}
        ${tile("health", "account.service.health", "account.tile.health", state)}
        ${tile("daily", "account.service.daily", "account.tile.daily", state)}
      </div>`;

  const profile = (email: string, line: string) =>
    html`<section class="profile">
      ${avatar(email, "xl")}
      <div>
        <h1>${email.split("@")[0]}<wbr>@${email.split("@").slice(1).join("@")}</h1>
        <p>${line}</p>
      </div>
    </section>`;

  /**
   * A demo account's page: no Garmin connection (there is no Garmin account behind it), a notice
   * that the data is sample data, and the read-only switch. Nothing on this page reaches Garmin.
   */
  const renderDemoAccount = (req: Request, res: Response, opts: { status?: number; flash?: { kind: "ok" | "error"; text: string } } = {}) => {
    const s = locals(res).session!;
    const server = ctx.store.getSettings();
    const readOnly = server.forceReadOnly || s.user.demoReadOnly === true;
    const demoCard = html`<div class="card" id="demo">
        <h2>${t("account.demo.heading")} <span class="badge warn">${t("account.demo.badge")}</span></h2>
        <p>${t("account.demo.intro")}</p>
        <p>${t("account.demo.memory")}</p>
        <p>${t("account.demo.nothingSent")}</p>
        <p class="muted">${t("account.demo.identity", { identity: DEMO_NAME, username: DEMO_USERNAME, timeZone: DEMO_TIME_ZONE })}
          ${th("account.demo.nextReset", { date: formatDate(ctx.demo.nextReset().getTime()) })}</p>
        <form method="post" action="/account/demo">
          <input type="hidden" name="_csrf" value="${s.csrf}">
          <h3>${t("account.demo.settingsHeading")}</h3>
          <div class="group">${readOnlyBox(s.user.demoReadOnly === true, server.forceReadOnly)}</div>
          <div class="actions"><button type="submit">${t("account.garmin.save")}</button></div>
        </form>
      </div>`;
    page(
      req,
      res,
      { title: t("account.title"), active: "account", track: "/account", ...(opts.flash ? { flash: opts.flash } : {}) },
      html`${profile(s.user.email, readOnly ? t("account.profile.demoReadOnly") : t("account.profile.demo"))}
      ${tiles(readOnly ? html`<span class="badge ok">${t("account.state.onReadOnly")}</span>` : html`<span class="badge ok">${t("account.state.on")}</span>`, !readOnly)}
      ${connectCard({ mcpUrl: ctx.mcpUrl.href, email: s.user.email })}${demoCard}`,
      opts.status ?? 200,
    );
  };

  /** The activities counted at connect time, or why that test request failed. */
  const activitiesLine = (check: GarminConnectionCheck | undefined): SafeHtml => {
    if (!check) return html`<span class="muted">${t("account.garmin.activitiesUnknown")}</span>`;
    const when = html` <span class="muted">(${th("account.garmin.checkedAt", { date: formatDate(check.at) })})</span>`;
    if (typeof check.activities === "number") return html`${check.more ? `${CHECK_LIMIT}+` : String(check.activities)}${when}`;
    return html`<span class="badge bad">${t("account.garmin.activitiesUnknown")}</span>${when}
      <br><span class="muted">${t("account.garmin.checkFailed")} ${check.error ?? ""}</span>`;
  };

  /** A saved personal key, the way the account page shows it (never the full key). */
  function maskKey(key: string): string {
    return key.length > 8 ? `${key.slice(0, 4)}…${key.slice(-4)}` : "••••••••";
  }

  const renderAccount = (req: Request, res: Response, opts: { error?: string; status?: number; flash?: { kind: "ok" | "error"; text: string } } = {}) => {
    const s = locals(res).session!;
    if (s.user.demo) {
      const flash = opts.error ? { kind: "error" as const, text: opts.error } : opts.flash;
      return renderDemoAccount(req, res, { ...(opts.status ? { status: opts.status } : {}), ...(flash ? { flash } : {}) });
    }
    const server = ctx.store.getSettings();
    const read = ctx.store.readGarminSettings(s.user.id);
    const stored: GarminAccountSettings | undefined = read.settings;
    // Garmin no longer accepts the stored key (it expired or was revoked): a new one is needed.
    const expired = !!stored && s.user.garminNeedsReconnect;
    // `?? true`: a not-connected user connects read-only by default (the form's checked box),
    // so the page does not promise them an export they will not get.
    const readOnly = server.forceReadOnly || (stored?.readOnly ?? true);
    const next = returnTo(req);
    const csrf = html`<input type="hidden" name="_csrf" value="${s.csrf}">${next ? html`<input type="hidden" name="next" value="${next}">` : ""}`;

    /**
     * The "Connect Garmin" form: the personal API key and the connection's settings. The key
     * field is never prefilled (the saved key is only shown masked); the time zone select takes
     * the browser's zone when the user never chose one (app.js).
     */
    const connectForm = (label: MessageKey, secondary = false) =>
      html`<form method="post" action="/account/garmin/connect">
          ${csrf}
          <label for="garmin-key">${t("account.garmin.key")}<span class="hint">${t("account.garmin.keyHint")}</span></label>
          <input id="garmin-key" name="apiKey" type="password" autocomplete="off" spellcheck="false" required placeholder="${t("account.garmin.keyPlaceholder")}">
          <div class="row"><div>${unitsField("units-connect", stored?.units ?? "metric")}</div><div>${timeZoneField("timeZone-connect", stored?.timeZone, server.defaultTimeZone, !stored?.timeZone)}</div></div>
          <div class="group">${readOnlyBox(stored?.readOnly ?? true, server.forceReadOnly)}</div>
          <div class="actions"><button type="submit"${secondary ? html` class="secondary"` : ""}>${t(label)}</button></div>
        </form>`;

    const state = !stored
      ? html`<span class="badge warn">${t("account.state.notConnected")}</span>`
      : expired
        ? html`<span class="badge bad">${t("account.state.connectAgain")}</span>`
        : html`<span class="badge ok">${readOnly ? t("account.state.onReadOnly") : t("account.state.on")}</span>`;
    const badge = !stored
      ? html`<span class="badge warn">${t("account.garmin.badgeNotConnected")}</span>`
      : expired
        ? html`<span class="badge bad">${t("account.garmin.badgeReconnect")}</span>`
        : html`<span class="badge ok">${t("account.garmin.badgeConnected")}</span>`;

    const garminCard = stored
      ? html`<div class="card" id="garmin">
          <h2>${t("account.garmin.heading")} ${badge}</h2>
          ${expired ? html`<div class="flash error">${t("account.garmin.expired")}</div>${connectForm("account.garmin.connectAgain")}` : ""}
          <dl class="kv">
            <div><dt>${t("account.garmin.username")}</dt><dd>${stored.username}</dd></div>
            <div><dt>${t("account.garmin.keyMasked")}</dt><dd><code>${maskKey(stored.personalKey)}</code></dd></div>
            <div><dt>${t("account.garmin.connectedAt")}</dt><dd>${formatDate(stored.connectedAt)}</dd></div>
            <div><dt>${t("account.garmin.activities")}</dt><dd>${activitiesLine(stored.lastCheck)}</dd></div>
          </dl>
          <p class="muted">${t("account.garmin.syncHint")}</p>
          <h3>${t("account.garmin.settingsHeading")}</h3>
          <form method="post" action="/account/garmin/settings">
            ${csrf}
            <div class="row"><div>${unitsField("units-saved", stored.units)}</div><div>${timeZoneField("timeZone-saved", stored.timeZone, server.defaultTimeZone)}</div></div>
            <div class="group">${readOnlyBox(stored.readOnly, server.forceReadOnly)}</div>
            <div class="actions"><button type="submit">${t("account.garmin.save")}</button></div>
          </form>
          ${expired
            ? ""
            : html`<details id="reconnect">
                <summary>${t("account.garmin.reconnect")}</summary>
                <p class="muted">${t("account.garmin.reconnectHint")}</p>
                ${connectForm("account.garmin.connectAgain", true)}
              </details>`}
          <form method="post" action="/account/garmin/remove" class="actions">
            <input type="hidden" name="_csrf" value="${s.csrf}">
            <button type="submit" class="secondary" data-confirm="${t("account.garmin.removeConfirm")}">${t("account.garmin.remove")}</button>
          </form>
        </div>`
      : html`<div class="card" id="garmin">
          <h2>${t("account.garmin.heading")} ${badge}</h2>
          ${read.unreadable ? html`<div class="flash error">${t("account.garmin.unreadable")}</div>` : ""}
          <p class="muted">${t("account.garmin.intro")}</p>
          <p class="muted">${t("account.garmin.syncHint")}</p>
          ${connectForm("account.garmin.connect")}
        </div>`;

    const line = !stored
      ? t("account.profile.getStarted")
      : expired
        ? t("account.profile.reconnect")
        : readOnly
          ? t("account.profile.connectedReadOnly")
          : t("account.profile.connected");
    page(
      req,
      res,
      { title: t("account.title"), active: "account", track: "/account", ...(opts.error ? { flash: { kind: "error", text: opts.error } } : opts.flash ? { flash: opts.flash } : {}) },
      html`${profile(s.user.email, line)}
      ${tiles(state, !readOnly)}
      ${stored && !expired ? html`${connectCard({ mcpUrl: ctx.mcpUrl.href, email: s.user.email })}${garminCard}` : html`${garminCard}${connectCard({ mcpUrl: ctx.mcpUrl.href, email: s.user.email })}`}`,
      opts.status ?? 200,
    );
  };

  r.get("/account", (req, res) => renderAccount(req, res));

  /**
   * "Connect Garmin" (also Reconnect): the user pastes their personal API key. The server
   * exchanges it for a bearer token, reads the profile settings, and sends one test request that
   * counts the activities of the last 30 days (it counts against the user's call limit; nothing
   * is sent after the cutoff). A key Garmin does not accept is not saved: the form is shown
   * again with the reason.
   */
  r.post("/account/garmin/connect", sensitive, form, async (req, res) => {
    const s = locals(res).session!;
    if (!csrfOk(req, res, ctx.cookies)) return renderAccount(req, res, { error: t("account.error.formExpired"), status: 400 });
    // A demo account never gets a Garmin connection.
    if (s.user.demo) return renderAccount(req, res, { error: t("account.demo.noGarmin"), status: 403 });
    const server = ctx.store.getSettings();
    const existing = ctx.store.getGarminSettings(s.user.id);
    const keyRaw = str(req.body.apiKey, 500).trim();
    if (!keyRaw) return renderAccount(req, res, { error: t("account.garmin.keyRequired"), status: 400 });
    let key: string;
    try {
      key = apiKey(keyRaw);
    } catch (error) {
      // The client's message names what to fix; it holds no key.
      return renderAccount(req, res, { error: error instanceof UserFacingError ? error.message : t("account.garmin.keyRequired"), status: 400 });
    }
    const sentTz = str(req.body.timeZone, 100).trim();
    if (sentTz && !isValidTimeZone(sentTz)) return renderAccount(req, res, { error: t("account.error.timeZone"), status: 400 });
    // An explicit choice in the form wins (as for the units); the saved zone is the fallback
    // (the form's empty option means "follow the server default"). The profile read and the
    // test use the same zone, so the window they show matches the saved one.
    const timeZone = sentTz || existing?.timeZone || server.defaultTimeZone;

    const manager = new GarminTokenManager({
      apiKey: key,
      endpoints: ctx.garminEndpoints,
      ...(fetchOpt),
      timeoutMs: 20_000,
      connectAgain: `Connect Garmin again at ${ctx.publicUrl.href.replace(/\/+$/, "")}/account.`,
    });
    let token: string;
    try {
      token = await manager.accessToken();
    } catch (error) {
      // Garmin refused the key (invalid, expired or revoked) or the token service was not
      // reachable: nothing is saved.
      ctx.log(`The Garmin key of a user was not accepted while connecting`);
      const message = error instanceof UserFacingError ? redact(error.message, [keyRaw]) : t("account.garmin.keyRejected");
      return renderAccount(req, res, { error: message, status: 400 });
    }

    // The profile settings (the display name, the measurement system). A failure here does not
    // stop the connection: the key worked, only reading the profile failed.
    const api = new GarminApi({ token: manager, endpoints: ctx.garminEndpoints, log: ctx.log, ...(fetchOpt), timeoutMs: 20_000, timeZone });
    let profile: WireSettings | undefined;
    try {
      profile = await api.settings();
    } catch (error) {
      ctx.log(`Reading the Garmin profile failed while connecting a user: ${redactForLog((error as Error).message, [keyRaw])}`);
    }
    await api.close().catch(() => undefined);

    const check = await testConnection(ctx, manager, s.user.id, timeZone, [keyRaw, token]);
    const settings: GarminAccountSettings = {
      personalKey: key,
      keyFingerprint: keyFingerprint(key),
      username: profile?.displayName?.trim() || "Garmin",
      units: unitChoice(req.body.units) ?? existing?.units ?? "metric",
      // While the administrator enforces read-only, the (disabled) box is not sent: keep the user's choice.
      readOnly: server.forceReadOnly ? (existing?.readOnly ?? true) : bool(req.body.readOnly),
      ...(timeZone ? { timeZone } : {}),
      connectedAt: Date.now(),
      lastCheck: check,
      // Keep the fresh token, so the first real call does not exchange the key again.
      accessToken: token,
      ...(manager.tokenExpiresAt !== undefined ? { accessTokenExpiresAt: manager.tokenExpiresAt } : {}),
    };
    ctx.store.saveGarminSettings(s.user.id, settings);
    await ctx.pool.invalidate(s.user.id);
    ctx.log(`A user saved a Garmin connection${check.error ? " (the test request failed)" : ""}`);
    res.redirect(303, consentReturn(returnTo(req)) ?? (check.error ? "/account?m=checkfailed" : "/account?m=connected"));
  });

  /** Units, read-only switch and time zone of a saved connection (no call to Garmin). */
  r.post("/account/garmin/settings", form, async (req, res) => {
    const s = locals(res).session!;
    if (!csrfOk(req, res, ctx.cookies)) return void res.redirect(303, "/account?m=csrf");
    const existing = ctx.store.getGarminSettings(s.user.id);
    if (s.user.demo || !existing) return void res.redirect(303, "/account");
    const server = ctx.store.getSettings();
    // A form without the field keeps the saved zone; the empty choice is the server's default
    // (no zone of the user's own).
    const sent = typeof req.body.timeZone === "string";
    const timeZone = str(req.body.timeZone, 100).trim();
    if (timeZone && !isValidTimeZone(timeZone)) return renderAccount(req, res, { error: t("account.error.timeZone"), status: 400 });
    ctx.store.saveGarminPreferences(s.user.id, {
      units: unitChoice(req.body.units) ?? existing.units,
      // While the administrator enforces read-only, the (disabled) box is not sent: keep the user's choice.
      readOnly: server.forceReadOnly ? existing.readOnly : bool(req.body.readOnly),
      ...(timeZone ? { timeZone } : sent ? { timeZone: null } : {}),
    });
    // New services on the same connection: its session and its cache stay.
    ctx.pool.rebuild(s.user.id);
    res.redirect(303, returnTo(req) ?? "/account?m=saved");
  });

  /** A demo account's read-only switch. */
  r.post("/account/demo", form, async (req, res) => {
    const s = locals(res).session!;
    if (!csrfOk(req, res, ctx.cookies)) return void res.redirect(303, "/account?m=csrf");
    if (!s.user.demo) return void res.redirect(303, "/account");
    // While the administrator enforces read-only, the (disabled) box is not sent: keep the user's choice.
    if (!ctx.store.getSettings().forceReadOnly) ctx.store.setDemoReadOnly(s.user.id, bool(req.body.readOnly));
    await ctx.pool.invalidate(s.user.id);
    res.redirect(303, "/account?m=saved");
  });

  /** Remove the connection: delete the stored key here. The Personal API has no deauthorize; the key only works on connect.garmin.com, where the user can delete it. */
  r.post("/account/garmin/remove", form, async (req, res) => {
    const s = locals(res).session!;
    if (!csrfOk(req, res, ctx.cookies)) return void res.redirect(303, "/account?m=csrf");
    ctx.store.saveGarminSettings(s.user.id, undefined);
    await ctx.pool.invalidate(s.user.id);
    ctx.log("A user removed their Garmin connection");
    res.redirect(303, "/account?m=removed");
  });

  r.get("/account/connections", (req, res) => {
    const s = locals(res).session!;
    const grants = ctx.store.listGrants(s.user.id);
    const activity = ctx.store.recentActivity(s.user.id, 50);
    const row = (a: (typeof activity)[number]) =>
      html`<tr data-id="${a.id}"><td>${formatDate(a.at)}</td><td><code>${a.tool}</code></td><td><span class="badge ${a.ok ? "ok" : "bad"}">${a.ok ? t("account.activity.ok") : t("account.activity.error")}</span> <span class="muted">${a.durationMs} ms</span></td></tr>`;
    page(
      req,
      res,
      { title: t("account.apps.title"), active: "connections", track: "/account/connections" },
      html`<div class="page-title"><h1>${t("account.apps.title")}</h1><p>${t("account.apps.intro")}</p></div>
      <div class="card">
        <h2>${t("account.apps.heading")}</h2>
        ${grants.length
          ? html`<div class="table-wrap wide"><table>
              <tr><th>${t("account.apps.colApp")}</th><th>${t("account.apps.colConnected")}</th><th>${t("account.apps.colLastUsed")}</th><th></th></tr>
              ${grants.map(
                (g) => html`<tr>
                  <td>${g.clientName}</td><td>${formatDate(g.createdAt)}</td><td>${formatDate(g.lastUsedAt)}</td>
                  <td><form method="post" action="/account/connections/revoke" class="inline">
                    <input type="hidden" name="_csrf" value="${s.csrf}"><input type="hidden" name="family" value="${g.family}">
                    <button type="submit" class="secondary small">${t("account.apps.revoke")}</button></form></td>
                </tr>`,
              )}
            </table></div>`
          : html`<p class="muted">${th("account.apps.none", { url: ctx.mcpUrl.href })}</p>`}
      </div>
      <div class="card" id="activity" data-live="/account/activity/stream" data-last-id="${activity[0]?.id ?? 0}">
        <h2>${t("account.activity.heading")} <span class="live off" role="status" hidden><span class="dot" aria-hidden="true"></span><span class="live-text">${t("account.activity.connecting")}</span></span></h2>
        <p class="muted" data-empty ${activity.length ? "hidden" : ""}>${t("account.activity.empty")}</p>
        <div class="table-wrap" ${activity.length ? "" : "hidden"}><table>
          <thead><tr><th>${t("account.activity.colTime")}</th><th>${t("account.activity.colAction")}</th><th>${t("account.activity.colResult")}</th></tr></thead>
          <tbody>${activity.map(row)}</tbody>
        </table></div>
      </div>`,
    );
  });

  // Live activity (Server-Sent Events). The page connects while it is visible.
  r.get("/account/activity/stream", (req, res) => {
    const s = locals(res).session!;
    const header = Number(req.get("last-event-id"));
    const query = Number(typeof req.query.after === "string" ? req.query.after : NaN);
    const after = Math.max(Number.isSafeInteger(header) ? header : 0, Number.isSafeInteger(query) ? query : 0);
    // Always replay: with after=0 (a page that showed nothing yet) it sends the newest entries.
    if (!ctx.live.open(s.user.id, s.idHash, res, () => ctx.store.activitySince(s.user.id, after, 50))) {
      res.status(429).type("text").send(t("account.activity.tooManyStreams"));
    }
  });

  r.post("/account/connections/revoke", form, (req, res) => {
    const s = locals(res).session!;
    if (!csrfOk(req, res, ctx.cookies)) return void res.redirect(303, "/account/connections?m=csrf");
    ctx.store.revokeGrant(s.user.id, str(req.body.family, 100));
    res.redirect(303, "/account/connections?m=revoked");
  });

  const renderSecurity = (req: Request, res: Response, error?: string, status = 200) => {
    const s = locals(res).session!;
    page(
      req,
      res,
      { title: t("account.security.title"), active: "security", track: "/account/security", ...(error ? { flash: { kind: "error", text: error } } : {}) },
      html`<div class="page-title"><h1>${t("account.security.title")}</h1><p>${t("account.security.intro")}</p></div>
      <div class="card">
        <h2>${t("account.security.passwordHeading")}</h2>
        <form method="post" action="/account/password">
          <input type="hidden" name="_csrf" value="${s.csrf}">
          <label for="current">${t("account.security.currentPassword")}</label><input id="current" name="current" type="password" autocomplete="current-password" required>
          <label for="password">${t("account.security.newPassword")}</label><input id="password" name="password" type="password" autocomplete="new-password" required>
          <label for="password2">${t("account.security.repeatPassword")}</label><input id="password2" name="password2" type="password" autocomplete="new-password" required>
          <div class="actions"><button type="submit">${t("account.security.changePassword")}</button></div>
        </form>
      </div>
      <div class="card">
        <h2>${t("account.security.sessionsHeading")}</h2>
        <form method="post" action="/account/sessions" class="actions">
          <input type="hidden" name="_csrf" value="${s.csrf}">
          <button type="submit" class="secondary">${t("account.security.signOutOthers")}</button>
        </form>
      </div>
      <div class="card">
        <h2>${t("account.security.deleteHeading")}</h2>
        <p class="muted">${t("account.security.deleteText")}</p>
        <form method="post" action="/account/delete">
          <input type="hidden" name="_csrf" value="${s.csrf}">
          <label for="confirm">${t("account.security.deleteConfirmLabel", { email: s.user.email })}</label>
          <input id="confirm" name="confirm" type="text" required>
          <div class="actions"><button type="submit" class="danger">${t("account.security.deleteButton")}</button></div>
        </form>
      </div>`,
      status,
    );
  };

  r.get("/account/security", (req, res) => renderSecurity(req, res));

  r.post("/account/password", sensitive, form, async (req, res) => {
    const s = locals(res).session!;
    if (!csrfOk(req, res, ctx.cookies)) return renderSecurity(req, res, t("account.error.formExpired"), 400);
    const hash = ctx.store.getPasswordHash(s.user.id);
    if (!hash || !(await verifyPassword(str(req.body.current, 500), hash))) return renderSecurity(req, res, t("account.security.wrongPassword"), 400);
    const password = str(req.body.password, 500);
    const problem = passwordProblem(password);
    if (problem) return renderSecurity(req, res, problem, 400);
    if (password !== str(req.body.password2, 500)) return renderSecurity(req, res, t("account.security.passwordsDiffer"), 400);
    ctx.store.setPassword(s.user.id, await hashPassword(password));
    ctx.store.deleteUserSessions(s.user.id, s.idHash);
    res.redirect(303, "/account/security?m=password");
  });

  r.post("/account/sessions", form, (req, res) => {
    const s = locals(res).session!;
    if (!csrfOk(req, res, ctx.cookies)) return void res.redirect(303, "/account/security?m=csrf");
    ctx.store.deleteUserSessions(s.user.id, s.idHash);
    res.redirect(303, "/account/security?m=sessions");
  });

  r.post("/account/delete", sensitive, form, async (req, res) => {
    const s = locals(res).session!;
    if (!csrfOk(req, res, ctx.cookies)) return renderSecurity(req, res, t("account.error.formExpired"), 400);
    if (str(req.body.confirm, 320).trim().toLowerCase() !== s.user.email) return renderSecurity(req, res, t("account.security.emailMismatch"), 400);
    if (s.user.isAdmin && ctx.store.countAdmins() <= 1 && ctx.store.countUsers() > 1) {
      return renderSecurity(req, res, t("account.security.lastAdmin"), 400);
    }
    ctx.store.deleteUser(s.user.id);
    ctx.demo.forget(s.user.id);
    await ctx.pool.invalidate(s.user.id);
    setCookie(res, ctx.cookies.clear(ctx.cookies.session));
    res.redirect(303, locals(res).analytics?.matomo.userId ? `/?m=${SIGNED_OUT}` : "/");
  });

  return r;
}
