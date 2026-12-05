import { afterEach, describe, expect, it } from "vitest";
import { dateWindows, GarminApi, MAX_FILE_BYTES, type GarminApiOptions, WINDOWS } from "../../src/garmin/api.js";
import type { GarminEndpoints } from "../../src/garmin/endpoints.js";
import { GarminHttpError } from "../../src/garmin/http.js";
import { CallLimiter } from "../../src/garmin/limiter.js";
import { GarminTokenManager, keyFingerprint, TOKEN_PATH, type StoredGarminToken, type TokenSink } from "../../src/garmin/token.js";
import { addDays, todayInZone } from "../../src/util/dates.js";
import { NotFoundError, UserFacingError } from "../../src/util/errors.js";
import { VERSION } from "../../src/version.js";
import {
  fakeJwt,
  jsonResponse,
  MOCK_DATA_DAYS,
  MOCK_KEY,
  MOCK_TIME_ZONE,
  MOCK_TOKEN_TTL_S,
  refusedError,
  scriptedFetch,
  startMockGarmin,
  timeoutError,
  tokenResponse,
  type FetchResponder,
  type MockGarmin,
  type MockGarminOptions,
  type MockRequest,
  type RecordedFetch,
} from "../helpers/mock-garmin.js";

const T0 = 1_800_000_000_000;
const API_URL = "https://api.test";
const ENDPOINTS: GarminEndpoints = { apiUrl: API_URL };
const KEY = MOCK_KEY;

const isToken = (r: RecordedFetch) => r.url.startsWith(`${API_URL}${TOKEN_PATH}`);
const query = (r: RecordedFetch) => Object.fromEntries(new URL(r.url).searchParams);

function recordingSink(): TokenSink & { saved: StoredGarminToken[]; invalidated: string[] } {
  const saved: StoredGarminToken[] = [];
  const invalidated: string[] = [];
  return { saved, invalidated, save: (t) => void saved.push(t), invalid: (r) => void invalidated.push(r) };
}

/**
 * A GarminApi on a scripted fetch: the token manager starts with a valid stored token, and the
 * token service answers every exchange with a fresh token (a distinct JWT each time).
 */
function api(responder: FetchResponder, extra: Partial<GarminApiOptions> = {}) {
  const access = fakeJwt({ nowMs: T0 });
  let n = 0;
  const m = scriptedFetch((req) => (isToken(req) ? tokenResponse(fakeJwt({ nowMs: T0, claims: { n: ++n } })) : responder(req, 0)));
  const sink = recordingSink();
  const manager = new GarminTokenManager({
    apiKey: KEY,
    endpoints: ENDPOINTS,
    storedToken: { accessToken: access, keyFingerprint: keyFingerprint(KEY) },
    fetch: m.fetch,
    sink,
    backoffMs: 0,
    now: () => T0 + 1_000,
  });
  const waits: number[] = [];
  const a = new GarminApi({
    token: manager,
    endpoints: ENDPOINTS,
    fetch: m.fetch,
    backoffMs: 0,
    sleep: async (ms) => void waits.push(ms),
    ...extra,
  });
  return { api: a, requests: m.requests, sink, manager, access, waits };
}

async function failure(p: Promise<unknown>): Promise<Error> {
  const e = await p.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(e).toBeInstanceOf(UserFacingError);
  return e as Error;
}

/** A 2xx answer whose body breaks after the first bytes (a socket that closed). */
function brokenBody(
  status: number,
  error: Error = Object.assign(new TypeError("terminated"), { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) }),
): Response {
  let sent = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!sent) {
        sent = true;
        controller.enqueue(new TextEncoder().encode('{"error":null,"payl'));
        return;
      }
      controller.error(error);
    },
  });
  return new Response(body, { status, headers: { "content-type": "application/json" } });
}

describe("GarminApi requests", () => {
  it("sends the bearer token, Accept and the User-Agent, and the query parameters", async () => {
    const { api: a, requests, access } = api(() =>
      jsonResponse([{ activityId: 123, activityName: "Run" }, { activityId: "nope" }, "junk"]),
    );
    const rows = await a.listActivities({
      start: 10,
      limit: 10,
      startDate: "2026-01-01",
      endDate: "2026-01-31",
      activityType: "Running",
      search: "morning",
      sortOrder: "desc",
      favorite: 1,
    });
    expect(rows).toEqual([{ activityId: 123, activityName: "Run" }]);
    const req = requests[0]!;
    expect(req.method).toBe("GET");
    expect(req.url.split("?")[0]).toBe(`${API_URL}/activitylist-service/activities/search/activities`);
    expect(query(req)).toEqual({
      start: "10",
      limit: "10",
      startDate: "2026-01-01",
      endDate: "2026-01-31",
      activityType: "Running",
      search: "morning",
      sortOrder: "desc",
      favorite: "1",
    });
    expect(req.headers.authorization).toBe(`Bearer ${access}`);
    expect(req.headers.accept).toBe("application/json");
    expect(req.headers["user-agent"]).toBe(`garmin-mcp/${VERSION}`);
    expect(req.body).toBeUndefined();
    // Parameters that are not given are left out.
    await a.listActivities({ start: 0, limit: 5, sortBy: "startTimeGMT" });
    expect(query(requests[1]!)).toEqual({ start: "0", limit: "5", sortBy: "startTimeGMT" });
    expect(requests.filter(isToken)).toHaveLength(0); // the stored token is still fresh
  });

  it("reads an activity and its workouts, and maps the 404", async () => {
    const detail = { activityId: 42, activityName: "Run", summaryDTO: { duration: 3600, distance: 8000 } };
    const { api: a, requests } = api((req) => (req.url.includes("/workouts") ? jsonResponse([{ id: "w1" }, "junk"]) : jsonResponse(detail)));
    expect(await a.getActivity(42)).toEqual(detail);
    expect(await a.getActivityWorkouts(42)).toEqual([{ id: "w1" }]);
    expect(requests.map((r) => new URL(r.url).pathname)).toEqual(["/activity-service/activity/42", "/activity-service/activity/42/workouts"]);
    const missing = api(() => new Response("", { status: 404 }));
    const e = await failure(missing.api.getActivity(99));
    expect(e).toBeInstanceOf(NotFoundError);
    expect(e.message).toBe("Garmin has no activity with the id 99 for this account.");
    await expect(missing.api.getActivityWorkouts(99)).rejects.toThrow("Garmin has no activity with the id 99 for this account.");
    const empty = api(() => new Response("", { status: 200 }));
    await expect(empty.api.getActivity(42)).rejects.toThrow("Garmin answered the activity 42 with an empty body.");
  });

  it("downloads the activity file as bytes", async () => {
    const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
    const { api: a, requests } = api(() => new Response(bytes, { status: 200, headers: { "content-type": "application/zip" } }));
    expect((await a.downloadActivity(42)).equals(bytes)).toBe(true);
    expect(requests[0]!.url).toBe(`${API_URL}/download-service/files/activity/42`);
    expect(requests[0]!.headers.accept).toBe("application/octet-stream");
    expect(MAX_FILE_BYTES).toBe(20 * 1024 * 1024);
    const missing = api(() => new Response("", { status: 404 }));
    await expect(missing.api.downloadActivity(42)).rejects.toThrow("Garmin has no file for the activity 42.");
  });

  it("reads the daily endpoints, the range in the query or in the path", async () => {
    const sum = api(() => jsonResponse([{ calendarDate: "2026-01-01" }, { calendarDate: "2026-01-02" }]));
    expect(await sum.api.dailySummaries("2026-01-01", "2026-01-02")).toEqual([{ calendarDate: "2026-01-01" }, { calendarDate: "2026-01-02" }]);
    expect(sum.requests[0]!.url.split("?")[0]).toBe(`${API_URL}/usersummary-service/v2/dailysummaries`);
    expect(query(sum.requests[0]!)).toEqual({ startDate: "2026-01-01", endDate: "2026-01-02" });
    const wrapped = api(() => jsonResponse({ data: [{ calendarDate: "2026-01-01" }] }));
    expect(await wrapped.api.dailySummaries("2026-01-01", "2026-01-01")).toEqual([{ calendarDate: "2026-01-01" }]);
    const sleep = api(() => jsonResponse([]));
    await sleep.api.sleep("2026-01-01", "2026-01-02");
    expect(sleep.requests[0]!.url.split("?")[0]).toBe(`${API_URL}/sleep-service/sleep/dailySleepSummariesByDate`);
    const steps = api(() => jsonResponse([]));
    await steps.api.steps("2026-01-01", "2026-01-02");
    expect(steps.requests[0]!.url).toBe(`${API_URL}/usersummary-service/stats/steps/daily/2026-01-01/2026-01-02`);
    const stress = api(() => jsonResponse([]));
    await stress.api.stress("2026-01-01", "2026-01-02");
    expect(stress.requests[0]!.url).toBe(`${API_URL}/usersummary-service/stats/stress/daily/2026-01-01/2026-01-02`);
    const hrv = api(() => jsonResponse({ hrvSummaries: [{ calendarDate: "2026-01-01" }] }));
    expect(await hrv.api.hrv("2026-01-01", "2026-01-02")).toEqual([{ calendarDate: "2026-01-01" }]);
    expect(hrv.requests[0]!.url).toBe(`${API_URL}/hrv-service/hrv/daily/2026-01-01/2026-01-02`);
    const weight = api(() => jsonResponse([{ calendarDate: "2026-01-01" }]));
    expect(await weight.api.weight("2026-01-01", "2026-01-02")).toEqual([{ calendarDate: "2026-01-01" }]);
    const vo2 = api(() => jsonResponse([{ generic: { calendarDate: "2026-01-01" } }]));
    expect(await vo2.api.vo2max("2026-01-01", "2026-01-02")).toHaveLength(1);
    expect(vo2.requests[0]!.url).toBe(`${API_URL}/metrics-service/metrics/maxmet/daily/2026-01-01/2026-01-02`);
    const bb = api(() => jsonResponse([{ date: "2026-01-01" }]));
    expect(await bb.api.bodyBattery("2026-01-01", "2026-01-02")).toEqual([{ date: "2026-01-01" }]);
    expect(bb.requests[0]!.url.split("?")[0]).toBe(`${API_URL}/wellness-service/wellness/bodyBattery/reports/daily`);
  });

  it("reads a single date for heart rate and fitness age, and the profile settings", async () => {
    const hr = api(() => jsonResponse({ calendarDate: { date: "2026-01-01" }, restingHeartRate: 55 }));
    expect(await hr.api.heartRate("2026-01-01")).toEqual({ calendarDate: { date: "2026-01-01" }, restingHeartRate: 55 });
    expect(hr.requests[0]!.url.split("?")[0]).toBe(`${API_URL}/wellness-service/wellness/dailyHeartRate`);
    expect(query(hr.requests[0]!)).toEqual({ date: "2026-01-01" });
    const noHr = api(() => new Response("", { status: 200 }));
    expect(await noHr.api.heartRate("2026-01-01")).toBeNull();
    const age = api(() => jsonResponse({ fitnessAge: 35 }));
    expect(await age.api.fitnessAge("2026-01-01")).toEqual({ fitnessAge: 35 });
    expect(age.requests[0]!.url).toBe(`${API_URL}/fitnessage-service/fitnessage/v2/2026-01-01`);
    const noAge = api(() => new Response("", { status: 200 }));
    expect(await noAge.api.fitnessAge("2026-01-01")).toBeNull();
    // A date without data is a 404, which is an error.
    const missing = api(() => new Response("", { status: 404 }));
    await expect(missing.api.heartRate("2026-01-01")).rejects.toThrow("Garmin did not find the heart rate data.");
    await expect(missing.api.fitnessAge("2026-01-01")).rejects.toThrow("Garmin did not find the fitness age.");
    const s = api(() => jsonResponse({ displayName: "Alex", timeZone: "Europe/Zurich" }));
    expect(await s.api.settings()).toEqual({ displayName: "Alex", timeZone: "Europe/Zurich" });
    expect(s.requests[0]!.url).toBe(`${API_URL}/userprofile-service/userprofile/settings`);
    const sEmpty = api(() => new Response("", { status: 200 }));
    await expect(sEmpty.api.settings()).rejects.toThrow("Garmin answered the profile settings with an empty body.");
  });
});

describe("windowing", () => {
  it("uses the endpoint windows of the Personal API", () => {
    expect(WINDOWS).toEqual({ dailysummaries: 366, sleep: 31, steps: 28, stress: 28, bodyBattery: 31, hrv: 31, weight: 364, vo2max: 31 });
  });

  it("splits a range into windows, both ends inclusive", () => {
    expect(dateWindows("2026-01-01", "2026-01-05", 31)).toEqual([["2026-01-01", "2026-01-05"]]);
    expect(dateWindows("2026-01-01", "2026-01-31", 31)).toEqual([["2026-01-01", "2026-01-31"]]);
    expect(dateWindows("2024-01-01", "2024-12-31", 366)).toEqual([["2024-01-01", "2024-12-31"]]);
    expect(dateWindows("2026-01-01", "2026-06-01", 31)).toEqual([
      ["2026-01-01", "2026-01-31"],
      ["2026-02-01", "2026-03-03"],
      ["2026-03-04", "2026-04-03"],
      ["2026-04-04", "2026-05-04"],
      ["2026-05-05", "2026-06-01"],
    ]);
    expect(dateWindows("2026-01-01", "2026-01-03", 1)).toEqual([
      ["2026-01-01", "2026-01-01"],
      ["2026-01-02", "2026-01-02"],
      ["2026-01-03", "2026-01-03"],
    ]);
  });

  it("returns no windows for an inverted or degenerate range", () => {
    expect(dateWindows("2026-01-10", "2026-01-01", 31)).toEqual([]);
    expect(dateWindows("2026-01-01", "2026-01-01", 0)).toEqual([]);
  });

  it("gives up on a range that is too large", () => {
    expect(() => dateWindows("2026-01-01", "2030-01-01", 1)).toThrow("The date range is too large.");
  });

  it("splits a 400-day range of daily summaries into two requests", async () => {
    const from = "2026-01-01";
    const to = addDays(from, 399);
    const windows: Array<[string, string]> = [];
    const { api: a, requests } = api((req) => {
      const q = query(req);
      windows.push([q.startDate!, q.endDate!]);
      return jsonResponse([{ calendarDate: q.startDate }]);
    });
    const rows = await a.dailySummaries(from, to);
    expect(windows).toEqual([
      [from, addDays(from, 365)],
      [addDays(from, 366), to],
    ]);
    expect(requests).toHaveLength(2);
    expect(rows.map((r) => r.calendarDate)).toEqual([from, addDays(from, 366)]);
  });

  it("splits a 100-day sleep range into four requests of at most 31 days", async () => {
    const from = "2026-01-01";
    const to = addDays(from, 99);
    const windows: Array<[string, string]> = [];
    const { api: a, requests } = api((req) => {
      const q = query(req);
      windows.push([q.startDate!, q.endDate!]);
      return jsonResponse([{ calendarDate: q.startDate }]);
    });
    const rows = await a.sleep(from, to);
    expect(windows).toEqual([
      ["2026-01-01", "2026-01-31"],
      ["2026-02-01", "2026-03-03"],
      ["2026-03-04", "2026-04-03"],
      ["2026-04-04", "2026-04-10"],
    ]);
    expect(requests).toHaveLength(4);
    expect(rows).toHaveLength(4);
  });

  it("puts the path windows of a 100-day steps range on the URL", async () => {
    const from = "2026-01-01";
    const to = addDays(from, 99);
    const { api: a, requests } = api(() => jsonResponse([]));
    await a.steps(from, to);
    expect(requests.map((r) => r.url)).toEqual([
      `${API_URL}/usersummary-service/stats/steps/daily/${from}/${addDays(from, 27)}`,
      `${API_URL}/usersummary-service/stats/steps/daily/${addDays(from, 28)}/${addDays(from, 55)}`,
      `${API_URL}/usersummary-service/stats/steps/daily/${addDays(from, 56)}/${addDays(from, 83)}`,
      `${API_URL}/usersummary-service/stats/steps/daily/${addDays(from, 84)}/${to}`,
    ]);
  });
});

describe("GarminApi sign-in rules", () => {
  it("reissues the token once on HTTP 401 and sends the request again", async () => {
    let calls = 0;
    const { api: a, requests, sink, access } = api(() => (++calls === 1 ? jsonResponse({ error: "token_refused" }, 401) : jsonResponse([])));
    expect(await a.listActivities({ start: 0, limit: 5 })).toEqual([]);
    expect(requests.map((r) => new URL(r.url).pathname)).toEqual([
      "/activitylist-service/activities/search/activities",
      TOKEN_PATH,
      "/activitylist-service/activities/search/activities",
    ]);
    expect(requests[0]!.headers.authorization).toBe(`Bearer ${access}`);
    expect(requests[2]!.headers.authorization).not.toBe(`Bearer ${access}`);
    expect(sink.saved).toHaveLength(1);
    expect(sink.saved[0]!.accessToken).not.toBe(access);
  });

  it("maps a second 401 to the invalid key message", async () => {
    const { api: a, requests } = api(() => new Response("", { status: 401 }));
    const e = (await failure(a.listActivities({ start: 0, limit: 5 }))) as GarminHttpError;
    expect(e.kind).toBe("invalid_key");
    expect(e.status).toBe(401);
    expect(e.message).toBe(
      "Garmin refused the token even after a fresh one (HTTP 401). The personal API key is no longer valid. Create a new personal API key on connect.garmin.com (settings, personal API token). Connect Garmin again.",
    );
    expect(requests).toHaveLength(3);
  });

  it("does not reissue when the 401 is a rate limit", async () => {
    const a = api(() => jsonResponse({ message: "RateLimitExceeded" }, 401, { "retry-after": "90" }));
    const e = (await failure(a.api.listActivities({ start: 0, limit: 5 }))) as GarminHttpError;
    expect(e.kind).toBe("rate_limit");
    expect(e.message).toBe("Garmin's rate limit for this key is reached (HTTP 401). Try again in 90 seconds.");
    expect(a.requests).toHaveLength(1);
    const b = api(() => jsonResponse({ detail: "quota exceeded" }, 401));
    const e2 = (await failure(b.api.listActivities({ start: 0, limit: 5 }))) as GarminHttpError;
    expect(e2.kind).toBe("rate_limit");
    expect(e2.message).toBe("Garmin's rate limit for this key is reached (HTTP 401). Try again later.");
    expect(b.requests).toHaveLength(1);
  });

  it("fails the call without a data request when the key is refused", async () => {
    const m = scriptedFetch((req) => (isToken(req) ? jsonResponse({ error: "invalid_api_key" }, 401) : new Response("never sent", { status: 200 })));
    const sink = recordingSink();
    const manager = new GarminTokenManager({ apiKey: KEY, endpoints: ENDPOINTS, fetch: m.fetch, sink, backoffMs: 0, now: () => T0 });
    const a = new GarminApi({ token: manager, endpoints: ENDPOINTS, fetch: m.fetch, backoffMs: 0 });
    const e = await failure(a.listActivities({ start: 0, limit: 5 }));
    expect(e.message).toMatch(/key is no longer valid/);
    expect(m.requests).toHaveLength(1); // only the token exchange
    expect(sink.invalidated).toHaveLength(1);
    await expect(a.listActivities({ start: 0, limit: 5 })).rejects.toThrow(/key is no longer valid/);
    expect(m.requests).toHaveLength(1); // in the cool-down: nothing is sent
  });
});

describe("GarminApi errors and retries", () => {
  it("maps 403, 404 and 400", async () => {
    const forbidden = api(() => new Response("", { status: 403 }));
    const f = (await failure(forbidden.api.sleep("2026-01-01", "2026-01-02"))) as GarminHttpError;
    expect(f.kind).toBe("http");
    expect(f.status).toBe(403);
    expect(f.message).toBe(
      "Garmin refused the sleep data (HTTP 403). The key may not be allowed to read this data for this account, or the account's region does not match this host (use GARMIN_API_URL to point at the right Garmin host).",
    );
    expect(forbidden.requests).toHaveLength(1);
    const limited = api(() => new Response("", { status: 403, headers: { "retry-after": "60" } }));
    const l = (await failure(limited.api.sleep("2026-01-01", "2026-01-02"))) as GarminHttpError;
    expect(l.kind).toBe("rate_limit");
    expect(l.message).toBe("Garmin's rate limit for this key is reached (HTTP 403). Try again in 60 seconds.");
    expect(limited.requests).toHaveLength(1);
    const missing = api(() => new Response("gone", { status: 404 }));
    const nf = await failure(missing.api.settings());
    expect(nf).toBeInstanceOf(NotFoundError);
    expect(nf.message).toBe("Garmin did not find the profile settings.");
    const token = fakeJwt({ nowMs: T0 });
    const bad = api(() => jsonResponse({ message: `Type mismatch for ${token}` }, 400));
    const e = await failure(bad.api.dailySummaries("2026-01-01", "2026-01-01"));
    expect(e.message).toMatch(/Garmin says the request is not valid \(the daily summaries, HTTP 400\)\. Garmin said: "Type mismatch for \*\*\*"/);
    expect(e.message).not.toContain(token);
    expect(bad.requests).toHaveLength(1);
  });

  it("tries a read again on 429 with a Retry-After, and gives up after 3 tries", async () => {
    let calls = 0;
    const a = api(() => (++calls === 1 ? jsonResponse({}, 429, { "retry-after": "2" }) : jsonResponse([])));
    expect(await a.api.listActivities({ start: 0, limit: 5 })).toEqual([]);
    expect(a.requests).toHaveLength(2);
    expect(a.waits).toEqual([2000]);
    const b = api(() => jsonResponse({}, 429, { "retry-after": "1" }));
    const e = (await failure(b.api.listActivities({ start: 0, limit: 5 }))) as GarminHttpError;
    expect(e.kind).toBe("rate_limit");
    expect(e.message).toBe("Garmin's rate limit for this key is reached (HTTP 429). Try again in 1 second.");
    expect(e.waitMs).toBe(1000);
    expect(b.requests).toHaveLength(3);
    expect(b.waits).toEqual([1000, 1000]);
  });

  it("does not try a 429 without Retry-After again", async () => {
    const a = api(() => jsonResponse({ message: "Rate limit is exceeded." }, 429));
    const e = (await failure(a.api.listActivities({ start: 0, limit: 5 }))) as GarminHttpError;
    expect(e.kind).toBe("rate_limit");
    expect(e.message).toBe("Garmin's rate limit for this key is reached (HTTP 429). Try again later.");
    expect(a.requests).toHaveLength(1);
    expect(a.waits).toEqual([]);
  });

  it("does not wait for a Retry-After longer than 30 s", async () => {
    const a = api(() => jsonResponse({}, 429, { "retry-after": "120" }));
    const e = (await failure(a.api.listActivities({ start: 0, limit: 5 }))) as GarminHttpError;
    expect(e.kind).toBe("rate_limit");
    expect(e.message).toBe("Garmin's rate limit for this key is reached (HTTP 429). Try again in 2 minutes.");
    expect(a.requests).toHaveLength(1);
    expect(a.waits).toEqual([]);
  });

  it("tries a read again on 502, 503 and 504, and never on 500", async () => {
    const busy = api(() => new Response("capacity exceeded", { status: 503 }));
    expect((await failure(busy.api.sleep("2026-01-01", "2026-01-02"))).message).toBe("Garmin is busy right now (HTTP 503, the sleep data). Try again later.");
    expect(busy.requests).toHaveLength(3);
    for (const status of [502, 504]) {
      const gateway = api(() => new Response("", { status }));
      expect((await failure(gateway.api.listActivities({ start: 0, limit: 5 }))).message).toBe(
        `Garmin has a problem right now (HTTP ${status}, the activity list). Try again later.`,
      );
      expect(gateway.requests).toHaveLength(3);
    }
    const server = api(() => new Response("boom", { status: 500 }));
    expect((await failure(server.api.listActivities({ start: 0, limit: 5 }))).message).toBe(
      "Garmin has a problem right now (HTTP 500, the activity list). Try again later.",
    );
    expect(server.requests).toHaveLength(1);
    expect(server.waits).toEqual([]);
  });

  it("tries again only for a connection that never opened", async () => {
    const refused = api(() => {
      throw refusedError();
    });
    const e = (await failure(refused.api.listActivities({ start: 0, limit: 5 }))) as GarminHttpError;
    expect(e.kind).toBe("network");
    expect(e.message).toBe("Could not reach Garmin (the activity list). Check the network and try again later.");
    expect(e.sent).toBe(false);
    expect(refused.requests).toHaveLength(3);
  });

  it("tries a timed-out read again at most once", async () => {
    const slow = api(() => Promise.reject(timeoutError()));
    const e = (await failure(slow.api.listActivities({ start: 0, limit: 5 }))) as GarminHttpError;
    expect(e.kind).toBe("timeout");
    expect(e.message).toBe("Garmin did not answer within 20 s (the activity list). Try again later.");
    expect(slow.requests).toHaveLength(2);
    let calls = 0;
    const once = api(() => (++calls === 1 ? Promise.reject(timeoutError()) : jsonResponse([])));
    expect(await once.api.listActivities({ start: 0, limit: 5 })).toEqual([]);
    expect(once.requests).toHaveLength(2);
  });

  it("tries a read again when the connection breaks while the answer downloads", async () => {
    let calls = 0;
    const a = api(() => (++calls === 1 ? brokenBody(200) : jsonResponse([])));
    expect(await a.api.listActivities({ start: 0, limit: 5 })).toEqual([]);
    expect(a.requests).toHaveLength(2);
    const broken = api(() => brokenBody(200));
    const e = (await failure(broken.api.listActivities({ start: 0, limit: 5 }))) as GarminHttpError;
    expect(e.kind).toBe("network");
    expect(e.message).toBe("The connection to Garmin broke (the activity list). Try again later.");
    expect(broken.requests).toHaveLength(3);
    // The download is one try only: a broken body is a one-shot error.
    const dl = api(() => brokenBody(200));
    const d = (await failure(dl.api.downloadActivity(42))) as GarminHttpError;
    expect(d.kind).toBe("network");
    expect(d.message).toBe("The connection to Garmin broke (the activity file). Try again later.");
    expect(dl.requests).toHaveLength(1);
    // A body that stops in a timeout counts as a timeout: one retry, the request reached Garmin.
    const stalled = api(() => brokenBody(200, timeoutError()));
    const t = (await failure(stalled.api.listActivities({ start: 0, limit: 5 }))) as GarminHttpError;
    expect(t.kind).toBe("timeout");
    expect(t.message).toBe("Garmin stopped answering (the activity list). Try again later.");
    expect(stalled.requests).toHaveLength(2);
  });

  it("refuses an activity file above 20 MB from its content-length, without downloading it", async () => {
    let pulled = 0;
    const a = api(() => {
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled++;
          controller.enqueue(new Uint8Array(1024 * 1024));
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "application/zip", "content-length": String(21 * 1024 * 1024) } });
    });
    const e = (await failure(a.api.downloadActivity(42))) as GarminHttpError;
    expect(e.kind).toBe("too_large");
    expect(e.message).toBe("The answer from Garmin (the activity file) is larger than 20 MB, more than this server reads.");
    expect(a.requests).toHaveLength(1);
    expect(pulled).toBeLessThanOrEqual(1);
    // Exactly 20 MB is read.
    const ok = api(() => new Response(new Uint8Array(20 * 1024 * 1024), { status: 200, headers: { "content-type": "application/zip" } }));
    expect((await ok.api.downloadActivity(42)).length).toBe(20 * 1024 * 1024);
  });

  it("asks the call limiter before every data request it sends, retries included, but not for the token exchange", async () => {
    const keys: string[] = [];
    class Counting extends CallLimiter {
      override async acquire(key: string): Promise<void> {
        keys.push(key);
      }
    }
    let calls = 0;
    const { api: a, requests } = api(
      () => {
        calls++;
        if (calls === 1) return new Response("", { status: 503 });
        if (calls === 2) return jsonResponse({ error: "token_refused" }, 401);
        return jsonResponse([]);
      },
      { limiter: new Counting({ perMinute: 10 }), limiterKey: "user-1" },
    );
    expect(await a.listActivities({ start: 0, limit: 5 })).toEqual([]);
    expect(requests.map((r) => new URL(r.url).pathname)).toEqual([
      "/activitylist-service/activities/search/activities",
      "/activitylist-service/activities/search/activities",
      TOKEN_PATH,
      "/activitylist-service/activities/search/activities",
    ]);
    expect(keys).toEqual(["user-1", "user-1", "user-1"]);
  });

  it("fails without a request when the limiter says no", async () => {
    const limiter = new CallLimiter({ perMinute: 0, perKeyPerDay: 1, now: () => T0 });
    const { api: a, requests } = api(() => jsonResponse([]), { limiter, limiterKey: "user-1" });
    expect(await a.listActivities({ start: 0, limit: 5 })).toEqual([]);
    const e = (await failure(a.listActivities({ start: 0, limit: 5 }))) as GarminHttpError;
    expect(e.kind).toBe("rate_limit");
    expect(e.sent).toBe(false);
    expect(e.message).toBe("You reached this service's daily limit of 1 Garmin requests for your account. Try again tomorrow.");
    expect(requests).toHaveLength(1);
  });

  it("a rate limit answer blocks every request of that key until the wait is over, not other keys", async () => {
    let now = T0;
    const limiter = new CallLimiter({ perMinute: 0, now: () => now });
    const a = api(() => jsonResponse({}, 429, { "retry-after": "60" }), { limiter, limiterKey: "user-1" });
    const e = (await failure(a.api.listActivities({ start: 0, limit: 5 }))) as GarminHttpError;
    expect(e.kind).toBe("rate_limit");
    expect(e.waitMs).toBe(60_000);
    // Another key: not blocked, the request goes out while the wait runs.
    const other = api(() => jsonResponse([]), { limiter, limiterKey: "user-2" });
    now += 30_000;
    expect(await other.api.listActivities({ start: 0, limit: 5 })).toEqual([]);
    expect(other.requests).toHaveLength(1);
    // The limited key: refused at once, nothing is sent.
    const limited = api(() => jsonResponse([]), { limiter, limiterKey: "user-1" });
    const refused = (await failure(limited.api.listActivities({ start: 0, limit: 5 }))) as GarminHttpError;
    expect(refused.sent).toBe(false);
    expect(refused.message).toBe("Garmin's call limit for this service is reached. Try again in 30 seconds.");
    expect(limited.requests).toHaveLength(0);
    // When the wait is over, requests of that key go out again.
    now += 30_000;
    expect(await limited.api.listActivities({ start: 0, limit: 5 })).toEqual([]);
    expect(limited.requests).toHaveLength(1);
  });

  it("never shows the key or the token in an error", async () => {
    const { api: a, access } = api(() => jsonResponse({ message: `bad request: Bearer ${access} key ${KEY}` }, 400));
    const e = await failure(a.listActivities({ start: 0, limit: 5 }));
    expect(e.message).not.toContain(access);
    expect(e.message).not.toContain(KEY);
    expect(e.message).toContain("***");
  });
});

describe("mock Garmin server (real HTTP)", () => {
  let mock: MockGarmin | undefined;

  // A fixed clock for the demo data and the tokens.
  const NOW = T0;
  const TODAY = todayInZone(MOCK_TIME_ZONE, new Date(NOW));
  const FIRST = addDays(TODAY, -(MOCK_DATA_DAYS - 1));

  afterEach(async () => {
    await mock?.close();
    mock = undefined;
  });

  /** A token manager and a GarminApi that talk to the mock on the fixed clock. */
  async function mockApi(options: MockGarminOptions = {}, extra: Partial<GarminApiOptions> = {}) {
    const m = await startMockGarmin({ now: () => NOW, ...options });
    mock = m;
    const sink = recordingSink();
    const manager = new GarminTokenManager({
      apiKey: MOCK_KEY,
      endpoints: { apiUrl: m.url },
      now: () => NOW,
      backoffMs: 0,
      sink,
    });
    const a = new GarminApi({ token: manager, endpoints: { apiUrl: m.url }, backoffMs: 0, ...extra });
    return { mock: m, api: a, manager, sink };
  }

  it("exchanges the key once and reuses the token", async () => {
    const { mock: m, api: a, sink } = await mockApi();
    await a.listActivities({ start: 0, limit: 5 });
    expect(m.tokenExchanges).toBe(1);
    expect(m.requests[0]!.method).toBe("POST");
    expect(m.requests[0]!.path).toBe(TOKEN_PATH);
    expect(m.requests[0]!.authorization).toBe(`ApiKey ${MOCK_KEY}`);
    expect(m.requests[1]!.authorization).toMatch(/^Bearer /);
    await a.listActivities({ start: 0, limit: 5 });
    expect(m.tokenExchanges).toBe(1); // the 24-hour token is still fresh
    expect(sink.saved).toHaveLength(1);
    expect(sink.saved[0]!.keyFingerprint).toBe(keyFingerprint(MOCK_KEY));
  });

  it("lists activities and applies the documented filters", async () => {
    const { mock: m, api: a } = await mockApi();
    const all = await a.listActivities({ start: 0, limit: 100, startDate: FIRST, endDate: TODAY, sortOrder: "desc" });
    expect(all.length).toBeGreaterThan(3);
    const demoTypes = new Set(["Running", "Cycling", "Open water swimming", "Hiking", "Strength training", "Trail running", "Mountain biking"]);
    for (const row of all) {
      expect(typeof row.activityId).toBe("number");
      expect(demoTypes.has(row.activityType?.typeKey ?? "")).toBe(true);
    }
    // desc: newest first.
    for (let i = 1; i < all.length; i++) expect(all[i - 1]!.startTimeGMT! >= all[i]!.startTimeGMT!).toBe(true);
    const q = new URL(`${m.url}${m.requests[1]!.query}`);
    expect(q.searchParams.get("startDate")).toBe(FIRST);
    expect(q.searchParams.get("endDate")).toBe(TODAY);
    expect(q.searchParams.get("limit")).toBe("100");
    expect(q.searchParams.get("sortOrder")).toBe("desc");
    // A sport filter.
    const runs = await a.listActivities({ start: 0, limit: 100, startDate: FIRST, endDate: TODAY, activityType: "Running" });
    expect(runs.length).toBeGreaterThan(0);
    for (const row of runs) expect(row.activityType?.typeKey).toBe("Running");
    // A search in the names.
    const searched = await a.listActivities({ start: 0, limit: 100, startDate: FIRST, endDate: TODAY, search: "run" });
    for (const row of searched) expect((row.activityName ?? "").toLowerCase()).toContain("run");
  });

  it("reads one activity, its workouts and its file, and maps the 404", async () => {
    const { api: a } = await mockApi();
    const [first] = await a.listActivities({ start: 0, limit: 1, sortOrder: "desc" });
    const id = first!.activityId!;
    const detail = await a.getActivity(id);
    expect(detail.activityId).toBe(id);
    expect(detail.summaryDTO?.duration).toBeTypeOf("number");
    expect(await a.getActivityWorkouts(id)).toEqual([]);
    const file = await a.downloadActivity(id);
    expect(file[0]).toBe(0x50); // the ZIP magic
    expect(file[1]).toBe(0x4b);
    expect(file.toString("latin1")).toContain(`activity-${id}.fit`);
    await expect(a.getActivity(999_999)).rejects.toBeInstanceOf(NotFoundError);
    await expect(a.getActivity(999_999)).rejects.toThrow("Garmin has no activity with the id 999999 for this account.");
    await expect(a.downloadActivity(999_999)).rejects.toThrow("Garmin has no file for the activity 999999.");
  });

  it("reissues a token the mock does not know, then reads", async () => {
    const m = await startMockGarmin({ now: () => NOW });
    mock = m;
    // A manager that believes it holds a token the mock never issued.
    const manager = new GarminTokenManager({
      apiKey: MOCK_KEY,
      endpoints: { apiUrl: m.url },
      now: () => NOW,
      storedToken: { accessToken: fakeJwt({ nowMs: NOW, claims: { n: 999 } }), keyFingerprint: keyFingerprint(MOCK_KEY) },
    });
    const a = new GarminApi({ token: manager, endpoints: { apiUrl: m.url }, backoffMs: 0 });
    const rows = await a.listActivities({ start: 0, limit: 5 });
    expect(rows.length).toBeGreaterThan(0);
    expect(m.requests.map((r) => r.path)).toEqual([
      "/activitylist-service/activities/search/activities",
      TOKEN_PATH,
      "/activitylist-service/activities/search/activities",
    ]);
  });

  it("gives up with the invalid key message when the mock keeps refusing the token", async () => {
    const { mock: m, api: a } = await mockApi({ refuseTokens: true });
    const e = await failure(a.listActivities({ start: 0, limit: 5 }));
    expect(e).toBeInstanceOf(GarminHttpError);
    expect((e as GarminHttpError).kind).toBe("invalid_key");
    expect(e.message).toMatch(/key is no longer valid/);
    expect(m.tokenExchanges).toBeGreaterThanOrEqual(2); // the token was re-issued, the key is known
  });

  it("a refused key fails the call without a data request", async () => {
    const { mock: m, api: a, sink } = await mockApi({ denyKey: true });
    const e = await failure(a.listActivities({ start: 0, limit: 5 }));
    expect(e.message).toMatch(/key is no longer valid/);
    expect(m.requests).toHaveLength(1); // only the token exchange
    expect(m.requests[0]!.path).toBe(TOKEN_PATH);
    expect(sink.invalidated).toHaveLength(1);
    await expect(a.listActivities({ start: 0, limit: 5 })).rejects.toThrow(/key is no longer valid/);
    expect(m.requests).toHaveLength(1); // in the cool-down
  });

  it("a busy service fails the key exchange", async () => {
    const { mock: m, api: a } = await mockApi({ busy: true });
    const e = await failure(a.listActivities({ start: 0, limit: 5 }));
    expect(e.message).toBe("Garmin's token service is busy right now. Try again later.");
    expect(m.requests).toHaveLength(1); // the exchange; the data call is never sent
  });

  it("splits a long range into windows on the wire", async () => {
    const { mock: m, api: a } = await mockApi();
    const q = (r: MockRequest) => {
      const p = new URL(`${m.url}${r.query}`);
      return [p.searchParams.get("startDate"), p.searchParams.get("endDate")];
    };
    const summaries = await a.dailySummaries(FIRST, addDays(FIRST, 399));
    const ds = m.requests.filter((r) => r.path === "/usersummary-service/v2/dailysummaries");
    expect(ds).toHaveLength(2);
    expect(ds.map(q)).toEqual([
      [FIRST, addDays(FIRST, 365)],
      [addDays(FIRST, 366), addDays(FIRST, 399)],
    ]);
    // Every day with data comes back exactly once.
    const dates = summaries.map((r) => r.calendarDate!).sort();
    expect(dates).toHaveLength(MOCK_DATA_DAYS);
    expect(new Set(dates).size).toBe(MOCK_DATA_DAYS);
    expect(dates[0]).toBe(FIRST);
    expect(dates[dates.length - 1]!).toBe(TODAY);
    const sleep = await a.sleep(FIRST, addDays(FIRST, 99));
    const sl = m.requests.filter((r) => r.path === "/sleep-service/sleep/dailySleepSummariesByDate");
    expect(sl).toHaveLength(4);
    expect(sl.map(q)).toEqual([
      [FIRST, addDays(FIRST, 30)],
      [addDays(FIRST, 31), addDays(FIRST, 61)],
      [addDays(FIRST, 62), addDays(FIRST, 92)],
      [addDays(FIRST, 93), addDays(FIRST, 99)],
    ]);
    expect(sleep).toHaveLength(MOCK_DATA_DAYS); // 92 days of data inside the 100-day range
    const stepRows = await a.steps(FIRST, addDays(FIRST, 99));
    const st = m.requests.filter((r) => r.path.startsWith("/usersummary-service/stats/steps/daily/"));
    expect(st).toHaveLength(4);
    expect(st.map((r) => r.path)).toEqual([
      `/usersummary-service/stats/steps/daily/${FIRST}/${addDays(FIRST, 27)}`,
      `/usersummary-service/stats/steps/daily/${addDays(FIRST, 28)}/${addDays(FIRST, 55)}`,
      `/usersummary-service/stats/steps/daily/${addDays(FIRST, 56)}/${addDays(FIRST, 83)}`,
      `/usersummary-service/stats/steps/daily/${addDays(FIRST, 84)}/${addDays(FIRST, 99)}`,
    ]);
    expect(stepRows).toHaveLength(MOCK_DATA_DAYS);
  });

  it("reads the daily wellness data of the whole span, window by window", async () => {
    const { mock: m, api: a } = await mockApi();
    const summaries = await a.dailySummaries(FIRST, TODAY);
    expect(summaries).toHaveLength(MOCK_DATA_DAYS);
    expect(summaries[0]!.calendarDate).toBe(FIRST);
    const sleep = await a.sleep(FIRST, TODAY);
    expect(sleep).toHaveLength(MOCK_DATA_DAYS);
    expect(sleep[0]!.calendarDate).toBe(FIRST);
    expect(sleep[0]!.sleepTimeSeconds).toBeTypeOf("number");
    const steps = await a.steps(FIRST, TODAY);
    expect(steps).toHaveLength(MOCK_DATA_DAYS);
    expect(steps[0]!.stepGoal).toBe(10000);
    const stress = await a.stress(FIRST, TODAY);
    expect(stress).toHaveLength(MOCK_DATA_DAYS);
    const hr = await a.heartRate(TODAY);
    expect(hr).not.toBeNull();
    expect(hr!.calendarDate).toMatchObject({ date: TODAY, localDate: TODAY });
    expect(hr!.restingHeartRate).toBeTypeOf("number");
    const bb = await a.bodyBattery(FIRST, TODAY);
    expect(bb).toHaveLength(MOCK_DATA_DAYS);
    const hrv = await a.hrv(FIRST, TODAY);
    expect(hrv).toHaveLength(MOCK_DATA_DAYS);
    const weight = await a.weight(FIRST, TODAY);
    expect(weight.length).toBeGreaterThan(MOCK_DATA_DAYS / 2);
    const vo2 = await a.vo2max(FIRST, TODAY);
    expect(vo2.length).toBeGreaterThan(0);
    const age = await a.fitnessAge(TODAY);
    expect(age).toMatchObject({ chronologicalAge: 38, fitnessAge: 35 });
    // The 92-day span in windows: 366- and 364-day endpoints fit in one, the 31-day endpoints
    // split in three (31 + 31 + 30), the 28-day ones in four (28 x 3 + 8).
    const count = (p: string, prefix = false) => m.requests.filter((r) => (prefix ? r.path.startsWith(p) : r.path === p)).length;
    expect(count(TOKEN_PATH)).toBe(1);
    expect(count("/usersummary-service/v2/dailysummaries")).toBe(1);
    expect(count("/sleep-service/sleep/dailySleepSummariesByDate")).toBe(3);
    expect(count("/usersummary-service/stats/steps/daily/", true)).toBe(4);
    expect(count("/usersummary-service/stats/stress/daily/", true)).toBe(4);
    expect(count("/wellness-service/wellness/dailyHeartRate")).toBe(1);
    expect(count("/wellness-service/wellness/bodyBattery/reports/daily")).toBe(3);
    expect(count("/hrv-service/hrv/daily/", true)).toBe(3);
    expect(count("/weight-service/weight/all/", true)).toBe(1);
    expect(count("/metrics-service/metrics/maxmet/daily/", true)).toBe(3);
    expect(count("/fitnessage-service/fitnessage/v2/", true)).toBe(1);
    expect(count("/userprofile-service/userprofile/settings")).toBe(0);
  });

  it("a single date without data is a 404", async () => {
    const { api: a } = await mockApi();
    await expect(a.heartRate(addDays(FIRST, -10))).rejects.toThrow("Garmin did not find the heart rate data.");
    await expect(a.fitnessAge(addDays(FIRST, -10))).rejects.toThrow("Garmin did not find the fitness age.");
  });

  it("reads the profile settings of the connected account", async () => {
    const { api: a } = await mockApi({ username: "Testy McTest" });
    const s = await a.settings();
    expect(s).toMatchObject({ displayName: "Testy McTest", timeZone: MOCK_TIME_ZONE, measurementSystem: "METRIC" });
    expect(a.tokenExpiresAt).toBe(NOW + MOCK_TOKEN_TTL_S * 1000);
  });
});
