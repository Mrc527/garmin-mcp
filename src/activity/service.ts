/**
 * ActivityService: everything between the MCP tools and an ActivityBackend (docs/DESIGN.md
 * sections 5, 6 and 11).
 *
 * It validates input (the zod shapes below are shared with the tools), turns dates in the
 * user's time zone into the date ranges the Personal API takes (calendar dates, both ends
 * inclusive), pages the activity search, computes statistics, and converts every answer to the
 * user's units (format.ts). The units and time zone of answers come from the user's own choice
 * (the connect form, or GARMIN_UNITS / GARMIN_TIMEZONE), else from the user's Garmin profile
 * (measurementSystem and timeZone) when it has them, else from the server settings.
 * The backend only moves wire data (and splits daily windows into the API's window sizes).
 * Requests of one call run one after another, never in parallel, to be kind to the key's limit.
 */

import { z } from "zod";
import { SPORT_EXAMPLES, activityTypeKeyFor } from "../garmin/activities.js";
import { MAX_FILE_BYTES } from "../garmin/api.js";
import {
  addDays,
  daysBetween,
  formatInZone,
  isDateOnly,
  isoWeek,
  parseDateOnly,
  parseDateTimeInput,
  todayInZone,
} from "../util/dates.js";
import { describeError, UserFacingError } from "../util/errors.js";
import {
  garminTimeMs,
  sportOf,
  toAccountInfo,
  toActivity,
  toActivitySummary,
  toBodyBatteryDay,
  toDaySummary,
  toFitnessAge,
  toHeartRateDay,
  toHrvDay,
  toSleepNight,
  toStressDay,
  toVo2MaxDay,
  toWeightDay,
} from "./format.js";
import type {
  AccountInfo,
  ActivityBackend,
  Activity as ActivityDomain,
  ActivitySummary,
  BodyBatteryDay,
  DaySummary,
  FitnessAgeInfo,
  HeartRateDay,
  HrvDay,
  SleepNight,
  StressDay,
  UnitChoice,
  UnitLabels,
  Vo2MaxDay,
  WeightDay,
  WireActivity,
  WireDailySummary,
  WireVo2Max,
} from "./types.js";
import * as U from "./units.js";

export interface ServiceOptions {
  /** Units of answers when a call names none, the user chose none, and the account has no measurement system. */
  units: UnitChoice;
  /** The user's own units choice: it wins over the account's measurement system. */
  garminUnits?: UnitChoice;
  /** IANA time zone, when the user and the account have none. */
  timeZone: string;
  /** The user's own time zone: it wins over the account's time zone setting. */
  garminTimeZone?: string;
  readOnly: boolean;
  /** The clock (epoch ms), for tests. */
  now?: () => number;
  /**
   * The most Garmin requests one activity scan sends (default SCAN_MAX_CALLS). createServices
   * sets the per-minute call limit, so one tool call never waits a minute for it.
   */
  maxScanRequests?: number;
}

// ---------------------------------------------------------------------------------------------
// Limits (docs/DESIGN.md section 6)
// ---------------------------------------------------------------------------------------------

export const LIST_DEFAULT_DAYS = 30;
export const STATS_DEFAULT_DAYS = 365;
export const DAILY_MAX_DAYS = 365;
export const SLEEP_MAX_DAYS = 92;
export const STRESS_MAX_DAYS = 92;
export const BODY_BATTERY_MAX_DAYS = 92;
export const HEART_RATE_MAX_DAYS = 365;
export const HRV_MAX_DAYS = 92;
export const WEIGHT_MAX_DAYS = 365;
/** The most activities a scan reads (the newest of the range). */
export const LIST_SCAN_CAP = 1000;
/** The most activities garmin_workout_stats counts (the newest of the range). */
export const STATS_CAP = 2000;
/** Activities per search request. */
export const ACTIVITY_PAGE = 100;
/** The most Garmin requests of one activity scan (when no lower per-minute call limit applies). */
export const SCAN_MAX_CALLS = 40;
/** The largest activity file garmin_export_workout_fit sends (GarminApi reads no more). */
export { MAX_FILE_BYTES };

// ---------------------------------------------------------------------------------------------
// Input shapes (zod v4), shared with the tools
// ---------------------------------------------------------------------------------------------

export const UNITS_TEXT = "metric (km, m, km/h, min/km, °C, ml, kg) or imperial (mi, ft, mph, min/mi, °F, fl oz, lb). Default: the account setting";

const unitsArg = z.enum(["metric", "imperial"]).describe(`Units of the numbers in this call and its answer: ${UNITS_TEXT}`);
const dateOrTime = z
  .string()
  .trim()
  .min(10, "Use a date YYYY-MM-DD or an ISO 8601 date-time")
  .max(40, "Use a date YYYY-MM-DD or an ISO 8601 date-time");
const dateOnly = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date YYYY-MM-DD");
const sportArg = z.string().trim().min(1).max(60);
const activityIdArg = z
  .number()
  .int()
  .min(1)
  .describe("The activity_id from garmin_list_workouts");

export const listWorkoutsShape = {
  from: dateOrTime.optional(),
  to: dateOrTime.optional(),
  sport: sportArg.optional(),
  search: z.string().trim().min(1).max(100).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().min(0).max(100_000).optional(),
  units: unitsArg.optional(),
};

export const getWorkoutShape = {
  activity_id: activityIdArg,
  units: unitsArg.optional(),
};

export const workoutStatsShape = {
  from: dateOrTime.optional(),
  to: dateOrTime.optional(),
  sport: sportArg.optional(),
  search: z.string().trim().min(1).max(100).optional(),
  group_by: z.enum(["none", "week", "month", "year", "sport"]).optional(),
  units: unitsArg.optional(),
};

export const exportFitShape = { activity_id: activityIdArg };

export const dailyActivityShape = {
  from: dateOrTime,
  to: dateOrTime,
  include_vo2max: z.boolean().optional(),
  units: unitsArg.optional(),
};

export const sleepShape = { from: dateOrTime, to: dateOrTime };

export const stressShape = { from: dateOrTime, to: dateOrTime };

export const bodyBatteryShape = { from: dateOrTime, to: dateOrTime };

export const heartRateShape = { from: dateOrTime, to: dateOrTime };

export const hrvShape = { from: dateOrTime, to: dateOrTime };

export const weightShape = { from: dateOrTime, to: dateOrTime, units: unitsArg.optional() };

export const fitnessAgeShape = { date: dateOnly.optional() };

const schemas = {
  listWorkouts: z.strictObject(listWorkoutsShape),
  getWorkout: z.strictObject(getWorkoutShape),
  workoutStats: z.strictObject(workoutStatsShape),
  exportFit: z.strictObject(exportFitShape),
  dailyActivity: z.strictObject(dailyActivityShape),
  sleep: z.strictObject(sleepShape),
  stress: z.strictObject(stressShape),
  bodyBattery: z.strictObject(bodyBatteryShape),
  heartRate: z.strictObject(heartRateShape),
  hrv: z.strictObject(hrvShape),
  weight: z.strictObject(weightShape),
  fitnessAge: z.strictObject(fitnessAgeShape),
};

export type ListWorkoutsArgs = z.input<typeof schemas.listWorkouts>;
export type GetWorkoutArgs = z.input<typeof schemas.getWorkout>;
export type WorkoutStatsArgs = z.input<typeof schemas.workoutStats>;
export type ExportFitArgs = z.input<typeof schemas.exportFit>;
export type DailyActivityArgs = z.input<typeof schemas.dailyActivity>;
export type SleepArgs = z.input<typeof schemas.sleep>;
export type StressArgs = z.input<typeof schemas.stress>;
export type BodyBatteryArgs = z.input<typeof schemas.bodyBattery>;
export type HeartRateArgs = z.input<typeof schemas.heartRate>;
export type HrvArgs = z.input<typeof schemas.hrv>;
export type WeightArgs = z.input<typeof schemas.weight>;
export type FitnessAgeArgs = z.input<typeof schemas.fitnessAge>;

/** Parse arguments (the tools already did; direct callers get the same checks). */
function parse<T extends z.ZodType>(schema: T, args: unknown): z.output<T> {
  const result = schema.safeParse(args ?? {});
  if (result.success) return result.data;
  const problems = result.error.issues.map((i) => `${i.path.length ? i.path.join(".") : "arguments"}: ${i.message}`);
  throw new UserFacingError(`Invalid arguments. ${problems.join("; ")}.`);
}

// ---------------------------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------------------------

export interface ListWorkoutsResult {
  from: string;
  to: string;
  sport?: string;
  count: number;
  activities: ActivitySummary[];
  next_offset?: number;
  note?: string;
  units: UnitLabels;
}

export interface StatsSummary {
  count: number;
  /** h:mm:ss */
  total_duration: string;
  total_duration_s: number;
  /** units.distance */
  total_distance?: number;
  /** units.elevation */
  total_ascent?: number;
  total_energy_kcal?: number;
  /** Heart rate averaged over the time of the activities that have one (bpm). */
  avg_hr?: number;
  longest?: { activity_id: number; sport: string; name?: string; start: string; duration: string; duration_s: number };
  farthest?: { activity_id: number; sport: string; name?: string; start: string; distance: number };
  /** Local dates of the first and the last activity. */
  first_date?: string;
  last_date?: string;
}

export type StatsGroupBy = "none" | "week" | "month" | "year" | "sport";

export interface StatsResult extends StatsSummary {
  from: string;
  to: string;
  sport?: string;
  group_by: StatsGroupBy;
  groups?: Array<StatsSummary & { key: string }>;
  note?: string;
  units: UnitLabels;
}

export interface ExportFitResult {
  activity_id: number;
  bytes: number;
  file_name: string;
  data: Buffer;
}

export interface DailyActivityResult {
  from: string;
  to: string;
  time_zone: string;
  days: DaySummary[];
  days_with_data: number;
  totals: { steps: number; energy_kcal: number };
  /** Per day with data. */
  averages?: { steps?: number; energy_kcal?: number };
  units: UnitLabels;
}

export interface SleepResult {
  from: string;
  to: string;
  time_zone: string;
  count: number;
  sleeps: SleepNight[];
  /** Over the sleeps that are not naps. */
  averages?: { duration?: string; duration_s?: number; deep_s?: number; light_s?: number; rem_s?: number; hr_avg?: number };
  units: UnitLabels;
}

export interface StressResult {
  from: string;
  to: string;
  time_zone: string;
  count: number;
  days: StressDay[];
  /** Percent of the range with stress data. */
  days_with_data: number;
  units: UnitLabels;
}

export interface BodyBatteryResult {
  from: string;
  to: string;
  time_zone: string;
  count: number;
  days: BodyBatteryDay[];
  units: UnitLabels;
}

export interface HeartRateResult {
  from: string;
  to: string;
  time_zone: string;
  count: number;
  days: HeartRateDay[];
  /** Where the data came from (the dedicated endpoint for one day, the daily summaries otherwise). */
  source: "daily_heart_rate" | "daily_summaries";
  units: UnitLabels;
}

export interface HrvResult {
  from: string;
  to: string;
  time_zone: string;
  count: number;
  days: HrvDay[];
  units: UnitLabels;
}

export interface WeightResult {
  from: string;
  to: string;
  time_zone: string;
  count: number;
  days: WeightDay[];
  units: UnitLabels;
}

export interface Vo2MaxResult {
  from: string;
  to: string;
  time_zone: string;
  count: number;
  days: Vo2MaxDay[];
  units: UnitLabels;
}

export interface FitnessAgeResult {
  fitness_age: FitnessAgeInfo;
  units: UnitLabels;
}

export interface AccountInfoResult {
  account: AccountInfo;
  units: UnitLabels;
}

export interface CheckResult {
  ok: boolean;
  error?: string;
  display_name?: string;
  workouts_last_30_days?: number;
  /** True when the count is the most one request reads (100): there may be more. */
  workouts_last_30_days_capped?: boolean;
}

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------

/**
 * A date range of the user's local calendar, both ends inclusive: the dates the Personal API
 * takes (YYYY-MM-DD), and the instants of local midnight (from, and the one after to). A date is
 * the day itself; a date-time is the day it falls on in the user's zone (a date-time without an
 * offset is a local time).
 */
interface Range {
  from: string;
  to: string;
  fromDate: string;
  toDate: string;
}

/**
 * A window from the user's `from` and `to` (see Range). Without `to` the range ends today;
 * without `from` it is `defaultDays` long (including the last day).
 */
function rangeOf(fromArg: string | undefined, toArg: string | undefined, defaultDays: number, maxDays: number | undefined, tz: string, nowMs: number, tool?: string): Range {
  const dayOf = (value: string): string => {
    if (isDateOnly(value)) {
      parseDateOnly(value);
      return value;
    }
    return formatInZone(new Date(parseDateTimeInput(value, tz).getTime()), tz).slice(0, 10);
  };
  const today = todayInZone(tz, new Date(nowMs));
  const toDate = toArg !== undefined ? dayOf(toArg) : today;
  const fromDate = fromArg !== undefined ? dayOf(fromArg) : addDays(toDate, -(defaultDays - 1));
  if (fromDate > toDate) throw new UserFacingError(`"from" (${fromDate}) is after "to" (${toDate}).`);
  if (maxDays !== undefined && daysBetween(fromDate, toDate) + 1 > maxDays) {
    throw new UserFacingError(
      `The range from ${fromDate} to ${toDate} is ${daysBetween(fromDate, toDate) + 1} days; ${tool ?? "this tool"} takes at most ${maxDays} days per call. Ask for shorter ranges, one after another.`,
    );
  }
  return {
    from: fromDate,
    to: toDate,
    fromDate,
    toDate,
  };
}

function average(values: readonly number[]): number | undefined {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined;
}

/** The kind of a GarminHttpError ("rate_limit", "too_large", ...), or undefined for other errors. */
function errorKind(error: unknown): string | undefined {
  const kind = typeof error === "object" && error !== null ? (error as { kind?: unknown }).kind : undefined;
  return typeof kind === "string" ? kind : undefined;
}

class StatsAccumulator {
  private count = 0;
  private seconds = 0;
  private metres = 0;
  private ascentM = 0;
  private kcal = 0;
  private hasDistance = false;
  private hasAscent = false;
  private hasEnergy = false;
  private hrWeighted = 0;
  private hrSeconds = 0;
  private longest?: { s: ActivitySummary; seconds: number };
  private farthest?: { s: ActivitySummary; metres: number };
  private first?: string;
  private last?: string;

  add(w: WireActivity, s: ActivitySummary): void {
    this.count++;
    const seconds = s.duration_s;
    this.seconds += seconds;
    const distance = w.distance;
    if (typeof distance === "number" && distance > 0) {
      this.metres += distance;
      this.hasDistance = true;
      if (s.distance !== undefined && (!this.farthest || s.distance > (this.farthest.s.distance ?? 0))) this.farthest = { s, metres: distance };
    }
    const ascent = w.elevationGain;
    if (typeof ascent === "number" && ascent > 0) this.ascentM += ascent, (this.hasAscent = true);
    const energy = w.calories;
    if (typeof energy === "number" && energy > 0) this.kcal += energy, (this.hasEnergy = true);
    if (s.avg_hr !== undefined && seconds > 0) {
      this.hrWeighted += s.avg_hr * seconds;
      this.hrSeconds += seconds;
    }
    if (seconds > 0 && (!this.longest || seconds > this.longest.seconds)) this.longest = { s, seconds };
    const date = /^\d{4}-\d{2}-\d{2}/.test(s.start) ? s.start.slice(0, 10) : undefined;
    if (date) {
      if (!this.first || date < this.first) this.first = date;
      if (!this.last || date > this.last) this.last = date;
    }
  }

  get totalSeconds(): number {
    return this.seconds;
  }

  summary(units: UnitChoice): StatsSummary {
    const out: StatsSummary = { count: this.count, total_duration: U.formatDuration(this.seconds), total_duration_s: U.round(this.seconds) };
    if (this.hasDistance) out.total_distance = U.distance(this.metres, units);
    if (this.hasAscent) out.total_ascent = U.elevation(this.ascentM, units);
    if (this.hasEnergy) out.total_energy_kcal = U.round(this.kcal);
    if (this.hrSeconds > 0) out.avg_hr = U.round(this.hrWeighted / this.hrSeconds);
    if (this.longest) {
      const { activity_id, sport, name, start } = this.longest.s;
      out.longest = { activity_id, sport, ...(name ? { name } : {}), start, duration: U.formatDuration(this.longest.seconds), duration_s: U.round(this.longest.seconds) };
    }
    if (this.farthest) {
      const { activity_id, sport, name, start } = this.farthest.s;
      out.farthest = { activity_id, sport, ...(name ? { name } : {}), start, distance: this.farthest.s.distance! };
    }
    if (this.first) out.first_date = this.first;
    if (this.last) out.last_date = this.last;
    return out;
  }
}

/** A call limit that clears within this time stops a scan with the pages read so far. */
export const SCAN_SHORT_LIMIT_WAIT_MS = 2 * 60_000;

/** True for a per-minute rate limit (one that clears within the window). */
function isShortRateLimit(error: unknown): error is Error {
  if (errorKind(error) !== "rate_limit") return false;
  const { waitMs, status } = error as { waitMs?: unknown; status?: unknown };
  return typeof waitMs === "number" ? waitMs <= SCAN_SHORT_LIMIT_WAIT_MS : status === 429;
}

/** Why an activity scan stopped before it reached the start of the range. */
type ScanStop = "cap" | "calls" | "rate_limit";

interface ScanOptions {
  /** Stop after reading at most this many activities. */
  cap: number;
  /** Stop as soon as this many matching activities are known; default: read all. */
  want?: number;
  /** The activities that count for `want` (default: all). */
  match?: (w: WireActivity) => boolean;
  /** Stop after this many search requests (the per-minute call limit). */
  maxCalls: number;
}

interface ScanResult {
  /** The activities of the range, newest first. */
  activities: WireActivity[];
  /** True when every activity of the range was read. */
  complete: boolean;
  stopped?: ScanStop;
  /** For "rate_limit": the message of the call limit (it says when to try again). */
  limitMessage?: string;
}

// ---------------------------------------------------------------------------------------------
// The service
// ---------------------------------------------------------------------------------------------

export class ActivityService {
  readonly backend: ActivityBackend;
  private readonly opts: ServiceOptions;
  /** The account's unit and time zone settings, once fetched (30-minute cache in the backend). */
  private account: Promise<{ units?: UnitChoice; tz?: string }> | undefined;

  constructor(backend: ActivityBackend, opts: ServiceOptions) {
    this.backend = backend;
    this.opts = { ...opts };
  }

  /**
   * The account's own settings (the profile's measurementSystem and timeZone), once fetched.
   * They win over the server's settings, never over the user's own choice; a problem reading
   * the profile is not fatal: the server's setting is used, and the next call asks again.
   */
  private accountSettings(): Promise<{ units?: UnitChoice; tz?: string }> {
    if (!this.account) {
      this.account = this.backend
        .settings()
        .then((s) => ({
          units: (s.measurementSystem === "METRIC" ? "metric" : s.measurementSystem ? "imperial" : undefined) as UnitChoice | undefined,
          tz: s.timeZone && isValidIana(s.timeZone) ? s.timeZone : undefined,
        }))
        .catch(() => {
          // Do not pin a failed fetch: the next call asks again.
          this.account = undefined;
          return {} as { units?: UnitChoice; tz?: string };
        });
    }
    return this.account;
  }

  private async unitsOf(units: UnitChoice | undefined): Promise<UnitChoice> {
    if (units) return units;
    if (this.opts.garminUnits) return this.opts.garminUnits;
    const s = await this.accountSettings();
    return s.units ?? this.opts.units;
  }

  /** The time zone for this call: the user's own choice, else the account's setting, else the server's. */
  async zone(): Promise<string> {
    if (this.opts.garminTimeZone) return this.opts.garminTimeZone;
    const s = await this.accountSettings();
    return s.tz ?? this.opts.timeZone;
  }

  get units(): UnitChoice {
    return this.opts.units;
  }

  get timeZone(): string {
    return this.opts.timeZone;
  }

  get readOnly(): boolean {
    return this.opts.readOnly;
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  // ---------------------------------------------------------------------------------------------
  // Activities (workouts)
  // ---------------------------------------------------------------------------------------------

  /** One page of the activity search (100 at a time, newest first, by local start date). */
  private page(from: string, to: string, start: number, limit: number, activityType: string | undefined, search: string | undefined): Promise<WireActivity[]> {
    return this.backend.listActivities({ start, limit, startDate: from, endDate: to, activityType, search, sortOrder: "desc" });
  }

  /**
   * The activities of [from, to], newest first (Garmin sorts by the local start date). Pages of
   * 100 with the search endpoint's offset, until the range is read, `want` matches are known, or
   * the caps are hit (at most `cap` activities, at most `maxCalls` search requests).
   */
  private async scanActivities(from: string, to: string, opts: Omit<ScanOptions, "maxCalls">, activityType: string | undefined, search: string | undefined): Promise<ScanResult> {
    const maxCalls = this.maxScanRequests;
    const found: WireActivity[] = [];
    const seen = new Set<number>();
    let matched = 0;
    let calls = 0;
    let complete = false;
    const result = (stopped?: ScanStop, limitMessage?: string): ScanResult => ({
      activities: found,
      complete,
      ...(stopped ? { stopped } : {}),
      ...(limitMessage ? { limitMessage } : {}),
    });
    try {
      for (let offset = 0; !complete; offset += ACTIVITY_PAGE) {
        if (calls >= maxCalls) return result("calls");
        calls++;
        const page = await this.page(from, to, offset, ACTIVITY_PAGE, activityType, search);
        for (const w of page) {
          const id = U.num(w.activityId);
          if (id === undefined || seen.has(id)) continue;
          seen.add(id);
          found.push(w);
          if (!opts.match || opts.match(w)) matched++;
        }
        if (page.length < ACTIVITY_PAGE) {
          complete = true;
          break;
        }
        if (opts.want !== undefined && matched >= opts.want) {
          complete = true;
          break;
        }
        if (found.length >= opts.cap) {
          return { activities: found.slice(0, opts.cap), complete: false, stopped: "cap" };
        }
      }
      return result();
    } catch (error) {
      if (found.length > 0 && isShortRateLimit(error)) return result("rate_limit", error.message);
      throw error;
    }
  }

  /** The most Garmin requests of one activity scan. */
  private get maxScanRequests(): number {
    const n = this.opts.maxScanRequests;
    return n !== undefined && Number.isFinite(n) && n >= 1 ? Math.floor(n) : SCAN_MAX_CALLS;
  }

  /** The date the scan stopped at, for the answer's note; undefined when it read the whole range. */
  private scanNote(scan: ScanResult, from: string, tz: string): string | undefined {
    if (scan.complete && !scan.stopped) return undefined;
    if (!scan.activities.length) return undefined;
    const oldest = toActivitySummary(scan.activities[scan.activities.length - 1]!, "metric", tz);
    const date = /^\d{4}-\d{2}-\d{2}/.test(oldest.start) ? oldest.start.slice(0, 10) : undefined;
    const backTo = date ? ` (back to ${date})` : "";
    switch (scan.stopped) {
      case "cap":
        return `Only the newest ${scan.activities.length} activities of this range were read${backTo}, so older activities are missing. Ask again with to set to ${date ?? from}.`;
      case "calls":
        return `Reading all of this range needs more than ${this.maxScanRequests} Garmin requests one call may send, so only the newest ${scan.activities.length} activities were read${backTo} and older ones are missing.`;
      case "rate_limit":
        return `Garmin's call limit stopped the scan after ${scan.activities.length} activities${backTo}: ${scan.limitMessage ?? "try again later."} For the older part, ask again with to set to ${date ?? from}.`;
      default:
        return undefined;
    }
  }

  /** The sport filter as a type key, or an error that lists examples. */
  private typeKeyOf(sport: string): string {
    const key = activityTypeKeyFor(sport);
    if (!key) {
      throw new UserFacingError(
        `Unknown sport "${sport}". Use an activity name such as Running, Trail running, Cycling, Mountain biking, Hiking, Open water swimming, Scuba diving or Skiing (also: ${SPORT_EXAMPLES.slice(0, 8).join(", ")}).`,
      );
    }
    return key;
  }

  /**
   * garmin_list_workouts: the activities of the range, newest first, paged. One or two search
   * requests per call (the page, plus a one-activity request that knows whether there is more).
   */
  async listWorkouts(args: ListWorkoutsArgs = {}): Promise<ListWorkoutsResult> {
    const a = parse(schemas.listWorkouts, args);
    const units = await this.unitsOf(a.units);
    const tz = await this.zone();
    const r = rangeOf(a.from, a.to, LIST_DEFAULT_DAYS, undefined, tz, this.now());
    const limit = a.limit ?? 20;
    const offset = a.offset ?? 0;
    const typeKey = a.sport ? this.typeKeyOf(a.sport) : undefined;
    const page = await this.page(r.fromDate, r.toDate, offset, limit, typeKey, a.search);
    const shown = page.slice(0, limit);
    const activities = shown.map((w) => toActivitySummary(w, units, tz));
    const result: ListWorkoutsResult = {
      from: r.from,
      to: r.to,
      ...(a.sport ? { sport: a.sport } : {}),
      count: activities.length,
      activities,
      units: U.unitLabels(units),
    };
    // Is there more after this page? One more request, at most one activity.
    if (shown.length >= limit) {
      const more = await this.page(r.fromDate, r.toDate, offset + limit, 1, typeKey, a.search);
      if (more.length > 0) result.next_offset = offset + limit;
    }
    return result;
  }

  /** garmin_get_workout: the full detail of one activity, in the answer's units. */
  async getWorkout(args: GetWorkoutArgs): Promise<ActivityDomain> {
    const a = parse(schemas.getWorkout, args);
    const units = await this.unitsOf(a.units);
    const tz = await this.zone();
    const detail = await this.backend.getActivity(a.activity_id);
    const activity = toActivity(detail, units, tz);
    if (!activity.activity_id) activity.activity_id = a.activity_id;
    // The workouts attached to the activity (the training plan steps), when the detail has none.
    if (!activity.workouts?.length) {
      try {
        const workouts = await this.backend.getActivityWorkouts(a.activity_id);
        if (workouts.length) activity.workouts = workouts.map((w) => ({ ...(w as unknown as Record<string, unknown>) })).slice(0, 20);
      } catch {
        // The workouts are a bonus; the activity is the answer.
      }
    }
    return activity;
  }

  /**
   * garmin_workout_stats: totals over the newest 2000 activities of the range at most, optionally
   * per week (ISO weeks starting on Monday), month, year or sport.
   */
  async workoutStats(args: WorkoutStatsArgs = {}): Promise<StatsResult> {
    const a = parse(schemas.workoutStats, args);
    const units = await this.unitsOf(a.units);
    const tz = await this.zone();
    const r = rangeOf(a.from, a.to, STATS_DEFAULT_DAYS, undefined, tz, this.now());
    const groupBy: StatsGroupBy = a.group_by ?? "none";
    const typeKey = a.sport ? this.typeKeyOf(a.sport) : undefined;
    const match = typeKey ? (w: WireActivity) => sportOf(w) === typeKey : a.search ? (w: WireActivity) => true : undefined;
    const scan = await this.scanActivities(r.fromDate, r.toDate, { cap: STATS_CAP, ...(match ? { match } : {}) }, typeKey, a.search);
    const counted = scan.stopped === "cap" ? scan.activities.slice(0, STATS_CAP) : scan.activities;
    const all = new StatsAccumulator();
    const groups = new Map<string, StatsAccumulator>();
    for (const w of counted) {
      const s = toActivitySummary(w, units, tz);
      all.add(w, s);
      if (groupBy === "none") continue;
      const date = /^\d{4}-\d{2}-\d{2}/.test(s.start) ? s.start.slice(0, 10) : undefined;
      const key = groupBy === "sport" ? s.sport : !date ? "unknown" : groupBy === "week" ? isoWeek(date) : groupBy === "month" ? date.slice(0, 7) : date.slice(0, 4);
      let g = groups.get(key);
      if (!g) {
        g = new StatsAccumulator();
        groups.set(key, g);
      }
      g.add(w, s);
    }
    const result: Omit<StatsResult, "units"> = { from: r.from, to: r.to, ...(a.sport ? { sport: a.sport } : {}), group_by: groupBy, ...all.summary(units) };
    if (groupBy !== "none") {
      const list = [...groups.entries()].map(([key, g]) => ({ key, seconds: g.totalSeconds, ...g.summary(units) }));
      list.sort((x, y) => (groupBy === "sport" ? y.seconds - x.seconds || x.key.localeCompare(y.key) : x.key.localeCompare(y.key)));
      result.groups = list.map(({ seconds: _s, ...g }) => g);
    }
    const note = this.scanNote(scan, r.fromDate, tz);
    if (note) result.note = note;
    return { ...result, units: U.unitLabels(units) };
  }

  /** garmin_export_workout_fit: the activity file (a ZIP archive with the FIT, at most 20 MB). */
  async exportFit(args: ExportFitArgs): Promise<ExportFitResult> {
    const a = parse(schemas.exportFit, args);
    const tooLarge = (size: string) =>
      new UserFacingError(
        `The file of activity ${a.activity_id} is ${size}, more than the 20 MB this tool can send. Export it in the Garmin App instead, or read the data with garmin_get_workout.`,
      );
    let data: Buffer;
    try {
      data = await this.backend.downloadActivity(a.activity_id);
    } catch (error) {
      // GarminApi stops reading at 20 MB (from the content-length when Garmin sends one).
      if (errorKind(error) === "too_large") throw tooLarge("larger than 20 MB");
      throw error;
    }
    if (!data.length) throw new UserFacingError(`Garmin sent an empty file for activity ${a.activity_id}. Try again later, or export it in the Garmin App.`);
    if (data.length > MAX_FILE_BYTES) throw tooLarge(`${(data.length / 1024 / 1024).toFixed(1)} MB`);
    return { activity_id: a.activity_id, bytes: data.length, file_name: `garmin-activity-${a.activity_id}.zip`, data };
  }

  // ---------------------------------------------------------------------------------------------
  // Daily wellness
  // ---------------------------------------------------------------------------------------------

  /**
   * garmin_daily_activity: steps, energy, heart rate, stress, body battery, water, respiration,
   * SpO2 and intensity minutes per local day (the v2 daily summaries; at most one request per
   * year, so any range up to 365 days is one request). VO2max joins by date when asked for.
   */
  async dailyActivity(args: DailyActivityArgs): Promise<DailyActivityResult> {
    const a = parse(schemas.dailyActivity, args);
    const units = await this.unitsOf(a.units);
    const tz = await this.zone();
    const r = rangeOf(a.from, a.to, DAILY_MAX_DAYS, DAILY_MAX_DAYS, tz, this.now(), "garmin_daily_activity");
    const summaries = await this.backend.dailySummaries(r.fromDate, r.toDate);
    let vo2 = new Map<string, WireVo2Max>();
    if (a.include_vo2max) {
      const rows = await this.backend.vo2max(r.fromDate, r.toDate);
      for (const row of rows) {
        const date = row.generic?.calendarDate ?? row.cycling?.calendarDate ?? row.rowing?.calendarDate;
        if (typeof date === "string") vo2.set(date.slice(0, 10), row);
      }
    }
    const days = summaries.map((s) => {
      const date = typeof s.calendarDate === "string" ? s.calendarDate.slice(0, 10) : "unknown";
      const row = toDaySummary(s, units, tz, vo2.get(date));
      row.date = date === "unknown" ? row.date : date;
      return row;
    });
    days.sort((x, y) => x.date.localeCompare(y.date));
    const withData = days.filter((d) => !d.empty);
    const steps = days.map((d) => d.steps).filter((v): v is number => v !== null && v !== undefined);
    const energy = days.map((d) => d.energy_kcal).filter((v): v is number => v !== null && v !== undefined);
    const result: Omit<DailyActivityResult, "units"> = {
      from: r.from,
      to: r.to,
      time_zone: tz,
      days,
      days_with_data: withData.length,
      totals: { steps: steps.reduce((x, y) => x + y, 0), energy_kcal: energy.reduce((x, y) => x + y, 0) },
    };
    const avgSteps = average(steps);
    const avgEnergy = average(energy);
    if (avgSteps !== undefined || avgEnergy !== undefined) {
      result.averages = {
        ...(avgSteps !== undefined ? { steps: U.round(avgSteps) } : {}),
        ...(avgEnergy !== undefined ? { energy_kcal: U.round(avgEnergy) } : {}),
      };
    }
    return { ...result, units: U.unitLabels(units) };
  }

  /**
   * garmin_sleep: one entry per sleep (and nap) Garmin assigns to a date in [from, to]. Garmin is
   * asked from the day before, so the night that starts on the evening before is included; it
   * belongs to its wake-up date.
   */
  async sleep(args: SleepArgs): Promise<SleepResult> {
    const a = parse(schemas.sleep, args);
    const tz = await this.zone();
    const units = await this.unitsOf(undefined);
    const r = rangeOf(a.from, a.to, SLEEP_MAX_DAYS, SLEEP_MAX_DAYS, tz, this.now(), "garmin_sleep");
    const raw = await this.backend.sleep(addDays(r.fromDate, -1), r.toDate);
    const seen = new Set<string>();
    const entries: Array<{ night: SleepNight; startMs: number }> = [];
    for (const w of raw) {
      const date = typeof w.calendarDate === "string" ? w.calendarDate.slice(0, 10) : undefined;
      if (!date || date < r.fromDate || date > r.toDate) continue;
      const key = typeof w.id === "number" ? `id:${w.id}` : `t:${w.sleepStartTimestampLocal ?? date}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const night = toSleepNight(w, units, tz);
      // garminTimeMs, not epochMs: Garmin sends ISO strings, which are the sort key.
      entries.push({ night, startMs: garminTimeMs(w.sleepStartTimestampLocal) ?? garminTimeMs(w.sleepStartTimestampGMT) ?? Date.parse(date) });
    }
    entries.sort((x, y) => x.startMs - y.startMs);
    const sleeps = entries.map((e) => e.night);
    const result: Omit<SleepResult, "units"> = { from: r.from, to: r.to, time_zone: tz, count: sleeps.length, sleeps };
    const nights = sleeps.filter((s) => !s.is_nap);
    if (nights.length) {
      const avg = (pick: (s: SleepNight) => number | undefined) => {
        const v = average(nights.map(pick).filter((x): x is number => x !== undefined));
        return v === undefined ? undefined : U.round(v);
      };
      const duration = avg((s) => s.duration_s);
      result.averages = {
        duration: duration === undefined ? undefined : U.formatHoursMinutes(duration),
        duration_s: duration,
        deep_s: avg((s) => s.deep_s),
        light_s: avg((s) => s.light_s),
        rem_s: avg((s) => s.rem_s),
        hr_avg: avg((s) => s.hr_avg),
      };
    }
    return { ...result, units: U.unitLabels(units) };
  }

  /** garmin_stress: per local day (the stress chart of the range, in its own windows). */
  async stress(args: StressArgs): Promise<StressResult> {
    const a = parse(schemas.stress, args);
    const tz = await this.zone();
    const units = await this.unitsOf(undefined);
    const r = rangeOf(a.from, a.to, STRESS_MAX_DAYS, STRESS_MAX_DAYS, tz, this.now(), "garmin_stress");
    const raw = await this.backend.stress(r.fromDate, r.toDate);
    const days = raw.map((w) => toStressDay(w, units, tz)).sort((x, y) => x.date.localeCompare(y.date));
    return { from: r.from, to: r.to, time_zone: tz, count: days.length, days, days_with_data: days.filter((d) => d.avg !== null && d.avg !== undefined).length, units: U.unitLabels(units) };
  }

  /** garmin_body_battery: per local day (min/max, charged/drained, the battery events). */
  async bodyBattery(args: BodyBatteryArgs): Promise<BodyBatteryResult> {
    const a = parse(schemas.bodyBattery, args);
    const tz = await this.zone();
    const units = await this.unitsOf(undefined);
    const r = rangeOf(a.from, a.to, BODY_BATTERY_MAX_DAYS, BODY_BATTERY_MAX_DAYS, tz, this.now(), "garmin_body_battery");
    const raw = await this.backend.bodyBattery(r.fromDate, r.toDate);
    const days = raw.map((w) => toBodyBatteryDay(w, units, tz)).sort((x, y) => x.date.localeCompare(y.date));
    return { from: r.from, to: r.to, time_zone: tz, count: days.length, days, units: U.unitLabels(units) };
  }

  /**
   * garmin_heart_rate: one day takes the dedicated daily heart rate endpoint (resting, min, max,
   * the 7-day average of the resting rate); a range of days reads the daily summaries (one
   * request per year), which carry min, max and resting per day.
   */
  async heartRate(args: HeartRateArgs): Promise<HeartRateResult> {
    const a = parse(schemas.heartRate, args);
    const tz = await this.zone();
    const units = await this.unitsOf(undefined);
    const r = rangeOf(a.from, a.to, 1, HEART_RATE_MAX_DAYS, tz, this.now(), "garmin_heart_rate");
    if (r.fromDate === r.toDate) {
      const day = await this.backend.heartRate(r.fromDate);
      const days = day ? [toHeartRateDay(day, units, tz)] : [];
      return { from: r.from, to: r.to, time_zone: tz, count: days.length, days, source: "daily_heart_rate", units: U.unitLabels(units) };
    }
    const summaries = await this.backend.dailySummaries(r.fromDate, r.toDate);
    const days = summaries
      .map((s) => toHeartRateDayFromSummary(s, units, tz))
      .filter((d): d is HeartRateDay => d !== null)
      .sort((x, y) => x.date.localeCompare(y.date));
    return { from: r.from, to: r.to, time_zone: tz, count: days.length, days, source: "daily_summaries", units: U.unitLabels(units) };
  }

  /** garmin_hrv: per local day (last night, weekly average, baseline, Garmin's status). */
  async hrv(args: HrvArgs): Promise<HrvResult> {
    const a = parse(schemas.hrv, args);
    const tz = await this.zone();
    const units = await this.unitsOf(undefined);
    const r = rangeOf(a.from, a.to, HRV_MAX_DAYS, HRV_MAX_DAYS, tz, this.now(), "garmin_hrv");
    const raw = await this.backend.hrv(r.fromDate, r.toDate);
    const days = raw.map((w) => toHrvDay(w, units, tz)).sort((x, y) => x.date.localeCompare(y.date));
    return { from: r.from, to: r.to, time_zone: tz, count: days.length, days, units: U.unitLabels(units) };
  }

  /** garmin_weight: one row per local day (the last measurement of the day, with its delta). */
  async weight(args: WeightArgs): Promise<WeightResult> {
    const a = parse(schemas.weight, args);
    const tz = await this.zone();
    const r = rangeOf(a.from, a.to, WEIGHT_MAX_DAYS, WEIGHT_MAX_DAYS, tz, this.now(), "garmin_weight");
    const units = await this.unitsOf(a.units);
    const raw = await this.backend.weight(r.fromDate, r.toDate);
    const byDay = new Map<string, { day: WeightDay; ts: number }>();
    for (const w of raw) {
      const ts = w.timestampGMT ?? 0;
      const existing = byDay.get(toWeightDay(w, units, tz).date);
      if (!existing || ts >= existing.ts) {
        byDay.set(toWeightDay(w, units, tz).date, { day: toWeightDay(w, units, tz), ts });
      }
    }
    const days = [...byDay.values()].map((e) => e.day).sort((x, y) => x.date.localeCompare(y.date));
    return { from: r.from, to: r.to, time_zone: tz, count: days.length, days, units: U.unitLabels(units) };
  }

  /** garmin_fitness_age: the fitness age on one date (default today) or the latest known. */
  async fitnessAge(args: FitnessAgeArgs = {}): Promise<FitnessAgeResult> {
    const a = parse(schemas.fitnessAge, args);
    const tz = await this.zone();
    const units = await this.unitsOf(undefined);
    const date = a.date ?? todayInZone(tz, new Date(this.now()));
    const wire = await this.backend.fitnessAge(date);
    const info = wire ? toFitnessAge(wire, units, tz, date) : { date, chronological_age: null as number | null };
    return { fitness_age: info, units: U.unitLabels(units) };
  }

  /** Optional: the VO2max of the range (also available inside garmin_daily_activity). */
  async vo2max(from: string, to: string): Promise<Vo2MaxResult> {
    const tz = await this.zone();
    const units = await this.unitsOf(undefined);
    const r = rangeOf(from, to, DAILY_MAX_DAYS, DAILY_MAX_DAYS, tz, this.now(), "garmin_vo2max");
    const raw = await this.backend.vo2max(r.fromDate, r.toDate);
    const days = raw.map((w) => toVo2MaxDay(w, units, tz)).sort((x, y) => x.date.localeCompare(y.date));
    return { from: r.from, to: r.to, time_zone: tz, count: days.length, days, units: U.unitLabels(units) };
  }

  // ---------------------------------------------------------------------------------------------
  // Account
  // ---------------------------------------------------------------------------------------------

  /** garmin_account_info: the connected profile (name, locale, units, time zone, token expiry). */
  async accountInfo(): Promise<AccountInfoResult> {
    const settings = await this.backend.settings();
    const units = await this.unitsOf(undefined);
    const token = { expiresAt: this.backend.tokenExpiresAt };
    return { account: toAccountInfo(settings, token), units: U.unitLabels(units) };
  }

  /**
   * A test call: the profile settings (validates the key and the token) and the activities of
   * the last 30 local days, at most 100 (then capped is true). Never throws.
   */
  async check(): Promise<CheckResult> {
    try {
      const tz = await this.zone();
      const r = rangeOf(undefined, undefined, LIST_DEFAULT_DAYS, undefined, tz, this.now());
      const page = await this.backend.listActivities({ start: 0, limit: ACTIVITY_PAGE, startDate: r.fromDate, endDate: r.toDate, sortOrder: "desc" });
      const settings = await this.backend.settings();
      const count = page.length;
      return {
        ok: true,
        ...(settings.displayName ? { display_name: settings.displayName } : {}),
        workouts_last_30_days: count,
        ...(count >= ACTIVITY_PAGE ? { workouts_last_30_days_capped: true } : {}),
      };
    } catch (error) {
      return { ok: false, error: error instanceof UserFacingError ? error.message : describeError(error) };
    }
  }
}

/** The heart rate block of a daily summary, as a heart rate day (or null when it has no data). */
function toHeartRateDayFromSummary(s: WireDailySummary, units: UnitChoice, tz: string): HeartRateDay | null {
  const hr = s.heartRate;
  const date = typeof s.calendarDate === "string" ? s.calendarDate.slice(0, 10) : "unknown";
  const min = hr?.minValue;
  const max = hr?.maxValue;
  const resting = hr?.restingValue;
  // 0 and below are Garmin's "no data" sentinels (a day without the watch), not measurements.
  const no = (v: number | null | undefined) => v === undefined || v === null || v <= 0;
  if (no(min) && no(max) && no(resting)) return null;
  return toHeartRateDay(
    {
      calendarDate: date,
      minHeartRate: min ?? null,
      maxHeartRate: max ?? null,
      restingHeartRate: resting ?? null,
    },
    units,
    tz,
  );
}

/** An IANA time zone name (the profile's timeZone is free text; a zone file path would break dates). */
function isValidIana(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
