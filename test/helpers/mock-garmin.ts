/**
 * An in-process mock of the Garmin Connect Personal API, for integration and web tests. Nothing
 * here talks to Garmin, and all data is invented (the demo's generators, src/demo).
 *
 * One local HTTP server (127.0.0.1, random port) plays personal.connectapi.garmin.com:
 * - POST /personalapitoken-service/personal-api/personal-api-key/token: a personal API key
 *   ("Authorization: ApiKey <key>") becomes a bearer JWT, valid for tokenTtlS seconds, with no
 *   refresh token; a key the mock does not know (or mock.denyKey) is refused with 401;
 * - the data endpoints (/activitylist-service, /activity-service, /download-service,
 *   /usersummary-service, /sleep-service, /wellness-service, /hrv-service, /weight-service,
 *   /fitnessage-service, /metrics-service, /userprofile-service): they need a valid, unexpired
 *   "Bearer" token issued for a known key (or mock.refuseTokens), else HTTP 401;
 * - daily endpoints answer only the rows inside the requested date range, so a range split into
 *   windows by src/garmin/api.ts comes back exactly once per day.
 *
 * Access tokens are unsigned JWT-shaped strings with the claims "user", "key" and "exp".
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { fitLike, makeDemoData, zipWithFit, type DemoData, type DemoDay } from "../../src/demo/activity-data.js";
import { addDays, formatInZone, todayInZone } from "../../src/util/dates.js";
import { keyFingerprint } from "../../src/garmin/token.js";
import type {
  WireActivity,
  WireActivityDetail,
  WireBodyBattery,
  WireDailySummary,
  WireFitnessAge,
  WireHrvSummary,
  WireSleep,
  WireSteps,
  WireStress,
  WireVo2Max,
  WireWeight,
} from "../../src/activity/types.js";

// ---------------------------------------------------------------------------------------------
// Constants for tests (invented values)
// ---------------------------------------------------------------------------------------------

/** A personal API key the mock accepts by default (a long random string, as Garmin's are). */
export const MOCK_KEY = "0f1e2d3c4b5a69788796a5b4c3d2e1f09c8b7a654321fedcba9876543210123456";
/** The Garmin App username of the one mock user (the profile display name and the "user" claim). */
export const MOCK_USERNAME = "rivertester";
/** The mock user's IANA time zone (the demo data and the profile settings). */
export const MOCK_TIME_ZONE = "Europe/Zurich";
/** Garmin's bearer token lifetime. */
export const MOCK_TOKEN_TTL_S = 86_400;

/** The default span of days with data (including today). */
export const MOCK_DATA_DAYS = 92;

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------

function b64url(value: unknown): string {
  return Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (body === undefined || body === "") {
    res.writeHead(status, { "content-length": "0", ...headers });
    res.end();
    return;
  }
  if (Buffer.isBuffer(body)) {
    res.writeHead(status, { "content-length": String(body.length), ...headers });
    res.end(body);
    return;
  }
  const isText = typeof body === "string";
  const text = isText ? body : JSON.stringify(body);
  res.writeHead(status, {
    "content-type": isText ? "text/plain; charset=utf-8" : "application/json; charset=utf-8",
    "content-length": String(Buffer.byteLength(text)),
    ...headers,
  });
  res.end(text);
}

/**
 * An unsigned JWT with the given claims. The default claims are what a mock token has: the
 * user, the key fingerprint, and an expiry `ttlS` seconds from `nowMs` (default: 24 h ahead).
 */
export function fakeJwt(
  opts: { nowMs?: number; ttlS?: number; claims?: Record<string, unknown> } = {},
): string {
  const nowMs = opts.nowMs ?? Date.now();
  const ttlS = opts.ttlS ?? MOCK_TOKEN_TTL_S;
  const claims = {
    user: MOCK_USERNAME,
    key: keyFingerprint(MOCK_KEY),
    iat: Math.floor(nowMs / 1000),
    exp: Math.floor(nowMs / 1000) + ttlS,
    ...opts.claims,
  };
  return `${b64url({ alg: "none", typ: "JWT" })}.${b64url(claims)}.${b64url("signature-part")}`;
}

/** The expiry of a token (epoch ms), or undefined when it is not a JWT or has no "exp". */
export function fakeJwtExpiresAt(token: string): number | undefined {
  try {
    const payload: unknown = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8"));
    if (!payload || typeof payload !== "object") return undefined;
    const exp = (payload as { exp?: unknown }).exp;
    const s = typeof exp === "number" ? exp : typeof exp === "string" && exp ? Number(exp) : NaN;
    return Number.isFinite(s) && s > 0 ? s * 1000 : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// Scripted fetch (unit tests of the vendor layer)
// ---------------------------------------------------------------------------------------------

/** One request a scripted fetch saw, before it was answered. */
export interface RecordedFetch {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

/** A fake fetch: every request is answered by the responder (or a recorded reply). */
export type FetchResponder = (req: RecordedFetch, index: number) => Response | Promise<Response>;

export function scriptedFetch(responder: FetchResponder): { fetch: typeof fetch; requests: RecordedFetch[] } {
  const requests: RecordedFetch[] = [];
  const fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers: Record<string, string> = {};
    for (const [name, value] of new Headers(init.headers)) headers[name.toLowerCase()] = value;
    const body = typeof init.body === "string" ? init.body : undefined;
    const req: RecordedFetch = { url, method: (init.method ?? "GET").toUpperCase(), headers, body };
    requests.push(req);
    return responder(req, requests.length - 1);
  }) as typeof fetch;
  return { fetch, requests };
}

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return new Response(text, { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });
}

/** The token service's answer: a plain JWT (the documented form of a personal API token). */
export function tokenResponse(token: string, status = 200): Response {
  return new Response(token, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
}

/** A fetch failure: the connection never opened (ECONNREFUSED-shaped). */
export function refusedError(): Error {
  const error = new Error("fetch failed") as Error & { code?: string };
  error.code = "ECONNREFUSED";
  return error;
}

/** A fetch failure: the request timed out. */
export function timeoutError(): Error {
  const error = new Error("The operation was aborted due to timeout") as Error & { code?: string };
  error.name = "TimeoutError";
  error.code = "ETIMEDOUT";
  return error;
}

// ---------------------------------------------------------------------------------------------
// The mock server
// ---------------------------------------------------------------------------------------------

export interface MockGarminOptions {
  /** Personal API keys the mock accepts on the token exchange (default: [MOCK_KEY]). */
  keys?: string[];
  /** The profile display name (the "user" claim of tokens; default MOCK_USERNAME). */
  username?: string;
  /** Lifetime of an issued token in seconds (default 24 h). */
  tokenTtlS?: number;
  /** The token exchange refuses every key with 401 (expired or revoked). Settable later: mock.denyKey. */
  denyKey?: boolean;
  /** Data calls answer 401 even for a fresh, valid token (Garmin no longer accepts it). Settable: mock.refuseTokens. */
  refuseTokens?: boolean;
  /** Every request answers 503 (the service is busy). Settable later: mock.busy. */
  busy?: boolean;
  /** The IANA time zone of the demo data (default Europe/Zurich). */
  timeZone?: string;
  /** How many past days with data, including today (default 92). */
  dataDays?: number;
  /** The clock (epoch ms) for tokens and "today". Default Date.now. */
  now?: () => number;
}

/** One request as the mock saw it. */
export interface MockRequest {
  method: string;
  /** The full path (the token path, a data path, or whatever came in). */
  path: string;
  /** The request's query as the client sent it ("" when there is none). */
  query: string;
  /** The Authorization header as sent (the key or the token of the request). */
  authorization: string;
  body: string;
}

/** Tokens the mock issued, as it sees them on data calls. */
interface IssuedToken {
  token: string;
  /** Epoch ms, from the token's "exp". */
  expiresAt: number | undefined;
}

export interface MockGarmin {
  /** The base URL, for example http://127.0.0.1:45678 — use as GARMIN_API_URL. */
  readonly url: string;
  /** Personal API keys the mock accepts on the token exchange (mutate to test a rotated key). */
  keys: string[];
  /** The profile display name. */
  username: string;
  /** The token exchange answers 401 (the key expired or was revoked). */
  denyKey: boolean;
  /** Data calls answer 401 (Garmin no longer accepts the token). */
  refuseTokens: boolean;
  /** Every request answers 503 (the service is busy). */
  busy: boolean;
  /** Every request the mock answered, in order. */
  requests: MockRequest[];
  /** How many token exchanges succeeded. */
  tokenExchanges: number;
  /** The GARMIN_* settings that point a server or config at this mock. */
  env(): Record<string, string>;
  close(): Promise<void>;
}

/** A calendar-date range, both ends inclusive (YYYY-MM-DD strings, so plain string comparison). */
function inRange(date: string, from?: string, to?: string): boolean {
  if (from && date < from) return false;
  if (to && date > to) return false;
  return true;
}

/** The activity's calendar date in the data's zone (the date part of the local time). */
function activityDate(a: WireActivity, tz: string): string | undefined {
  const local = a.startTimeLocal ?? a.startTimeGMT;
  if (!local) return undefined;
  const ms = Date.parse(local);
  if (!Number.isFinite(ms)) return undefined;
  return formatInZone(new Date(ms), tz).slice(0, 10);
}

async function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8").slice(0, 65_536)));
    req.on("error", () => resolve(""));
  });
}

export async function startMockGarmin(options: MockGarminOptions = {}): Promise<MockGarmin> {
  const now = options.now ?? Date.now;
  const keys = options.keys ?? [MOCK_KEY];
  const username = options.username ?? MOCK_USERNAME;
  const ttlS = options.tokenTtlS ?? MOCK_TOKEN_TTL_S;
  const tz = options.timeZone ?? MOCK_TIME_ZONE;
  const dataDays = options.dataDays ?? MOCK_DATA_DAYS;

  // The demo's data is deterministic per day: the same day is the same for every mock.
  const today = todayInZone(tz, new Date(now()));
  const firstDate = addDays(today, -(dataDays - 1));
  const data: DemoData = makeDemoData(firstDate, today, tz, now());
  data.settings = { ...data.settings, displayName: username, timeZone: tz };
  const activities = new Map<number, DemoActivity>(
    data.activities.map((a) => [a.wire.activityId!, a] as [number, DemoActivity]),
  );
  const issued = new Map<string, IssuedToken>();

  let baseUrl = "";
  const mock: MockGarmin = {
    get url() {
      return baseUrl;
    },
    keys,
    username,
    denyKey: options.denyKey ?? false,
    refuseTokens: options.refuseTokens ?? false,
    busy: options.busy ?? false,
    requests: [],
    tokenExchanges: 0,
    env: () => ({ GARMIN_API_URL: mock.url }),
    close: async () => {
      // Close open sockets first: a keep-alive socket would keep the process alive.
      server.closeAllConnections?.();
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    },
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const auth = req.headers.authorization ?? "";
    mock.requests.push({ method: req.method ?? "GET", path: url.pathname, query: url.search, authorization: auth, body: await readBody(req) });
    if (mock.busy) {
      send(res, 503, { error: "The service is busy right now. Try again later." });
      return;
    }

    // The token service: a personal API key becomes a bearer JWT.
    if (url.pathname === "/personalapitoken-service/personal-api/personal-api-key/token" && req.method === "POST") {
      const key = auth.match(/^ApiKey\s+(\S.*)$/)?.[1]?.trim();
      if (mock.denyKey || !key || !mock.keys.includes(key)) {
        send(res, 401, { error: "invalid_api_key", error_description: "The personal API key is not valid (expired or revoked)." });
        return;
      }
      const token = fakeJwt({ nowMs: now(), ttlS, claims: { user: mock.username, key: keyFingerprint(key) } });
      issued.set(token, { token, expiresAt: fakeJwtExpiresAt(token) });
      mock.tokenExchanges++;
      send(res, 200, token, { "content-type": "text/plain; charset=utf-8" });
      return;
    }

    // Data endpoints: a valid, unexpired bearer token issued for a known key.
    const bearer = auth.match(/^Bearer\s+(\S+)$/)?.[1];
    const token = bearer ? issued.get(bearer) : undefined;
    if (!token || mock.refuseTokens || (token.expiresAt !== undefined && token.expiresAt <= now())) {
      send(res, 401, { error: "token_refused", error_description: "The token is no longer valid. Exchange the personal API key again." });
      return;
    }

    void handleData(url, res, data, tz, activities);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return mock;
}

/** One demo activity (the search row and the detail). */
type DemoActivity = { wire: WireActivity; detail: WireActivityDetail };

/** The data endpoints (the bearer token has been checked already). */
function handleData(
  url: URL,
  res: ServerResponse,
  data: DemoData,
  tz: string,
  activities: Map<number, DemoActivity>,
): void {
  const p = url.pathname;
  const q = (name: string) => url.searchParams.get(name) ?? undefined;
  /** The calendar dates with a row, inside the requested range (sorted). */
  const dates = (from?: string, to?: string): string[] => {
    const out: string[] = [];
    for (const date of data.days.keys()) if (inRange(date, from, to)) out.push(date);
    return out.sort();
  };
  const daysIn = (from?: string, to?: string): DemoDay[] => dates(from, to).map((d) => data.days.get(d)!);
  const pathRange = (prefix: string): [string, string] | undefined => {
    const m = p.match(new RegExp(`^${prefix}/(\\d{4}-\\d{2}-\\d{2})/(\\d{4}-\\d{2}-\\d{2})$`));
    return m ? [m[1]!, m[2]!] : undefined;
  };

  if (p === "/activitylist-service/activities/search/activities") {
    let rows = [...activities.values()].map((a) => a.wire);
    const start = q("startDate");
    const end = q("endDate");
    if (start || end) {
      rows = rows.filter((a) => {
        const date = activityDate(a, tz);
        return date !== undefined && inRange(date, start, end);
      });
    }
    const type = q("activityType");
    if (type) rows = rows.filter((a) => a.activityType?.typeKey === type);
    const search = q("search");
    if (search) {
      const needle = search.toLowerCase();
      rows = rows.filter((a) => (a.activityName ?? "").toLowerCase().includes(needle));
    }
    const favorite = q("favorite");
    if (favorite !== undefined) rows = rows.filter((a) => String(!!a.favorite) === favorite);
    const asc = q("sortOrder")?.toLowerCase() === "asc";
    const byDate = (a: WireActivity) => a.startTimeGMT ?? a.startTimeLocal ?? "";
    rows.sort((a, b) => byDate(a)!.localeCompare(byDate(b)!));
    if (!asc) rows.reverse();
    const limitRaw = q("limit");
    if (limitRaw !== undefined && limitRaw !== "" && Number.isInteger(Number(limitRaw))) rows = rows.slice(0, Number(limitRaw));
    send(res, 200, rows);
    return;
  }

  const activityMatch = p.match(/^\/activity-service\/activity\/(\d+)(\/workouts)?$/);
  if (activityMatch) {
    const a = activities.get(Number(activityMatch[1]));
    if (!a) {
      send(res, 404, { error: "not_found", error_description: `No activity ${activityMatch[1]}` });
      return;
    }
    send(res, 200, activityMatch[2] ? [] : a.detail);
    return;
  }

  const downloadMatch = p.match(/^\/download-service\/files\/activity\/(\d+)$/);
  if (downloadMatch) {
    if (!activities.has(Number(downloadMatch[1]))) {
      send(res, 404, { error: "not_found", error_description: `No file for the activity ${downloadMatch[1]}` });
      return;
    }
    send(res, 200, zipWithFit(Number(downloadMatch[1]), fitLike(Number(downloadMatch[1]))), { "content-type": "application/octet-stream" });
    return;
  }

  if (p === "/usersummary-service/v2/dailysummaries") {
    const rows: WireDailySummary[] = daysIn(q("startDate"), q("endDate")).map((d) => d.summary);
    send(res, 200, rows);
    return;
  }

  if (p === "/sleep-service/sleep/dailySleepSummariesByDate") {
    const rows: WireSleep[] = daysIn(q("startDate"), q("endDate")).map((d) => d.sleep);
    send(res, 200, rows);
    return;
  }

  if (p.startsWith("/usersummary-service/stats/steps/daily/")) {
    const range = pathRange("/usersummary-service/stats/steps/daily");
    if (!range) return void send(res, 400, { error: "bad_date_range" });
    const rows: WireSteps[] = daysIn(range[0], range[1]).map((d) => d.steps);
    send(res, 200, rows);
    return;
  }

  if (p.startsWith("/usersummary-service/stats/stress/daily/")) {
    const range = pathRange("/usersummary-service/stats/stress/daily");
    if (!range) return void send(res, 400, { error: "bad_date_range" });
    const rows = daysIn(range[0], range[1]).map((d) => d.stress);
    send(res, 200, rows);
    return;
  }

  if (p === "/wellness-service/wellness/dailyHeartRate") {
    const day = q("date") ? data.days.get(q("date")!) : undefined;
    if (!day) {
      send(res, 404, { error: "not_found", error_description: "No heart rate for that date." });
      return;
    }
    send(res, 200, day.heartRate);
    return;
  }

  if (p === "/wellness-service/wellness/bodyBattery/reports/daily") {
    const rows: WireBodyBattery[] = daysIn(q("startDate"), q("endDate")).map((d) => d.bodyBattery);
    send(res, 200, rows);
    return;
  }

  if (p.startsWith("/hrv-service/hrv/daily/")) {
    const range = pathRange("/hrv-service/hrv/daily");
    if (!range) return void send(res, 400, { error: "bad_date_range" });
    const rows: WireHrvSummary[] = daysIn(range[0], range[1]).map((d) => d.hrv);
    send(res, 200, { hrvSummaries: rows });
    return;
  }

  if (p.startsWith("/weight-service/weight/all/")) {
    const range = pathRange("/weight-service/weight/all");
    if (!range) return void send(res, 400, { error: "bad_date_range" });
    const rows = daysIn(range[0], range[1])
      .map((d) => d.weight)
      .filter((w): w is WireWeight => w !== null);
    send(res, 200, rows);
    return;
  }

  if (p.startsWith("/metrics-service/metrics/maxmet/daily/")) {
    const range = pathRange("/metrics-service/metrics/maxmet/daily");
    if (!range) return void send(res, 400, { error: "bad_date_range" });
    const rows = daysIn(range[0], range[1])
      .map((d) => d.vo2max)
      .filter((v): v is WireVo2Max => v !== null);
    send(res, 200, rows);
    return;
  }

  if (p.startsWith("/fitnessage-service/fitnessage/v2/")) {
    const date = p.slice("/fitnessage-service/fitnessage/v2/".length);
    if (date < data.firstDate || date > data.lastDate) {
      send(res, 404, { error: "not_found" });
      return;
    }
    const row: WireFitnessAge = data.fitnessAge;
    send(res, 200, row);
    return;
  }

  if (p === "/userprofile-service/userprofile/settings") {
    send(res, 200, data.settings);
    return;
  }

  send(res, 404, { error: `unknown endpoint ${p}` });
}
