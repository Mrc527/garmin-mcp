import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACTIVITY_PAGE,
  ActivityService,
  DAILY_MAX_DAYS,
  LIST_DEFAULT_DAYS,
  MAX_FILE_BYTES,
  SLEEP_MAX_DAYS,
  STATS_CAP,
  STATS_DEFAULT_DAYS,
  WEIGHT_MAX_DAYS,
} from "../../src/activity/service.js";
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
} from "../../src/activity/types.js";
import { addDays, localDateOf } from "../../src/util/dates.js";
import { UserFacingError } from "../../src/util/errors.js";

/** A fixed clock: 2026-11-10 09:00 UTC (10:00 in Europe/Zurich, winter time). */
const NOW = Date.parse("2026-11-10T09:00:00Z");
const TZ = "Europe/Zurich";
/** The local date of NOW in the service's zone. */
const TODAY = "2026-11-10";

// ---------------------------------------------------------------------------------------------
// A fake ActivityBackend that behaves like the Personal API (date/type/search filters, paging)
// and records every call.
// ---------------------------------------------------------------------------------------------

class FakeBackend implements ActivityBackend {
  readonly kind = "garmin" as const;
  readonly calls: Array<{ method: string; args: unknown[] }> = [];

  activities: WireActivity[] = [];
  details = new Map<number, WireActivityDetail>();
  workouts = new Map<number, WireWorkout[]>();
  workoutsError: Error | undefined;
  files = new Map<number, Buffer>();
  fileError: Error | undefined;
  daily: WireDailySummary[] = [];
  sleeps: WireSleep[] = [];
  stressRows: WireStress[] = [];
  batteryRows: WireBodyBattery[] = [];
  hrvRows: WireHrvSummary[] = [];
  weights: WireWeight[] = [];
  vo2: WireVo2Max[] = [];
  heartRateDays: WireHeartRate[] = [];
  fitnessAgeValue: WireFitnessAge | null = null;
  settingsValue: WireSettings = { displayName: "Marco", measurementSystem: "METRIC", timeZone: TZ };
  settingsError: Error | undefined;
  tokenExpiresAt = NOW + 3_600_000;

  private log(method: string, ...args: unknown[]): void {
    this.calls.push({ method, args });
  }

  callsOf(method: string): unknown[][] {
    return this.calls.filter((c) => c.method === method).map((c) => c.args);
  }

  async listActivities(q: ListActivitiesQuery): Promise<WireActivity[]> {
    this.log("listActivities", q);
    let rows = [...this.activities];
    if (q.startDate || q.endDate) {
      rows = rows.filter((a) => {
        const local = a.startTimeGMT ?? a.startTimeLocal;
        const ms = local ? Date.parse(local) : NaN;
        if (!Number.isFinite(ms)) return false;
        const date = localDateOf(ms, TZ);
        return (!q.startDate || date >= q.startDate) && (!q.endDate || date <= q.endDate);
      });
    }
    if (q.activityType) rows = rows.filter((a) => a.activityType?.typeKey === q.activityType);
    if (q.search) rows = rows.filter((a) => (a.activityName ?? "").toLowerCase().includes(q.search.toLowerCase()));
    rows.sort((a, b) => (a.startTimeGMT ?? a.startTimeLocal ?? "").localeCompare(b.startTimeGMT ?? b.startTimeLocal ?? ""));
    if ((q.sortOrder ?? "desc") === "desc") rows.reverse();
    return rows.slice(q.start, q.start + q.limit);
  }

  async getActivity(activityId: number): Promise<WireActivityDetail> {
    this.log("getActivity", activityId);
    const d = this.details.get(activityId);
    if (!d) throw new UserFacingError(`Garmin has no activity with the id ${activityId} for this account.`);
    return d;
  }

  async getActivityWorkouts(activityId: number): Promise<WireWorkout[]> {
    this.log("getActivityWorkouts", activityId);
    if (this.workoutsError) throw this.workoutsError;
    return this.workouts.get(activityId) ?? [];
  }

  async downloadActivity(activityId: number): Promise<Buffer> {
    this.log("downloadActivity", activityId);
    if (this.fileError) throw this.fileError;
    const f = this.files.get(activityId);
    if (!f) throw new UserFacingError(`Garmin has no file for the activity ${activityId}.`);
    return f;
  }

  private window<T>(rows: T[], from: string, to: string, dateOf: (t: T) => string | undefined): T[] {
    return rows.filter((r) => {
      const d = dateOf(r);
      return d !== undefined && (!from || d >= from) && (!to || d <= to);
    });
  }

  async dailySummaries(from: string, to: string): Promise<WireDailySummary[]> {
    this.log("dailySummaries", from, to);
    return this.window(this.daily, from, to, (d) => d.calendarDate ?? undefined);
  }
  async sleep(from: string, to: string): Promise<WireSleep[]> {
    this.log("sleep", from, to);
    return this.window(this.sleeps, from, to, (s) => s.calendarDate ?? undefined);
  }
  async steps(from: string, to: string): Promise<WireSteps[]> {
    this.log("steps", from, to);
    return [];
  }
  async stress(from: string, to: string): Promise<WireStress[]> {
    this.log("stress", from, to);
    return this.window(this.stressRows, from, to, (s) => s.calendarDate ?? undefined);
  }
  async bodyBattery(from: string, to: string): Promise<WireBodyBattery[]> {
    this.log("bodyBattery", from, to);
    return this.window(this.batteryRows, from, to, (b) => b.date ?? undefined);
  }
  async heartRate(date: string): Promise<WireHeartRate | null> {
    this.log("heartRate", date);
    return this.heartRateDays.find((d) => (typeof d.calendarDate === "string" ? d.calendarDate.slice(0, 10) : d.calendarDate?.date) === date) ?? null;
  }
  async hrv(from: string, to: string): Promise<WireHrvSummary[]> {
    this.log("hrv", from, to);
    return this.window(this.hrvRows, from, to, (h) => h.calendarDate ?? undefined);
  }
  async weight(from: string, to: string): Promise<WireWeight[]> {
    this.log("weight", from, to);
    return this.window(this.weights, from, to, (w) => w.calendarDate ?? undefined);
  }
  async fitnessAge(date: string): Promise<WireFitnessAge | null> {
    this.log("fitnessAge", date);
    return this.fitnessAgeValue;
  }
  async vo2max(from: string, to: string): Promise<WireVo2Max[]> {
    this.log("vo2max", from, to);
    return this.window(this.vo2, from, to, (v) => v.generic?.calendarDate ?? v.cycling?.calendarDate ?? v.rowing?.calendarDate ?? undefined);
  }
  async settings(): Promise<WireSettings> {
    this.log("settings");
    if (this.settingsError) throw this.settingsError;
    return this.settingsValue;
  }
  async close(): Promise<void> {}
}

/** One running/cycling activity in the local morning (November: +01:00). */
function act(id: number, date: string, typeKey: string, opts: { distance: number; duration: number; averageSpeed: number; calories: number; averageHR: number; elevationGain?: number } = { distance: 10_000, duration: 3600, averageSpeed: 2.78, calories: 640, averageHR: 152 }): WireActivity {
  return {
    activityId: id,
    activityName: `Activity ${id}`,
    startTimeLocal: `${date}T08:00:00+01:00`,
    startTimeGMT: `${date}T07:00:00Z`,
    endTimeGMT: `${date}T09:00:00Z`,
    activityType: { typeKey },
    ...opts,
  };
}

function service(backend: FakeBackend = new FakeBackend()): ActivityService {
  return new ActivityService(backend, { units: "imperial", timeZone: TZ, readOnly: true, now: () => NOW });
}

const DEFAULT_LIST_RANGE = { startDate: addDays(TODAY, -(LIST_DEFAULT_DAYS - 1)), endDate: TODAY };
const DEFAULT_STATS_RANGE = { startDate: addDays(TODAY, -(STATS_DEFAULT_DAYS - 1)), endDate: TODAY };

// The three activities most tests use (newest first: Fri run, Sat ride, Sun intervals).
function threeActivities(backend: FakeBackend): void {
  backend.activities = [
    act(1, "2026-11-09", "Running", { distance: 10_000, duration: 3600, averageSpeed: 2.78, calories: 640, averageHR: 152, elevationGain: 80 }),
    act(2, "2026-11-08", "Cycling", { distance: 60_000, duration: 5400, averageSpeed: 11.11, calories: 1200, averageHR: 145, elevationGain: 800 }),
    act(3, "2026-11-07", "Running", { distance: 5000, duration: 3000, averageSpeed: 1.67, calories: 400, averageHR: 160 }),
  ];
}

// ---------------------------------------------------------------------------------------------

describe("range handling", () => {
  it("defaults: the list looks 30 days back, the stats 365 days back (both including today)", async () => {
    const b = new FakeBackend();
    threeActivities(b);
    await service(b).listWorkouts();
    await service(b).workoutStats();
    expect(b.callsOf("listActivities")[0][0]).toMatchObject(DEFAULT_LIST_RANGE); // listWorkouts
    expect(b.callsOf("listActivities")[1][0]).toMatchObject(DEFAULT_STATS_RANGE); // workoutStats
  });

  it("a range given to only one end: from is defaultDays before to, to is today", async () => {
    const b = new FakeBackend();
    threeActivities(b);
    const r = await service(b).listWorkouts({ to: "2026-11-05" });
    expect(r.from).toBe(addDays("2026-11-05", -(LIST_DEFAULT_DAYS - 1)));
    expect(r.to).toBe("2026-11-05");
    const stats = await service(b).workoutStats({ to: "2026-11-05" });
    expect(stats.from).toBe(addDays("2026-11-05", -(STATS_DEFAULT_DAYS - 1)));
  });

  it("refuses from after to", async () => {
    await expect(service().listWorkouts({ from: "2026-11-09", to: "2026-11-07" })).rejects.toThrow(`"from" (2026-11-09) is after "to" (2026-11-07).`);
    await expect(service().sleep({ from: "2026-11-09", to: "2026-11-07" })).rejects.toThrow(/is after/);
  });

  it("enforces the per-method maximum range", async () => {
    const s = service();
    await expect(s.sleep({ from: addDays(TODAY, -92), to: TODAY })).rejects.toThrow(`garmin_sleep takes at most ${SLEEP_MAX_DAYS} days per call`);
    await expect(s.dailyActivity({ from: addDays(TODAY, -DAILY_MAX_DAYS), to: TODAY })).rejects.toThrow(`garmin_daily_activity takes at most ${DAILY_MAX_DAYS} days per call`);
    await expect(s.weight({ from: addDays(TODAY, -WEIGHT_MAX_DAYS), to: TODAY })).rejects.toThrow(`garmin_weight takes at most ${WEIGHT_MAX_DAYS} days per call`);
    await expect(s.heartRate({ from: addDays(TODAY, -DAILY_MAX_DAYS), to: TODAY })).rejects.toThrow(`garmin_heart_rate takes at most ${DAILY_MAX_DAYS} days per call`);
    // 92 and 365 days are exactly the allowed maxima.
    expect((await s.sleep({ from: addDays(TODAY, -91), to: TODAY })).from).toBe(addDays(TODAY, -91));
    expect((await s.dailyActivity({ from: addDays(TODAY, -364), to: TODAY })).from).toBe(addDays(TODAY, -364));
  });

  it("reads date-times by the date they fall on in the user's zone", async () => {
    const b = new FakeBackend();
    threeActivities(b);
    // 23:30+01:00 is the evening of 2026-11-08; 00:30+01:00 is the morning of 2026-11-10.
    const r = await service(b).listWorkouts({ from: "2026-11-08T23:30:00+01:00", to: "2026-11-10T00:30:00+01:00" });
    expect(r.from).toBe("2026-11-08");
    expect(r.to).toBe("2026-11-10");
    // A date-time in another zone uses the zone it carries.
    const r2 = await service(b).listWorkouts({ from: "2026-11-09T20:00:00-07:00" }); // 2026-11-10 in Zurich
    expect(r2.from).toBe("2026-11-10");
  });

  it("rejects invalid dates with a clear message", async () => {
    await expect(service().listWorkouts({ from: "garbage" })).rejects.toThrow(/Invalid arguments/); // 7 chars: fails the schema
    await expect(service().listWorkouts({ from: "2026-13-45" })).rejects.toThrow(/Invalid calendar date "2026-13-45"/);
    await expect(service().listWorkouts({ from: "november tenth" })).rejects.toThrow(/Could not parse date\/time/);
    await expect(service().listWorkouts({ from: "2026-11-09", to: "" })).rejects.toThrow(/Invalid arguments/);
  });

  it("takes the units and the zone from the account's settings when the call names none", async () => {
    const b = new FakeBackend();
    threeActivities(b);
    b.settingsValue = { displayName: "Marco", measurementSystem: "METRIC", timeZone: "Asia/Tokyo" };
    const s = new ActivityService(b, { units: "imperial", timeZone: TZ, readOnly: true, now: () => Date.parse("2026-11-10T16:30:00Z") }); // 01:30 the next day in Tokyo
    const r = await s.listWorkouts();
    expect(r.units).toMatchObject({ distance: "km" }); // the account's METRIC wins over the server's imperial
    expect(r.to).toBe("2026-11-11"); // Tokyo's today wins over Zurich's
  });

  it("falls back to the server's zone for an account zone that is not a valid IANA name", async () => {
    const b = new FakeBackend();
    threeActivities(b);
    b.settingsValue = { displayName: "Marco", measurementSystem: "METRIC", timeZone: "Not/AZone" };
    const r = await service(b).listWorkouts();
    expect(r.to).toBe(TODAY); // Zurich (the server's zone)
  });
});

describe("listWorkouts", () => {
  it("asks for one page (20 at most) and maps the answers", async () => {
    const b = new FakeBackend();
    threeActivities(b);
    const r = await service(b).listWorkouts();
    expect(b.callsOf("listActivities")).toEqual([[{ start: 0, limit: 20, startDate: DEFAULT_LIST_RANGE.startDate, endDate: DEFAULT_LIST_RANGE.endDate, activityType: undefined, search: undefined, sortOrder: "desc" }]]);
    expect(r.count).toBe(3);
    expect(r.activities[0]).toMatchObject({ activity_id: 1, sport: "Running", distance: 10, start: "2026-11-09T08:00:00+01:00", duration: "1:00:00", avg_speed: 10 });
    expect(r.activities[2]).toMatchObject({ activity_id: 3 });
    expect(r.next_offset).toBeUndefined(); // 3 < 20: no probe request
  });

  it("reports next_offset with one extra request, and skips pages with offset", async () => {
    const b = new FakeBackend();
    b.activities = Array.from({ length: 25 }, (_, i) => act(100 + i, "2026-11-09", "Running"));
    const page = await service(b).listWorkouts({ limit: 20 });
    expect(page.next_offset).toBe(20);
    expect(b.callsOf("listActivities")).toHaveLength(2); // the page + the one-activity probe
    const rest = await service(b).listWorkouts({ limit: 20, offset: 20 });
    expect(rest.count).toBe(5);
    expect(rest.next_offset).toBeUndefined();
  });

  it("sends the sport as a type key and the search text, and echoes the sport", async () => {
    const b = new FakeBackend();
    threeActivities(b);
    const r = await service(b).listWorkouts({ sport: "trail" });
    expect(b.callsOf("listActivities")[0][0]).toMatchObject({ activityType: "Trail running" });
    expect(r.sport).toBe("trail"); // as given, not the resolved key
    const s = await service(b).listWorkouts({ search: "Activity 2" });
    expect(b.callsOf("listActivities")[1][0]).toMatchObject({ search: "Activity 2" });
    expect(s.activities.map((a) => a.activity_id)).toEqual([2]);
  });

  it("uses the units named in the call", async () => {
    const b = new FakeBackend();
    threeActivities(b);
    const r = await service(b).listWorkouts({ units: "imperial" });
    expect(r.units).toMatchObject({ distance: "mi" });
    expect(r.activities[0].distance).toBe(6.21);
  });

  it("propagates backend errors", async () => {
    const b = new FakeBackend();
    b.listActivities = async () => {
      throw new UserFacingError("The personal API key is no longer valid.");
    };
    await expect(service(b).listWorkouts()).rejects.toThrow("The personal API key is no longer valid.");
  });
});

describe("getWorkout", () => {
  it("returns the full detail and fetches the attached workouts as a bonus", async () => {
    const b = new FakeBackend();
    b.details.set(1, {
      activityId: 1,
      activityName: "Friday run",
      activityTypeDTO: { typeKey: "Running" },
      summaryDTO: { distance: 10_000, duration: 3600, averageSpeed: 2.78, calories: 640, averageHR: 152 },
    });
    b.workouts.set(1, [{ index: 1, workoutName: "Tempo", sport: "Running" }]);
    const a = await service(b).getWorkout({ activity_id: 1 });
    expect(a).toMatchObject({ activity_id: 1, sport: "Running", distance: 10, duration: "1:00:00" });
    expect(a.workouts).toEqual([{ index: 1, workoutName: "Tempo", sport: "Running" }]);
    expect(b.callsOf("getActivityWorkouts")).toEqual([[1]]);
  });

  it("fills in the id when the detail has none, and a missing workout fetch is not fatal", async () => {
    const b = new FakeBackend();
    b.details.set(7, { activityName: "Mystery", activityTypeDTO: { typeKey: "Yoga" }, summaryDTO: { duration: 1800 } });
    b.workoutsError = new Error("no workouts endpoint");
    const a = await service(b).getWorkout({ activity_id: 7 });
    expect(a.activity_id).toBe(7);
    expect(a.duration).toBe("0:30:00");
    expect(a.workouts).toBeUndefined();
  });

  it("validates the id", async () => {
    await expect(service().getWorkout({ activity_id: 0 })).rejects.toThrow(/Invalid arguments/);
    await expect(service().getWorkout({ activity_id: -3 })).rejects.toThrow(/Invalid arguments/);
  });
});

describe("workoutStats", () => {
  it("totals count, time, distance, ascent, energy, weighted heart rate, longest, farthest and dates", async () => {
    const b = new FakeBackend();
    threeActivities(b);
    const r = await service(b).workoutStats({ from: "2026-11-01", to: "2026-11-30" });
    expect(r).toMatchObject({
      count: 3,
      total_duration: "3:20:00",
      total_duration_s: 12_000,
      total_distance: 75, // 75 000 m (the account is METRIC)
      total_ascent: 880, // 80 + 800 m
      total_energy_kcal: 2240,
      avg_hr: 151, // time-weighted
      longest: { activity_id: 2, duration: "1:30:00", duration_s: 5400 },
      farthest: { activity_id: 2 },
      first_date: "2026-11-07",
      last_date: "2026-11-09",
      group_by: "none",
    });
  });

  it("honors the units of the answer (imperial here, the account has none named)", async () => {
    const b = new FakeBackend();
    threeActivities(b);
    b.settingsValue = { displayName: "Marco" }; // no measurementSystem: the server's imperial
    const r = await service(b).workoutStats({ from: "2026-11-01", to: "2026-11-30" });
    expect(r.total_distance).toBe(46.6); // 75 000 m in mi
    expect(r.units).toMatchObject({ distance: "mi" });
    const m = await service(b).workoutStats({ from: "2026-11-01", to: "2026-11-30", units: "metric" });
    expect(m.total_distance).toBe(75);
  });

  it("groups by month, week or sport, sorted", async () => {
    const b = new FakeBackend();
    threeActivities(b);
    const month = await service(b).workoutStats({ from: "2026-11-01", to: "2026-11-30", group_by: "month" });
    expect(month.groups?.map((g) => g.key)).toEqual(["2026-11"]);
    expect(month.groups?.[0]).toMatchObject({ count: 3, total_duration_s: 12_000 });

    const week = await service(b).workoutStats({ from: "2026-11-01", to: "2026-11-30", group_by: "week" });
    expect(week.groups?.map((g) => g.key)).toEqual(["2026-W45", "2026-W46"]); // Sun+Sat in W45, Mon in W46
    expect(week.groups?.[0]).toMatchObject({ key: "2026-W45", count: 2 });

    const sport = await service(b).workoutStats({ from: "2026-11-01", to: "2026-11-30", group_by: "sport" });
    expect(sport.groups?.map((g) => g.key)).toEqual(["Running", "Cycling"]); // sorted by total time, descending
    expect(sport.groups?.[0]).toMatchObject({ key: "Running", count: 2, total_duration_s: 6600 });
  });

  it("filters by sport at the search endpoint", async () => {
    const b = new FakeBackend();
    threeActivities(b);
    const r = await service(b).workoutStats({ from: "2026-11-01", to: "2026-11-30", sport: "bike" });
    expect(b.callsOf("listActivities")[0][0]).toMatchObject({ activityType: "Cycling" });
    expect(r.count).toBe(1);
  });

  it("counts at most the newest STATS_CAP activities, and says so", async () => {
    const b = new FakeBackend();
    b.activities = Array.from({ length: STATS_CAP + 1 }, (_, i) => act(5000 + i, "2026-11-09", "Running"));
    const r = await service(b).workoutStats({ from: "2026-11-01", to: "2026-11-30" });
    expect(r.count).toBe(STATS_CAP);
    expect(b.callsOf("listActivities")).toHaveLength(STATS_CAP / ACTIVITY_PAGE); // 20 pages, then the cap
    expect(r.note).toMatch(/newest 2000 activities.*back to 2026-11-09/s);
  });

  it("stops a scan that needs more requests than the call may send", async () => {
    const b = new FakeBackend();
    b.activities = Array.from({ length: 250 }, (_, i) => act(7000 + i, "2026-11-09", "Running"));
    const s = new ActivityService(b, { units: "metric", timeZone: TZ, readOnly: true, now: () => NOW, maxScanRequests: 2 });
    const r = await s.workoutStats({ from: "2026-11-01", to: "2026-11-30" });
    expect(r.count).toBe(200);
    expect(b.callsOf("listActivities")).toHaveLength(2);
    expect(r.note).toMatch(/more than 2 Garmin requests/);
  });

  it("stops on a short rate limit with the limit's message, and throws on a long one", async () => {
    const b = new FakeBackend();
    b.activities = Array.from({ length: 150 }, (_, i) => act(8000 + i, "2026-11-09", "Running"));
    const original = b.listActivities.bind(b);
    let page = 0;
    b.listActivities = async (q: ListActivitiesQuery) => {
      if (++page === 2) {
        const e = new Error("Try again in 60 seconds.") as Error & { kind: string; waitMs: number };
        e.kind = "rate_limit";
        e.waitMs = 60_000;
        throw e;
      }
      return original(q);
    };
    const r = await service(b).workoutStats({ from: "2026-11-01", to: "2026-11-30" });
    expect(r.count).toBe(100);
    expect(r.note).toMatch(/call limit.*Try again in 60 seconds./s);

    const b2 = new FakeBackend();
    b2.activities = [...b.activities];
    let p2 = 0;
    b2.listActivities = async (q: ListActivitiesQuery) => {
      if (++p2 === 2) {
        const e = new Error("Try again in 30 minutes.") as Error & { kind: string; waitMs: number };
        e.kind = "rate_limit";
        e.waitMs = 30 * 60_000; // longer than the short-limit threshold
        throw e;
      }
      return original(q);
    };
    await expect(service(b2).workoutStats({ from: "2026-11-01", to: "2026-11-30" })).rejects.toThrow("Try again in 30 minutes.");
  });

  it("answers an empty range without a note", async () => {
    const b = new FakeBackend();
    threeActivities(b);
    const r = await service(b).workoutStats({ from: "2026-12-01", to: "2026-12-31" });
    expect(r.count).toBe(0);
    expect(r.total_duration).toBe("0:00:00");
    expect(r.note).toBeUndefined();
    expect(r.first_date).toBeUndefined();
  });
});

describe("exportFit", () => {
  const zip = Buffer.from("PK\x03\x04 a fit file");

  it("returns the file with a name and its size", async () => {
    const b = new FakeBackend();
    b.files.set(1, zip);
    const r = await service(b).exportFit({ activity_id: 1 });
    expect(r).toEqual({ activity_id: 1, bytes: zip.length, file_name: "garmin-activity-1.zip", data: zip });
  });

  it("refuses an empty file, a file over 20 MB, and a refusal from the HTTP layer", async () => {
    const b = new FakeBackend();
    b.files.set(1, Buffer.alloc(0));
    await expect(service(b).exportFit({ activity_id: 1 })).rejects.toThrow(/empty file for activity 1/);

    b.files.set(2, Buffer.alloc(MAX_FILE_BYTES + 1));
    await expect(service(b).exportFit({ activity_id: 2 })).rejects.toThrow(/20\.0 MB.*more than the 20 MB/s);

    const big: Error & { kind: string } = Object.assign(new Error("file too large"), { kind: "too_large" });
    b.files.delete(2);
    b.files.set(3, zip);
    b.fileError = big;
    await expect(service(b).exportFit({ activity_id: 3 })).rejects.toThrow(/larger than 20 MB/);
  });

  it("propagates other backend errors unchanged", async () => {
    const b = new FakeBackend();
    b.fileError = new UserFacingError("The connection to Garmin failed.");
    await expect(service(b).exportFit({ activity_id: 1 })).rejects.toThrow("The connection to Garmin failed.");
  });
});

describe("dailyActivity", () => {
  function day(date: string, opts: Partial<WireDailySummary> = {}): WireDailySummary {
    return {
      calendarDate: date,
      movement: { steps: { goal: 10_000, value: 10_000, distanceInMeters: 8000 } },
      calories: { burnedResting: 1700, burnedActive: 800, burnedTotal: 2500 },
      heartRate: { minValue: 45, maxValue: 160, restingValue: 58 },
      ...opts,
    };
  }

  it("makes one request for the range (any size up to the maximum), and sums per day", async () => {
    const b = new FakeBackend();
    b.daily = [day("2026-11-09"), day("2026-11-10", { movement: { steps: { value: 0 } } })];
    const r = await service(b).dailyActivity({ from: "2026-11-09", to: "2026-11-10" });
    expect(b.callsOf("dailySummaries")).toEqual([["2026-11-09", "2026-11-10"]]);
    expect(r.days).toHaveLength(2);
    expect(r.days[0]).toMatchObject({ date: "2026-11-09", steps: 10_000, distance: 8, energy_kcal: 2500, resting_hr: 58 });
    expect(r.days[1].steps).toBeNull();
    expect(r.days_with_data).toBe(2); // the 0-step day still counts: it has calories and heart-rate data
    expect(r.totals).toEqual({ steps: 10_000, energy_kcal: 5000 });
    expect(r.averages).toEqual({ steps: 10_000, energy_kcal: 2500 }); // per non-null value (the 0-step day drops out of the steps average)
  });

  it("does not count a day that has only its step goal as a day with data", async () => {
    const b = new FakeBackend();
    b.daily = [day("2026-11-09"), day("2026-11-10", { movement: { steps: { goal: 10_000 } }, calories: {}, heartRate: {} })];
    const r = await service(b).dailyActivity({ from: "2026-11-09", to: "2026-11-10" });
    expect(r.days).toHaveLength(2); // the row is kept
    expect(r.days[1]).toMatchObject({ date: "2026-11-10", empty: true, steps: null });
    expect(r.days_with_data).toBe(1);
  });

  it("joins the VO2max by date when asked", async () => {
    const b = new FakeBackend();
    b.daily = [day("2026-11-09"), day("2026-11-10")];
    b.vo2 = [{ generic: { calendarDate: "2026-11-09", vo2MaxPreciseValue: 48.23 } }];
    const joined = await service(b).dailyActivity({ from: "2026-11-09", to: "2026-11-10", include_vo2max: true });
    expect(b.callsOf("vo2max")).toEqual([["2026-11-09", "2026-11-10"]]);
    expect(joined.days[0].vo2max).toBe(48.2);
    expect(joined.days[1].vo2max).toBeNull();
    const without = await service(b).dailyActivity({ from: "2026-11-09", to: "2026-11-10" });
    expect(b.callsOf("vo2max")).toHaveLength(1); // not asked for again
    expect(without.days[0].vo2max).toBeNull();
  });

  it("requires from and to", async () => {
    await expect(service().dailyActivity({} as never)).rejects.toThrow(/Invalid arguments/);
    await expect(service().dailyActivity({ from: "2026-11-09" } as never)).rejects.toThrow(/Invalid arguments/);
  });
});

describe("sleep", () => {
  function night(id: number, date: string, startLocal: string, opts: Partial<WireSleep> = {}): WireSleep {
    return {
      id,
      calendarDate: date,
      sleepTimeSeconds: 21_600,
      sleepStartTimestampLocal: startLocal,
      sleepEndTimestampLocal: `${date}T05:00:00+01:00`,
      deepSleepSeconds: 3600,
      lightSleepSeconds: 10_800,
      remSleepSeconds: 5400,
      awakeSleepSeconds: 1800,
      averageHeartRate: 52,
      ...opts,
    };
  }

  it("asks from the day before, dedupes, filters to the range, and sorts by start", async () => {
    const b = new FakeBackend();
    b.sleeps = [
      night(1, "2026-11-08", "2026-11-07T23:00:00+01:00"), // before the range
      night(2, "2026-11-09", "2026-11-08T23:00:00+01:00"),
      night(3, "2026-11-10", "2026-11-09T23:00:00+01:00", { sleepTimeSeconds: 22_500, averageHeartRate: 56, deepSleepSeconds: 3900, lightSleepSeconds: 11_100, awakeSleepSeconds: 2100 }),
      night(3, "2026-11-10", "2026-11-09T23:00:00+01:00"), // a duplicate (Garmin answers it twice)
      night(4, "2026-11-10", "2026-11-10T13:00:00+01:00", { sleepTimeSeconds: 0, napTimeSeconds: 1800 }), // a nap
    ];
    const r = await service(b).sleep({ from: "2026-11-09", to: "2026-11-10" });
    expect(b.callsOf("sleep")).toEqual([["2026-11-08", "2026-11-10"]]); // the day before, so the night that ends on `from` is in
    expect(r.count).toBe(3);
    expect(r.sleeps.map((s) => s.date)).toEqual(["2026-11-09", "2026-11-10", "2026-11-10"]);
    expect(r.sleeps[0]).toMatchObject({ is_nap: false, duration: "6:00", hr_avg: 52 });
    expect(r.sleeps[2]).toMatchObject({ is_nap: true });
  });

  it("averages over the nights, not the naps", async () => {
    const b = new FakeBackend();
    b.sleeps = [
      night(2, "2026-11-09", "2026-11-08T23:00:00+01:00"),
      night(3, "2026-11-10", "2026-11-09T23:00:00+01:00", { sleepTimeSeconds: 22_500, averageHeartRate: 56, deepSleepSeconds: 3900, lightSleepSeconds: 11_100, awakeSleepSeconds: 2100 }),
      night(4, "2026-11-10", "2026-11-10T13:00:00+01:00", { sleepTimeSeconds: 0, napTimeSeconds: 1800, averageHeartRate: 70 }),
    ];
    const r = await service(b).sleep({ from: "2026-11-09", to: "2026-11-10" });
    expect(r.averages).toEqual({ duration: "6:08", duration_s: 22_050, deep_s: 3750, light_s: 10_950, rem_s: 5400, hr_avg: 54 });
  });
});

describe("stress, body battery, HRV, heart rate", () => {
  it("stress: one row per day, sorted, with the share of days that have data", async () => {
    const b = new FakeBackend();
    b.stressRows = [
      { calendarDate: "2026-11-10", values: { avg: 30, max: 70 } },
      { calendarDate: "2026-11-09", values: { avg: -1, max: -1 } }, // a Garmin day with no data
    ];
    const r = await service(b).stress({ from: "2026-11-09", to: "2026-11-10" });
    expect(r.count).toBe(2);
    expect(r.days.map((d) => d.date)).toEqual(["2026-11-09", "2026-11-10"]);
    expect(r.days_with_data).toBe(1); // the -1 values read as null
  });

  it("body battery: one row per day, sorted", async () => {
    const b = new FakeBackend();
    b.batteryRows = [
      { date: "2026-11-10", charged: 40, drained: 30 },
      { date: "2026-11-09", charged: 55, drained: 20 },
    ];
    const r = await service(b).bodyBattery({ from: "2026-11-09", to: "2026-11-10" });
    expect(r.days.map((d) => [d.date, d.charged, d.drained])).toEqual([
      ["2026-11-09", 55, 20],
      ["2026-11-10", 40, 30],
    ]);
  });

  it("hrv: one row per day, sorted", async () => {
    const b = new FakeBackend();
    b.hrvRows = [
      { calendarDate: "2026-11-10", lastNightAvg: 50, weeklyAvg: 55, status: "Balanced" },
      { calendarDate: "2026-11-09", lastNightAvg: 45, weeklyAvg: 55 },
    ];
    const r = await service(b).hrv({ from: "2026-11-09", to: "2026-11-10" });
    expect(r.days.map((d) => d.date)).toEqual(["2026-11-09", "2026-11-10"]);
    expect(r.days[1]).toMatchObject({ last_night_avg: 50, status: "Balanced" });
  });

  it("heart rate: one day takes the dedicated endpoint, a range the daily summaries", async () => {
    const b = new FakeBackend();
    b.heartRateDays = [{ calendarDate: { date: "2026-11-10" }, minHeartRate: 44, maxHeartRate: 180, restingHeartRate: 58, lastSevenDaysAvgRestingHeartRate: 61.2 }];
    b.daily = [
      { calendarDate: "2026-11-09", heartRate: { minValue: 45, maxValue: 160, restingValue: 58 } },
      { calendarDate: "2026-11-10", heartRate: null },
    ];
    const one = await service(b).heartRate({ from: "2026-11-10", to: "2026-11-10" });
    expect(one.source).toBe("daily_heart_rate");
    expect(b.callsOf("heartRate")).toEqual([["2026-11-10"]]);
    expect(b.callsOf("dailySummaries")).toHaveLength(0);
    expect(one.days).toEqual([{ date: "2026-11-10", min: 44, max: 180, resting: 58, resting_avg_7d: 61 }]);

    const range = await service(b).heartRate({ from: "2026-11-09", to: "2026-11-10" });
    expect(range.source).toBe("daily_summaries");
    expect(range.count).toBe(1); // the day without a heart rate block is left out
    expect(range.days[0]).toMatchObject({ date: "2026-11-09", resting: 58 });
  });
});

describe("weight", () => {
  it("keeps the last measurement of each day", async () => {
    const b = new FakeBackend();
    b.weights = [
      { calendarDate: "2026-11-09", weight: 76.0, timestampGMT: 100 },
      { calendarDate: "2026-11-09", weight: 76.3, timestampGMT: 200 }, // the later reading of the day
      { calendarDate: "2026-11-10", weight: 75.9, timestampGMT: 50 },
    ];
    const r = await service(b).weight({ from: "2026-11-09", to: "2026-11-10" });
    expect(r.count).toBe(2);
    expect(r.days.map((d) => d.weight)).toEqual([76.3, 75.9]); // kg (the account is METRIC)
  });

  it("uses the units named in the call", async () => {
    const b = new FakeBackend();
    b.weights = [{ calendarDate: "2026-11-09", weight: 76.234, weightDelta: -0.12 }];
    const r = await service(b).weight({ from: "2026-11-09", to: "2026-11-09", units: "metric" });
    expect(r.days[0]).toMatchObject({ date: "2026-11-09", weight: 76.2, delta: -0.1 });
  });
});

describe("fitnessAge", () => {
  it("defaults to today in the user's zone", async () => {
    const b = new FakeBackend();
    await service(b).fitnessAge();
    expect(b.callsOf("fitnessAge")).toEqual([[TODAY]]);
  });

  it("passes the given date, and answers a stub when the account has no fitness age yet", async () => {
    const b = new FakeBackend();
    const r = await service(b).fitnessAge({ date: "2026-11-09" });
    expect(b.callsOf("fitnessAge")).toEqual([["2026-11-09"]]);
    expect(r.fitness_age).toEqual({ date: "2026-11-09", chronological_age: null });
  });

  it("converts the wire answer", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse("2026-11-10T09:00:00Z"));
    const b = new FakeBackend();
    b.fitnessAgeValue = {
      chronologicalAge: 38,
      fitnessAge: 34.6,
      achievableFitnessAge: 31.2,
      previousFitnessAge: 36,
      components: { vo2max: { value: 48, priority: 1, stale: false }, lthr: { value: 168, priority: 2, stale: false } },
    };
    const r = await service(b).fitnessAge({ date: "2026-11-09" });
    expect(r.fitness_age).toEqual({ date: "2026-11-09", chronological_age: 38, fitness_age: 34.6, achievable_fitness_age: 31.2, previous_fitness_age: 36, priority_component: "lthr" }); // the asked date, not "today"
    // Without a date: today in the account's zone.
    expect((await service(b).fitnessAge({})).fitness_age.date).toBe(TODAY);
  });
});

describe("accountInfo", () => {
  it("maps the profile settings and the token expiry", async () => {
    const b = new FakeBackend();
    b.settingsValue = { displayName: " Marco ", preferredLocale: "de", measurementSystem: "US_CUSTOMARY", timeZone: "Europe/Rome" };
    const r = await service(b).accountInfo();
    expect(r.account).toEqual({ display_name: "Marco", locale: "de", measurement_system: "us customary", time_zone: "Europe/Rome", token_expires_at: new Date(NOW + 3_600_000).toISOString() });
    expect(r.units).toMatchObject({ distance: "mi" }); // US_CUSTOMARY reads as imperial
  });
});

describe("check", () => {
  it("answers ok with the profile name and the 30-day workout count", async () => {
    const b = new FakeBackend();
    b.activities = Array.from({ length: 5 }, (_, i) => act(90 + i, "2026-11-09", "Running"));
    const r = await service(b).check();
    expect(r).toEqual({ ok: true, display_name: "Marco", workouts_last_30_days: 5 });
    expect(b.callsOf("listActivities")[0][0]).toMatchObject({ start: 0, limit: ACTIVITY_PAGE, ...DEFAULT_LIST_RANGE, sortOrder: "desc" });
  });

  it("flags the count as capped when it fills the one request it reads", async () => {
    const b = new FakeBackend();
    b.activities = Array.from({ length: ACTIVITY_PAGE }, (_, i) => act(90 + i, "2026-11-09", "Running"));
    const r = await service(b).check();
    expect(r.workouts_last_30_days).toBe(100);
    expect(r.workouts_last_30_days_capped).toBe(true);
  });

  it("never throws: a failed settings or list call is a plain error answer", async () => {
    const b = new FakeBackend();
    b.settingsError = new UserFacingError("The personal API key is no longer valid.");
    expect(await service(b).check()).toEqual({ ok: false, error: "The personal API key is no longer valid." });

    const b2 = new FakeBackend();
    b2.settingsError = new Error("ECONNRESET");
    expect(await service(b2).check()).toEqual({ ok: false, error: "ECONNRESET" });

    const b3 = new FakeBackend();
    b3.listActivities = async () => {
      throw new UserFacingError("Garmin answered with HTTP 503.");
    };
    expect(await service(b3).check()).toEqual({ ok: false, error: "Garmin answered with HTTP 503." });
  });
});
