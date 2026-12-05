/**
 * The demo account's data holder and backend (src/demo): the sample data is deterministic per
 * day, the backend behaves like the Personal API (dates both ends included, paged lists, 404s
 * for unknown ids), and its answers are clones, not the stored data.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { addDays, localDateOf } from "../../src/util/dates.js";
import {
  DATA_DAYS,
  DEMO_SETTINGS,
  DEMO_TIME_ZONE,
  DEMO_USERNAME,
} from "../../src/demo/activity-data.js";
import { DemoActivityBackend, DemoActivityStore, DemoGarminError, DemoNotFoundError } from "../../src/demo/activity.js";

const NOW = Date.parse("2026-11-10T12:00:00Z");
const TZ = DEMO_TIME_ZONE;
const store = () => new DemoActivityStore({ now: () => NOW });
const backend = () => new DemoActivityBackend(store());

afterEach(() => {
  vi.restoreAllMocks();
});

describe("DemoActivityStore", () => {
  it("regenerates DATA_DAYS of data, ending at the clock's today", () => {
    const s = store();
    const last = localDateOf(NOW, TZ);
    expect(s.lastDate).toBe(last);
    expect(s.firstDate).toBe(addDays(last, -(DATA_DAYS - 1)));
    expect(s.data.days.size).toBe(DATA_DAYS);
    expect(s.data.settings.displayName).toBe(DEMO_SETTINGS.displayName);
    expect(s.data.settings.timeZone).toBe(TZ);
  });

  it("is deterministic: two stores at the same instant hold the same rows", () => {
    const a = store();
    const b = new DemoActivityStore({ now: () => NOW });
    expect(a.activities().length).toBe(b.activities().length);
    expect(a.activities().map((x) => x.detail.activityName)).toEqual(b.activities().map((x) => x.detail.activityName));
    for (const [date, day] of a.data.days) expect(b.data.days.get(date)).toEqual(day);
  });

  it("a day's wellness values depend only on its calendar date", () => {
    const early = new DemoActivityStore({ now: () => NOW - 86_400_000 * 5 });
    const late = store();
    const date = late.firstDate; // a day that exists in both windows
    expect(early.data.days.get(date)!.summary).toEqual(late.data.days.get(date)!.summary);
  });

  it("reset regenerates everything relative to the new instant", () => {
    const s = store();
    const before = s.lastDate;
    const beforeActivities = s.activities();
    s.reset(NOW + 86_400_000 * 3);
    expect(s.lastDate).toBe(addDays(before, 3));
    expect(s.firstDate).toBe(addDays(s.lastDate, -(DATA_DAYS - 1)));
    expect(s.data.activities).not.toBe(beforeActivities);
    expect(s.data.activities.length).toBeGreaterThan(0);
  });

  it("answers lookups by id and by date", () => {
    const s = store();
    const first = s.activities()[0]!;
    expect(s.activity(first.detail.activityId!)).toBe(first);
    expect(s.activity(99_999_999)).toBeUndefined();
    const day = s.day(s.lastDate)!;
    expect(day.summary.calendarDate).toBe(s.lastDate);
    expect(s.day("1999-01-01")).toBeUndefined();
  });
});

describe("DemoActivityBackend", () => {
  const ALL = { start: 0, limit: 100 };

  it("lists activities ordered and paged by start/limit", async () => {
    const b = backend();
    const asc = await b.listActivities({ ...ALL, sortOrder: "asc" });
    const desc = await b.listActivities({ ...ALL, sortOrder: "desc" });
    expect(asc.length).toBeGreaterThan(5);
    expect(desc.length).toBe(asc.length);
    const times = (xs: typeof asc) => xs.map((a) => Date.parse(a.startTimeLocal ?? a.startTimeGMT ?? ""));
    const up = times(asc);
    for (let i = 1; i < up.length; i++) expect(up[i]!).toBeGreaterThanOrEqual(up[i - 1]!);
    expect(times(desc)).toEqual([...up].reverse());
    const page = await b.listActivities({ ...ALL, start: 5, limit: 5, sortOrder: "asc" });
    expect(page).toEqual(asc.slice(5, 10));
  });

  it("filters by calendar date, type and search", async () => {
    const b = backend();
    const all = await b.listActivities(ALL);
    const date = localDateOf(Date.parse(all[0]!.startTimeLocal ?? all[0]!.startTimeGMT ?? ""), TZ);
    const byDate = await b.listActivities({ ...ALL, startDate: date, endDate: date });
    expect(byDate.length).toBeGreaterThan(0);
    for (const a of byDate) {
      expect(localDateOf(Date.parse(a.startTimeLocal ?? a.startTimeGMT ?? ""), TZ)).toBe(date);
    }
    const cycling = await b.listActivities({ ...ALL, activityType: "Cycling" });
    for (const a of cycling) expect(a.activityType?.typeKey).toBe("Cycling");
    expect(cycling.length).toBe(all.filter((a) => a.activityType?.typeKey === "Cycling").length);
    const name = all.find((a) => (a.activityName ?? "").length > 0)!.activityName!;
    const found = await b.listActivities({ ...ALL, search: name.toLowerCase() });
    expect(found.length).toBeGreaterThan(0);
    for (const a of found) expect(a.activityName).toBe(name);
    expect(all.filter((a) => a.activityName === name).length).toBe(found.length);
  });

  it("returns 404 for an unknown activity and the full detail for a known one", async () => {
    const b = backend();
    const known = (await b.listActivities(ALL)).find((a) => a.activityId !== undefined && a.activityId % 7 === 0)!;
    const detail = await b.getActivity(known.activityId!);
    expect(detail.activityId).toBe(known.activityId);
    expect(detail.metadataDTO?.manufacturer).toBe("Garmin");
    if ((detail.summaryDTO?.distance ?? 0) > 0) expect(detail.splitSummaries?.length).toBeGreaterThan(0);
    const workouts = await b.getActivityWorkouts(known.activityId!);
    expect(workouts).toHaveLength(1);
    expect(workouts[0]!.steps?.map((s) => s.stepIndex)).toEqual([1, 2, 3]);
    const none = await b.getActivityWorkouts((await b.listActivities(ALL)).find((a) => (a.activityId ?? 1) % 7 !== 0)!.activityId!);
    expect(none).toEqual([]);
    const err = await b.getActivity(99_999_999).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DemoNotFoundError);
    expect((err as DemoNotFoundError).status).toBe(404);
    const wd = await b.getActivityWorkouts(99_999_999).catch((e: unknown) => e);
    expect(wd).toBeInstanceOf(DemoNotFoundError);
  });

  it("downloads an activity as a ZIP with its FIT file inside", async () => {
    const b = backend();
    const id = (await b.listActivities(ALL))[0]!.activityId!;
    const zip = await b.downloadActivity(id);
    expect(zip.subarray(0, 2)).toEqual(Buffer.from("PK"));
    expect(zip.toString("latin1")).toContain(`activity-${id}.fit`);
    const err = await b.downloadActivity(99_999_999).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DemoNotFoundError);
  });

  it("answers range queries with one row per date, both ends included", async () => {
    const b = backend();
    const s = b.store;
    const from = addDays(s.firstDate, 1);
    const to = addDays(s.firstDate, 3);
    const dates = [from, addDays(from, 1), to];
    const calendarOf = (r: { calendarDate?: unknown }) =>
      typeof r.calendarDate === "string" ? r.calendarDate : (r.calendarDate as { date?: string } | null)?.date;
    for (const rows of [
      await b.dailySummaries(from, to),
      await b.sleep(from, to),
      await b.steps(from, to),
      await b.stress(from, to),
      await b.hrv(from, to),
    ]) {
      expect(rows.map((r) => calendarOf(r as { calendarDate?: unknown }))).toEqual(dates);
    }
    expect((await b.bodyBattery(from, to)).map((r) => r.date)).toEqual(dates);
    const weight = await b.weight(from, to);
    for (const row of weight) expect(row.calendarDate && row.calendarDate >= from).toBe(true);
    const vo2 = await b.vo2max(from, to);
    for (const row of vo2) expect(row.generic?.calendarDate && row.generic.calendarDate >= from).toBe(true);
    const summaries = await b.dailySummaries(s.firstDate, s.lastDate);
    expect(summaries.length).toBe(DATA_DAYS);
  });

  it("refuses invalid date ranges with the API's 400", async () => {
    const b = backend();
    const bad: [string, string][] = [
      ["2026-13-41", "2026-01-01"], // shape is wrong
      ["2026-01-02", "2026-01-01"], // from after to
      ["2026-01-01", addDays("2026-01-01", 401)], // too long
    ];
    for (const [from, to] of bad) {
      const err = await b.dailySummaries(from, to).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(DemoGarminError);
      expect((err as DemoGarminError).status).toBe(400);
    }
  });

  it("answers single-date queries with null outside the span of data", async () => {
    const b = backend();
    const s = b.store;
    const inSpan = s.lastDate;
    const hr = await b.heartRate(inSpan);
    const hrDate = typeof hr?.calendarDate === "string" ? hr.calendarDate : hr?.calendarDate?.date;
    expect(hrDate).toBe(inSpan);
    expect(await b.heartRate(addDays(s.lastDate, 10))).toBeNull();
    expect(await b.fitnessAge(inSpan)).not.toBeNull();
    expect(await b.fitnessAge(addDays(s.firstDate, -10))).toBeNull();
    const err = await b.heartRate("not-a-date").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DemoGarminError);
  });

  it("never hands out the stored objects: every answer is a clone", async () => {
    const b = backend();
    const before = structuredClone(b.store.data.days.get(b.store.lastDate)!);
    const row = await b.dailySummaries(b.store.lastDate, b.store.lastDate);
    row[0]!.movement.steps.value = 999_999;
    expect(b.store.day(b.store.lastDate)).toEqual(before);
    const beforeActivities = structuredClone(b.store.data.activities);
    const listed = await b.listActivities(ALL);
    listed[0]!.activityName = "changed";
    expect(b.store.data.activities).toEqual(beforeActivities);
  });

  it("serves the demo profile settings", async () => {
    const s = await backend().settings();
    expect(s.displayName).toBe(DEMO_SETTINGS.displayName);
    expect(s.timeZone).toBe(TZ);
    expect(s.preferredLocale).toBe("en");
    expect(s.measurementSystem).toBe("METRIC");
    expect(DEMO_USERNAME).toBe("alexdemo");
  });
});
