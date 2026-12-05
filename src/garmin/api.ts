/**
 * GarminApi: the ActivityBackend that talks to the Garmin Connect Personal API (wire level: no
 * validation, no unit conversion). docs/garmin-api.md section 3 has the endpoints and their
 * windows; src/garmin/http.ts has the request rules (headers, retries, errors); the bearer token
 * comes from the GarminTokenManager (src/garmin/token.ts), so this class never sees the key.
 *
 * The daily endpoints take a date range (in the path or the query, both inclusive) at most as
 * long as the endpoint's window. A longer range is split into windows here, one request each,
 * in order (the limiter counts every one), so the service can ask for a whole year.
 */

import { addDays } from "../util/dates.js";
import { UserFacingError } from "../util/errors.js";
import type {
  ActivityBackend,
  ListActivitiesQuery,
  WireActivity,
  WireActivityDetail,
  WireBodyBattery,
  WireDailySummary,
  WireFitnessAge,
  WireHeartRate,
  WireHrvSummary,
  WireSettings,
  WireSleep,
  WireSteps,
  WireStress,
  WireVo2Max,
  WireWeight,
  WireWorkout,
} from "../activity/types.js";
import { GarminHttp, type GarminRequest } from "./http.js";
import type { CallLimiter } from "./limiter.js";
import type { GarminEndpoints } from "./endpoints.js";
import type { GarminTokenManager } from "./token.js";

export interface GarminApiOptions {
  /** The bearer tokens of this user's personal API key (re-issued from the key as needed). */
  token: GarminTokenManager;
  endpoints: GarminEndpoints;
  fetch?: typeof fetch;
  /** Per request, default 20 s (the activity file download always gets at least 60 s). */
  timeoutMs?: number;
  /** First backoff step of the HTTP layer (tests use 0). */
  backoffMs?: number;
  /** For tests: how the HTTP layer waits between tries. */
  sleep?: (ms: number) => Promise<void>;
  /** Asked before every data request (retries included); one per process. */
  limiter?: CallLimiter;
  /** The key of the limiter's daily limit (the user id). */
  limiterKey?: string;
  /** IANA time zone of the user (to know "today" when a range ends without an end date). */
  timeZone?: string;
  log?: (m: string) => void;
}

/** The activity file download can be large and slow: at least this timeout. */
export const FILE_TIMEOUT_MS = 60_000;
/** The largest activity file that is read (garmin_export_workout_fit sends at most this much). */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;

/** The longest window each daily endpoint accepts (docs/garmin-api.md section 3). */
export const WINDOWS = {
  /** /usersummary-service/v2/dailysummaries: up to 1 year. */
  dailysummaries: 366,
  /** /sleep-service/sleep/dailySleepSummariesByDate. */
  sleep: 31,
  /** /usersummary-service/stats/steps/daily. */
  steps: 28,
  /** /usersummary-service/stats/stress/daily. */
  stress: 28,
  /** /wellness-service/wellness/bodyBattery/reports/daily. */
  bodyBattery: 31,
  /** /hrv-service/hrv/daily: the spec names no window; 31 days is a safe one. */
  hrv: 31,
  /** /weight-service/weight/all. */
  weight: 364,
  /** /metrics-service/metrics/maxmet/daily: the spec names no window; 31 days is a safe one. */
  vo2max: 31,
} as const;

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** A list from an answer: a plain array, or the array Garmin wraps it in. */
function listFrom(json: unknown, keys: readonly string[] = []): unknown[] {
  if (Array.isArray(json)) return json;
  if (isObject(json)) {
    for (const key of [...keys, "data", "content", "payload", "items"]) {
      const value = json[key];
      if (Array.isArray(value)) return value;
    }
  }
  return [];
}

/**
 * A date range split into windows of at most `maxDays` days (both ends inclusive on the wire).
 * Each window is [from, min(to, from + maxDays - 1)].
 */
export function dateWindows(from: string, to: string, maxDays: number): Array<[string, string]> {
  if (maxDays < 1) return [];
  const windows: Array<[string, string]> = [];
  let cursor = from;
  let guard = 0;
  while (cursor <= to) {
    const end = addDays(cursor, maxDays - 1);
    windows.push([cursor, end > to ? to : end]);
    cursor = addDays(cursor, maxDays);
    if (++guard > 400) throw new UserFacingError("The date range is too large.");
  }
  return windows;
}

export class GarminApi implements ActivityBackend {
  readonly kind = "garmin" as const;
  private readonly http: GarminHttp;

  constructor(private readonly opts: GarminApiOptions) {
    this.http = new GarminHttp({
      token: opts.token,
      endpoints: opts.endpoints,
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
      ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
      ...(opts.backoffMs !== undefined ? { backoffMs: opts.backoffMs } : {}),
      ...(opts.sleep ? { sleep: opts.sleep } : {}),
      ...(opts.log ? { log: opts.log } : {}),
      ...(opts.limiter ? { limiter: opts.limiter } : {}),
      ...(opts.limiterKey !== undefined ? { limiterKey: opts.limiterKey } : {}),
    });
  }

  private async getJson(req: GarminRequest): Promise<unknown> {
    return (await this.http.json({ method: "GET", ...req })).json;
  }

  // -------------------------------------------------------------------------------------------
  // Activities (/activitylist-service, /activity-service, /download-service)
  // -------------------------------------------------------------------------------------------

  async listActivities(q: ListActivitiesQuery): Promise<WireActivity[]> {
    const json = await this.getJson({
      path: "/activitylist-service/activities/search/activities",
      query: {
        start: q.start,
        limit: q.limit,
        startDate: q.startDate,
        endDate: q.endDate,
        activityType: q.activityType,
        search: q.search,
        sortOrder: q.sortOrder,
        sortBy: q.sortBy,
        favorite: q.favorite,
      },
      what: "the activity list",
    });
    return listFrom(json).filter((a): a is WireActivity => isObject(a) && typeof (a as { activityId?: unknown }).activityId === "number");
  }

  async getActivity(activityId: number): Promise<WireActivityDetail> {
    const json = await this.getJson({
      path: `/activity-service/activity/${activityId}`,
      what: "the activity",
      notFound: `Garmin has no activity with the id ${activityId} for this account.`,
    });
    if (!isObject(json)) throw new UserFacingError(`Garmin answered the activity ${activityId} with an empty body.`);
    return json as unknown as WireActivityDetail;
  }

  async getActivityWorkouts(activityId: number): Promise<WireWorkout[]> {
    const json = await this.getJson({
      path: `/activity-service/activity/${activityId}/workouts`,
      what: "the workouts of the activity",
      notFound: `Garmin has no activity with the id ${activityId} for this account.`,
    });
    return listFrom(json).filter((w): w is WireWorkout => isObject(w));
  }

  /** The activity file as Garmin serves it (a ZIP archive containing the FIT file). */
  async downloadActivity(activityId: number): Promise<Buffer> {
    const res = await this.http.binary({
      path: `/download-service/files/activity/${activityId}`,
      accept: "application/octet-stream",
      timeoutMs: Math.max(this.opts.timeoutMs ?? 0, FILE_TIMEOUT_MS),
      // One try of 60 s is already as long as an AI app waits for a tool: no second one, also
      // not when the download breaks (each try would download the file again).
      tries: 1,
      // A larger file is refused anyway (garmin_export_workout_fit): stop at once, from the
      // content-length when Garmin sends one, instead of downloading more.
      maxBytes: MAX_FILE_BYTES,
      what: "the activity file",
      notFound: `Garmin has no file for the activity ${activityId}.`,
    });
    return res.data;
  }

  // -------------------------------------------------------------------------------------------
  // Daily wellness (windows in docs/garmin-api.md section 3; a longer range is split here)
  // -------------------------------------------------------------------------------------------

  /** A daily endpoint that takes the range as query parameters. */
  private async dailyQuery<T>(path: string, from: string, to: string, maxDays: number, what: string, unwrap: readonly string[] = []): Promise<T[]> {
    const windows = dateWindows(from, to, maxDays);
    const out: T[] = [];
    for (const [a, b] of windows) {
      const json = await this.getJson({ path, query: { startDate: a, endDate: b }, what });
      out.push(...(listFrom(json, unwrap).filter(isObject) as T[]));
    }
    return out;
  }

  /** A daily endpoint that takes the range in the path. */
  private async dailyPath<T>(from: string, to: string, build: (a: string, b: string) => string, maxDays: number, what: string, unwrap: readonly string[] = []): Promise<T[]> {
    const windows = dateWindows(from, to, maxDays);
    const out: T[] = [];
    for (const [a, b] of windows) {
      const json = await this.getJson({ path: build(a, b), what });
      out.push(...(listFrom(json, unwrap).filter(isObject) as T[]));
    }
    return out;
  }

  async dailySummaries(from: string, to: string): Promise<WireDailySummary[]> {
    return this.dailyQuery<WireDailySummary>(
      "/usersummary-service/v2/dailysummaries",
      from,
      to,
      WINDOWS.dailysummaries,
      "the daily summaries",
      ["data"],
    );
  }

  async sleep(from: string, to: string): Promise<WireSleep[]> {
    return this.dailyQuery<WireSleep>(
      "/sleep-service/sleep/dailySleepSummariesByDate",
      from,
      to,
      WINDOWS.sleep,
      "the sleep data",
    );
  }

  async steps(from: string, to: string): Promise<WireSteps[]> {
    return this.dailyPath<WireSteps>(from, to, (a, b) => `/usersummary-service/stats/steps/daily/${a}/${b}`, WINDOWS.steps, "the steps data");
  }

  async stress(from: string, to: string): Promise<WireStress[]> {
    return this.dailyPath<WireStress>(from, to, (a, b) => `/usersummary-service/stats/stress/daily/${a}/${b}`, WINDOWS.stress, "the stress data");
  }

  /** One day of heart rate (the endpoint takes a single date). */
  async heartRate(date: string): Promise<WireHeartRate | null> {
    const json = await this.getJson({ path: "/wellness-service/wellness/dailyHeartRate", query: { date }, what: "the heart rate data" });
    if (!isObject(json)) return null;
    return json as unknown as WireHeartRate;
  }

  async bodyBattery(from: string, to: string): Promise<WireBodyBattery[]> {
    return this.dailyQuery<WireBodyBattery>(
      "/wellness-service/wellness/bodyBattery/reports/daily",
      from,
      to,
      WINDOWS.bodyBattery,
      "the body battery data",
    );
  }

  async hrv(from: string, to: string): Promise<WireHrvSummary[]> {
    return this.dailyPath<WireHrvSummary>(
      from,
      to,
      (a, b) => `/hrv-service/hrv/daily/${a}/${b}`,
      WINDOWS.hrv,
      "the HRV data",
      ["hrvSummaries"],
    );
  }

  async weight(from: string, to: string): Promise<WireWeight[]> {
    return this.dailyPath<WireWeight>(
      from,
      to,
      (a, b) => `/weight-service/weight/all/${a}/${b}`,
      WINDOWS.weight,
      "the weight data",
    );
  }

  /** One day of fitness age (the endpoint takes a single date). */
  async fitnessAge(date: string): Promise<WireFitnessAge | null> {
    const json = await this.getJson({ path: `/fitnessage-service/fitnessage/v2/${date}`, what: "the fitness age" });
    if (!isObject(json)) return null;
    return json as unknown as WireFitnessAge;
  }

  async vo2max(from: string, to: string): Promise<WireVo2Max[]> {
    return this.dailyPath<WireVo2Max>(
      from,
      to,
      (a, b) => `/metrics-service/metrics/maxmet/daily/${a}/${b}`,
      WINDOWS.vo2max,
      "the VO2max data",
    );
  }

  /** When the current bearer token expires (epoch milliseconds), once known (garmin_account_info). */
  get tokenExpiresAt(): number | undefined {
    return this.opts.token.tokenExpiresAt;
  }

  // -------------------------------------------------------------------------------------------
  // Account
  // -------------------------------------------------------------------------------------------

  async settings(): Promise<WireSettings> {
    const json = await this.getJson({ path: "/userprofile-service/userprofile/settings", what: "the profile settings" });
    if (!isObject(json)) {
      throw new UserFacingError("Garmin answered the profile settings with an empty body.");
    }
    return json as unknown as WireSettings;
  }

  async close(): Promise<void> {
    // Nothing to free: every request is a plain fetch.
  }
}
