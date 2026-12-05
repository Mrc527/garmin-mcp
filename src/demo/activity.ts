/**
 * The in-memory account of a demo account (docs/DESIGN.md section 10): a data holder
 * (DemoActivityStore) and an ActivityBackend on top of it (DemoActivityBackend). Nothing leaves
 * the server.
 *
 * The backend behaves like the Garmin Personal API as far as the ActivityService can tell
 * (docs/garmin-api.md): the same wire shapes (src/activity/types.ts) and the same rules the
 * service expects of a backend - calendar dates, both ends included, activities paged by
 * offset. The sample data is invented (activity-data.ts), deterministic per day, and is
 * regenerated on every reset of the store.
 */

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
  WireSplitSummary,
  WireSteps,
  WireStress,
  WireVo2Max,
  WireWeight,
  WireWorkout,
} from "../activity/types.js";
import { addDays, daysBetween, localDateOf } from "../util/dates.js";
import { NotFoundError, UserFacingError } from "../util/errors.js";
import {
  DEMO_TIME_ZONE,
  DATA_DAYS,
  fitLike,
  makeDemoData,
  zipWithFit,
  type DemoActivityData,
  type DemoDay,
  type DemoData,
} from "./activity-data.js";

// ---------------------------------------------------------------------------------------------
// Errors (shaped like the answers of the Personal API, as src/garmin/http.ts reports them)
// ---------------------------------------------------------------------------------------------

/** A request the demo API would refuse. `status` is the HTTP status the real API answers with. */
export class DemoGarminError extends UserFacingError {
  readonly kind = "http" as const;

  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "DemoGarminError";
  }
}

/** HTTP 404 from the API: an activity id that does not exist. */
export class DemoNotFoundError extends NotFoundError {
  readonly status = 404;

  constructor(message: string) {
    super(message);
    this.name = "DemoNotFoundError";
  }
}

// ---------------------------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------------------------

export interface DemoActivityStoreOptions {
  /** Clock (epoch ms) for the sample data and for "now" (tests). */
  now?: () => number;
  /** The demo person's time zone (default DEMO_TIME_ZONE). */
  timeZone?: string;
}

/** One demo account's Garmin data, kept in memory. */
export class DemoActivityStore {
  readonly timeZone: string;
  /** When the current sample data was made (epoch ms). */
  resetAt = 0;
  /** The sample data (the activities and the one wellness row per day). */
  data: DemoData = { firstDate: "", lastDate: "", settings: {}, activities: [], days: new Map(), fitnessAge: {}, fitnessAgeDate: "" };
  private byId = new Map<number, DemoActivityData>();
  private readonly clock: () => number;

  constructor(opts: DemoActivityStoreOptions = {}) {
    this.clock = opts.now ?? (() => Date.now());
    this.timeZone = opts.timeZone ?? DEMO_TIME_ZONE;
    this.reset(this.clock());
  }

  now(): number {
    return this.clock();
  }

  /** The first and last date of the current sample data (YYYY-MM-DD, local). */
  get firstDate(): string {
    return this.data.firstDate;
  }

  get lastDate(): string {
    return this.data.lastDate;
  }

  /** Throw away every change: fresh sample data relative to `at`. */
  reset(at: number = this.clock()): void {
    this.resetAt = at;
    const last = localDateOf(at, this.timeZone);
    const first = addDays(last, -(DATA_DAYS - 1));
    this.data = makeDemoData(first, last, this.timeZone, at);
    this.byId = new Map(this.data.activities.map((a) => [a.detail.activityId ?? 0, a]));
  }

  /** All activities, oldest first. */
  activities(): readonly DemoActivityData[] {
    return this.data.activities;
  }

  /** An activity by id (undefined when there is none). */
  activity(id: number): DemoActivityData | undefined {
    return this.byId.get(id);
  }

  /** The wellness row of a local date (undefined outside the span of data). */
  day(date: string): DemoDay | undefined {
    return this.data.days.get(date);
  }
}

// ---------------------------------------------------------------------------------------------
// Backend
// ---------------------------------------------------------------------------------------------

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The demo's attached training steps, for the activities that have one. */
function workoutsOf(id: number): WireWorkout[] {
  if (id % 7 !== 0) return [];
  return [
    {
      index: 1,
      workoutName: "Intervals",
      timeCreated: new Date(0).toISOString(),
      sport: "Running",
      steps: [
        { stepIndex: 1, name: "Warm up", durationType: "Time", durationValue: 600 },
        { stepIndex: 2, name: "Intervals", intensity: "High", durationType: "Time", durationValue: 900 },
        { stepIndex: 3, name: "Cool down", durationType: "Time", durationValue: 600 },
      ],
    },
  ];
}

/** A few splits of an activity, per kilometer (what the detail's splitSummaries carries). */
function splitsOf(a: DemoActivityData): WireSplitSummary[] {
  const summary = a.detail.summaryDTO;
  const durationS = summary?.duration;
  const distance = summary?.distance;
  if (typeof durationS !== "number" || durationS <= 0 || typeof distance !== "number" || distance <= 0) return [];
  const perKm = durationS / (distance / 1000);
  const splits: WireSplitSummary[] = [];
  for (let i = 0; i < Math.min(20, Math.ceil(distance / 1000)); i++) {
    splits.push({
      noOfSplits: i + 1,
      duration: perKm,
      elapsedDuration: perKm,
      distance: 1000,
      averageSpeed: 1000 / perKm,
      averageHR: summary?.averageHR ? Math.round((summary.averageHR * (i + 1)) / (i + 1)) : null,
      maxHR: summary?.maxHR ?? null,
    });
  }
  return splits;
}

/** An ActivityBackend on a DemoActivityStore. */
export class DemoActivityBackend implements ActivityBackend {
  readonly kind = "demo" as const;

  constructor(readonly store: DemoActivityStore) {}

  /** Calendar dates in [from, to] (both included) that have a row. */
  private dates(from: string, to: string, what: string): string[] {
    if (!DATE.test(from) || !DATE.test(to) || from > to) {
      throw new DemoGarminError(400, `Garmin says the request is not valid (${what}, HTTP 400): the dates must be YYYY-MM-DD and "from" must not be after "to".`);
    }
    if (daysBetween(from, to) > 400) {
      throw new DemoGarminError(400, `Garmin says the request is not valid (${what}, HTTP 400): the date range is too long.`);
    }
    const out: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      if (this.store.day(d) !== undefined) out.push(d);
    }
    return out;
  }

  // ---------------------------------------------------------------------------------------------
  // Activities
  // ---------------------------------------------------------------------------------------------

  async listActivities(q: ListActivitiesQuery): Promise<WireActivity[]> {
    const tz = this.store.timeZone;
    const matches = (a: DemoActivityData): boolean => {
      if (q.startDate !== undefined || q.endDate !== undefined) {
        const startMs = Date.parse(a.wire.startTimeLocal ?? a.wire.startTimeGMT ?? "");
        if (!Number.isFinite(startMs)) return true;
        const d = localDateOf(startMs, tz);
        if (q.startDate !== undefined && d < q.startDate) return false;
        if (q.endDate !== undefined && d > q.endDate) return false;
      }
      if (q.activityType !== undefined && (a.detail.activityTypeDTO?.typeKey ?? a.wire.activityType?.typeKey) !== q.activityType) return false;
      if (q.search !== undefined) {
        const needle = q.search.toLowerCase();
        const inName = (a.detail.activityName ?? a.wire.activityName ?? "").toLowerCase().includes(needle);
        const inDesc = (a.detail.description ?? a.wire.description ?? "").toLowerCase().includes(needle);
        if (!inName && !inDesc) return false;
      }
      return true;
    };
    const dir = q.sortOrder === "asc" ? 1 : -1;
    const startOf = (a: DemoActivityData) => Date.parse(a.wire.startTimeLocal ?? a.wire.startTimeGMT ?? "") || 0;
    const found = this.store
      .activities()
      .filter(matches)
      .sort((x, y) => dir * (startOf(x) - startOf(y)) || (x.detail.activityId ?? 0) - (y.detail.activityId ?? 0))
      .slice(q.start, q.start + q.limit)
      .map((a) => structuredClone(a.wire));
    return found;
  }

  async getActivity(activityId: number): Promise<WireActivityDetail> {
    const a = this.store.activity(activityId);
    if (!a) throw new DemoNotFoundError(`Garmin has no activity with the id ${activityId}.`);
    const detail = structuredClone(a.detail);
    detail.splitSummaries = splitsOf(a);
    detail.metadataDTO = {
      isOriginal: true,
      fileFormat: { formatId: 1, formatKey: "fit" },
      lastUpdateDate: detail.summaryDTO?.startTimeLocal ?? undefined,
      uploadedDate: detail.summaryDTO?.startTimeLocal ?? undefined,
      manufacturer: "Garmin",
      sensors: [{ manufacturer: "Garmin", productName: "Fenix 8", batteryLevel: 80 }],
    };
    return detail;
  }

  async getActivityWorkouts(activityId: number): Promise<WireWorkout[]> {
    if (!this.store.activity(activityId)) throw new DemoNotFoundError(`Garmin has no activity with the id ${activityId}.`);
    return workoutsOf(activityId);
  }

  async downloadActivity(activityId: number): Promise<Buffer> {
    if (!this.store.activity(activityId)) throw new DemoNotFoundError(`Garmin has no activity with the id ${activityId}.`);
    return zipWithFit(activityId, fitLike(activityId));
  }

  // ---------------------------------------------------------------------------------------------
  // Daily wellness (one row per local date, both ends included)
  // ---------------------------------------------------------------------------------------------

  async dailySummaries(from: string, to: string): Promise<WireDailySummary[]> {
    return this.dates(from, to, "the daily summaries").map((d) => structuredClone(this.store.day(d)!.summary));
  }

  async sleep(from: string, to: string): Promise<WireSleep[]> {
    return this.dates(from, to, "the sleep data").map((d) => structuredClone(this.store.day(d)!.sleep));
  }

  async steps(from: string, to: string): Promise<WireSteps[]> {
    return this.dates(from, to, "the steps").map((d) => structuredClone(this.store.day(d)!.steps));
  }

  async stress(from: string, to: string): Promise<WireStress[]> {
    return this.dates(from, to, "the stress data").map((d) => structuredClone(this.store.day(d)!.stress));
  }

  async heartRate(date: string): Promise<WireHeartRate | null> {
    if (!DATE.test(date)) throw new DemoGarminError(400, "Garmin says the request is not valid (the heart rate, HTTP 400): the date must be YYYY-MM-DD.");
    return this.store.day(date) ? structuredClone(this.store.day(date)!.heartRate) : null;
  }

  async bodyBattery(from: string, to: string): Promise<WireBodyBattery[]> {
    return this.dates(from, to, "the body battery data").map((d) => structuredClone(this.store.day(d)!.bodyBattery));
  }

  async hrv(from: string, to: string): Promise<WireHrvSummary[]> {
    return this.dates(from, to, "the HRV data").map((d) => structuredClone(this.store.day(d)!.hrv));
  }

  async weight(from: string, to: string): Promise<WireWeight[]> {
    const out: WireWeight[] = [];
    for (const d of this.dates(from, to, "the weight data")) {
      const w = this.store.day(d)!.weight;
      if (w) out.push(structuredClone(w));
    }
    return out;
  }

  async fitnessAge(date: string): Promise<WireFitnessAge | null> {
    if (!DATE.test(date)) throw new DemoGarminError(400, "Garmin says the request is not valid (the fitness age, HTTP 400): the date must be YYYY-MM-DD.");
    return date >= this.store.firstDate && date <= this.store.data.fitnessAgeDate ? structuredClone(this.store.data.fitnessAge) : null;
  }

  async vo2max(from: string, to: string): Promise<WireVo2Max[]> {
    const out: WireVo2Max[] = [];
    for (const d of this.dates(from, to, "the VO2max data")) {
      const v = this.store.day(d)!.vo2max;
      if (v) out.push(structuredClone(v));
    }
    return out;
  }

  // ---------------------------------------------------------------------------------------------
  // Account
  // ---------------------------------------------------------------------------------------------

  async settings(): Promise<WireSettings> {
    return structuredClone(this.store.data.settings);
  }

  async close(): Promise<void> {
    // The store outlives the backend (it is reset by the demo registry).
  }
}
