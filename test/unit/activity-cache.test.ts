import { afterEach, describe, expect, it } from "vitest";
import { CACHE_MAX_BINARY_BYTES, LONG_TTL_MS, SHORT_TTL_MS, CacheBudget, CachedBackend } from "../../src/activity/cache.js";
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

/** The fixed clock: 2026-11-10 09:00 UTC. */
const T0 = Date.parse("2026-11-10T09:00:00Z");

// ---------------------------------------------------------------------------------------------
// A fake backend that records every call and answers from `results`, or waits until release().
// ---------------------------------------------------------------------------------------------

class Inner implements ActivityBackend {
  readonly kind = "garmin" as const;
  calls: string[] = [];
  results: Record<string, unknown> = {
    listActivities: [{ activityId: 1 }] as WireActivity[],
    getActivity: { activityId: 1 } as WireActivityDetail,
    getActivityWorkouts: [] as WireWorkout[],
    downloadActivity: Buffer.from("abc"),
    dailySummaries: [] as WireDailySummary[],
    sleep: [] as WireSleep[],
    steps: [] as WireSteps[],
    stress: [] as WireStress[],
    heartRate: null as WireHeartRate | null,
    bodyBattery: [] as WireBodyBattery[],
    hrv: [] as WireHrvSummary[],
    weight: [] as WireWeight[],
    fitnessAge: null as WireFitnessAge | null,
    vo2max: [] as WireVo2Max[],
    settings: { displayName: "Marco" } as WireSettings,
  };
  errors: Record<string, Error | undefined> = {};
  /** Methods that answer nothing until release() runs. */
  pending = new Set<string>();
  closed = false;

  private waiters: Array<() => void> = [];

  count(method: string): number {
    return this.calls.filter((c) => c === method).length;
  }

  /** Let every pending call resolve with its configured result. */
  release(): void {
    const ws = this.waiters.splice(0);
    for (const w of ws) w();
  }

  private call(method: string): Promise<unknown> {
    this.calls.push(method);
    const result = this.results[method];
    const e = this.errors[method];
    if (e) return Promise.reject(e);
    if (this.pending.has(method)) return new Promise((resolve) => this.waiters.push(() => resolve(result)));
    return Promise.resolve(result);
  }

  listActivities(q: ListActivitiesQuery): Promise<WireActivity[]> {
    return this.call("listActivities") as Promise<WireActivity[]>;
  }
  getActivity(activityId: number): Promise<WireActivityDetail> {
    return this.call("getActivity") as Promise<WireActivityDetail>;
  }
  getActivityWorkouts(activityId: number): Promise<WireWorkout[]> {
    return this.call("getActivityWorkouts") as Promise<WireWorkout[]>;
  }
  downloadActivity(activityId: number): Promise<Buffer> {
    return this.call("downloadActivity") as Promise<Buffer>;
  }
  dailySummaries(from: string, to: string): Promise<WireDailySummary[]> {
    return this.call("dailySummaries") as Promise<WireDailySummary[]>;
  }
  sleep(from: string, to: string): Promise<WireSleep[]> {
    return this.call("sleep") as Promise<WireSleep[]>;
  }
  steps(from: string, to: string): Promise<WireSteps[]> {
    return this.call("steps") as Promise<WireSteps[]>;
  }
  stress(from: string, to: string): Promise<WireStress[]> {
    return this.call("stress") as Promise<WireStress[]>;
  }
  heartRate(date: string): Promise<WireHeartRate | null> {
    return this.call("heartRate") as Promise<WireHeartRate | null>;
  }
  bodyBattery(from: string, to: string): Promise<WireBodyBattery[]> {
    return this.call("bodyBattery") as Promise<WireBodyBattery[]>;
  }
  hrv(from: string, to: string): Promise<WireHrvSummary[]> {
    return this.call("hrv") as Promise<WireHrvSummary[]>;
  }
  weight(from: string, to: string): Promise<WireWeight[]> {
    return this.call("weight") as Promise<WireWeight[]>;
  }
  fitnessAge(date: string): Promise<WireFitnessAge | null> {
    return this.call("fitnessAge") as Promise<WireFitnessAge | null>;
  }
  vo2max(from: string, to: string): Promise<WireVo2Max[]> {
    return this.call("vo2max") as Promise<WireVo2Max[]>;
  }
  settings(): Promise<WireSettings> {
    return this.call("settings") as Promise<WireSettings>;
  }
  async close(): Promise<void> {
    this.closed = true;
  }
}

// A manual clock the caches read (the real timers are unref'd and never waited on).
function clock(from = T0) {
  let t = from;
  return {
    now: () => t,
    advance: (ms: number) => (t += ms),
    get value() {
      return t;
    },
  };
}

const Q: ListActivitiesQuery = { start: 0, limit: 20, startDate: "2026-11-01", endDate: "2026-11-10", activityType: undefined, search: undefined, sortOrder: "desc" };

const made: CachedBackend[] = [];
function cached(inner: Inner, opts: ConstructorParameters<typeof CachedBackend>[1] = {}): CachedBackend {
  const cb = new CachedBackend(inner, { now: clock().now, ...opts });
  made.push(cb);
  return cb;
}

afterEach(() => {
  for (const cb of made.splice(0)) cb.clear(); // stops the expiry timers
});

// ---------------------------------------------------------------------------------------------

describe("caching of answers", () => {
  it("answers the same list request from the cache", async () => {
    const inner = new Inner();
    const cb = cached(inner);
    const a = await cb.listActivities(Q);
    const b = await cb.listActivities(Q);
    expect(inner.count("listActivities")).toBe(1);
    expect(b).toEqual(a);
  });

  it("fetches again when any part of the query changes", async () => {
    const inner = new Inner();
    const cb = cached(inner);
    await cb.listActivities(Q);
    const vary = [
      { ...Q, startDate: "2026-11-02" },
      { ...Q, endDate: "2026-11-09" },
      { ...Q, activityType: "Running" },
      { ...Q, search: "morning" },
      { ...Q, start: 20 },
      { ...Q, limit: 50 },
    ];
    for (const q of vary) await cb.listActivities(q);
    expect(inner.count("listActivities")).toBe(7); // one per distinct query
  });

  it("keeps a list for 2 minutes, then fetches again", async () => {
    const inner = new Inner();
    const t = clock();
    const cb = cached(inner, { now: t.now });
    await cb.listActivities(Q);
    t.advance(SHORT_TTL_MS - 1_000);
    await cb.listActivities(Q);
    expect(inner.count("listActivities")).toBe(1); // still fresh
    t.advance(2_000); // exactly at the expiry: expired
    await cb.listActivities(Q);
    expect(inner.count("listActivities")).toBe(2);
  });

  it("keeps an activity by id, its file and the settings for 30 minutes", async () => {
    const inner = new Inner();
    const t = clock();
    const cb = cached(inner, { now: t.now });
    await cb.getActivity(1);
    await cb.downloadActivity(1);
    await cb.settings();
    t.advance(SHORT_TTL_MS); // 2 minutes: the lists would re-fetch, these stay
    await cb.getActivity(1);
    await cb.downloadActivity(1);
    await cb.settings();
    expect(inner.count("getActivity")).toBe(1);
    expect(inner.count("downloadActivity")).toBe(1);
    expect(inner.count("settings")).toBe(1);
    t.advance(LONG_TTL_MS - SHORT_TTL_MS + 1_000); // 30 minutes in total: expired
    await cb.settings();
    expect(inner.count("settings")).toBe(2);
  });

  it("keeps a daily window that ends before yesterday for 30 minutes, and the recent days for 2 minutes", async () => {
    const inner = new Inner();
    const t = clock();
    const cb = cached(inner, { now: t.now }); // today is 2026-11-10 in UTC
    await cb.heartRate("2026-11-08");
    await cb.heartRate("2026-11-09");
    await cb.heartRate("2026-11-10");
    t.advance(SHORT_TTL_MS - 1_000);
    await cb.heartRate("2026-11-08");
    await cb.heartRate("2026-11-09");
    await cb.heartRate("2026-11-10");
    expect(inner.count("heartRate")).toBe(3); // all still fresh (the old day waits 30 minutes, the recent ones 2)
    t.advance(2_000); // past the 2-minute mark
    await cb.heartRate("2026-11-08");
    await cb.heartRate("2026-11-09");
    await cb.heartRate("2026-11-10");
    expect(inner.count("heartRate")).toBe(5); // the two recent days re-fetched; the old one is kept for 30 minutes
  });

  it("caches a null answer", async () => {
    const inner = new Inner();
    const cb = cached(inner);
    expect(await cb.heartRate("2026-11-08")).toBeNull();
    await cb.heartRate("2026-11-08");
    expect(inner.count("heartRate")).toBe(1);
    expect(cb.size).toBe(1);
  });

  it("hands out copies, so a caller cannot change what is cached", async () => {
    const inner = new Inner();
    const cb = cached(inner);
    const first = await cb.listActivities(Q);
    first[0]!.activityId = 99;
    expect((await cb.listActivities(Q))[0]!.activityId).toBe(1); // the cache is intact
    expect(cb.size).toBe(1);

    const file = await cb.downloadActivity(1);
    file.write("XXX", 0);
    expect((await cb.downloadActivity(1)).toString()).toBe("abc"); // the buffer is a copy
  });

  it("keeps a refused file (too large), but no other error", async () => {
    const inner = new Inner();
    const cb = cached(inner);
    const tooLarge = Object.assign(new Error("file is over the limit"), { kind: "too_large" });
    inner.errors.downloadActivity = tooLarge;
    await expect(cb.downloadActivity(1)).rejects.toBe(tooLarge);
    await expect(cb.downloadActivity(1)).rejects.toBe(tooLarge); // the refusal is cached: no second call
    expect(inner.count("downloadActivity")).toBe(1);
    expect(cb.size).toBe(1);

    inner.errors.downloadActivity = undefined;
    inner.errors.listActivities = new Error("connection reset"); // a plain error is not kept
    await expect(cb.listActivities(Q)).rejects.toThrow("connection reset");
    await expect(cb.listActivities(Q)).rejects.toThrow("connection reset");
    expect(inner.count("listActivities")).toBe(2);
  });

  it("shares one request between identical calls at the same time", async () => {
    const inner = new Inner();
    const cb = cached(inner);
    const [a, b] = await Promise.all([cb.listActivities(Q), cb.listActivities(Q)]);
    expect(inner.count("listActivities")).toBe(1);
    expect(a).toEqual(b);
    a[0]!.activityId = 42; // two independent copies
    expect(b[0]!.activityId).toBe(1);
  });

  it("clear() forgets everything, and an answer fetched before it is not stored after it", async () => {
    const inner = new Inner();
    const cb = cached(inner);
    inner.pending.add("listActivities");
    const p1 = cb.listActivities(Q); // the request is in flight
    cb.clear(); // the answer may be from before the clear
    inner.release();
    await p1;
    inner.pending.delete("listActivities");
    await cb.listActivities(Q); // a fresh request
    expect(inner.count("listActivities")).toBe(2);
    expect(cb.size).toBe(1);
  });

  it("keeps at most maxEntries entries, dropping the least recently used", async () => {
    const inner = new Inner();
    const cb = cached(inner, { maxEntries: 3 });
    for (const search of ["s1", "s2", "s3"]) await cb.listActivities({ ...Q, search });
    expect(cb.size).toBe(3);
    await cb.listActivities({ ...Q, search: "s4" }); // the oldest ("s1") goes
    expect(cb.size).toBe(3);
    await cb.listActivities({ ...Q, search: "s1" }); // s1 was evicted: a new call
    await cb.listActivities({ ...Q, search: "s4" }); // s4 is cached: no new call
    expect(inner.count("listActivities")).toBe(5); // 4 fetches + 1 re-fetch of s1
  });

  it("does not keep an entry over the byte limit", async () => {
    const inner = new Inner();
    inner.results.listActivities = [{ activityId: 1 }] as WireActivity[]; // 16 bytes of JSON + 16
    const cb = cached(inner, { maxBytes: 10 });
    await cb.listActivities(Q);
    await cb.listActivities(Q);
    expect(inner.count("listActivities")).toBe(2); // 32 bytes would not fit in 10
    expect(cb.size).toBe(0);
  });

  it("never keeps a file over the 20 MB limit, and keeps smaller files", async () => {
    const inner = new Inner();
    const cb = cached(inner);
    inner.results.downloadActivity = Buffer.alloc(CACHE_MAX_BINARY_BYTES + 1);
    await cb.downloadActivity(1);
    await cb.downloadActivity(1);
    expect(inner.count("downloadActivity")).toBe(2);
    expect(cb.size).toBe(0);

    inner.results.downloadActivity = Buffer.from("abc");
    await cb.downloadActivity(2);
    expect(cb.size).toBe(1);
    expect(cb.bytes).toBe(3);
  });

  it("reports what it keeps, and forgets everything on close()", async () => {
    const inner = new Inner();
    const cb = cached(inner);
    await cb.listActivities(Q); // [{"activityId":1}] → 18 + 16
    await cb.heartRate("2026-11-08"); // null → 16
    await cb.settings(); // {"displayName":"Marco"} → 23 + 16
    expect(cb.size).toBe(3);
    expect(cb.bytes).toBe(89);
    await cb.close();
    expect(cb.size).toBe(0);
    expect(inner.closed).toBe(true);
    await cb.listActivities(Q); // the backend is asked again
    expect(inner.count("listActivities")).toBe(2);
  });
});

// ---------------------------------------------------------------------------------------------

describe("the shared budget of several caches", () => {
  it("evicts the least recently used entry of any cache when the total is over the limit", async () => {
    const budget = new CacheBudget(48); // 32 + 32 does not fit
    const inner1 = new Inner();
    const inner2 = new Inner();
    const t = clock();
    const c1 = cached(inner1, { now: t.now, budget });
    const c2 = cached(inner2, { now: t.now, budget });
    expect(budget.size).toBe(2);

    await c1.listActivities(Q); // 34 bytes, used at T0
    t.advance(1_000);
    await c2.listActivities(Q); // 34 bytes, used later → the first one goes
    expect(budget.bytes).toBe(34);
    expect(c1.size).toBe(0);
    expect(c2.size).toBe(1);
  });

  it("drops expired entries first", async () => {
    const budget = new CacheBudget(48);
    const inner1 = new Inner();
    const inner2 = new Inner();
    const t = clock();
    const c1 = cached(inner1, { now: t.now, budget });
    const c2 = cached(inner2, { now: t.now, budget });
    await c1.listActivities(Q); // kept 2 minutes (the list TTL)
    t.advance(SHORT_TTL_MS + 1_000); // now expired
    await c2.listActivities(Q); // over the budget: the expired one goes, the fresh one stays
    expect(c1.size).toBe(0);
    expect(c2.size).toBe(1);
    expect(budget.bytes).toBe(34);
  });

  it("accounts for the bytes of every member, and a cache leaves on close()", async () => {
    const budget = new CacheBudget(64);
    const inner1 = new Inner();
    const inner2 = new Inner();
    const c1 = cached(inner1, { budget });
    const c2 = cached(inner2, { budget });
    await c1.listActivities(Q); // 34 bytes: fits in 64
    await c1.settings(); // 39 more: 73 does not fit, so the list (oldest) goes, only the 39-byte settings entry remains
    expect(budget.bytes).toBe(39);
    await c1.close();
    expect(budget.bytes).toBe(0);
    expect(budget.size).toBe(1);
    await c2.close();
    expect(budget.size).toBe(0);
  });
});
