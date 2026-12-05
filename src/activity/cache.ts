/**
 * CachedBackend: a small in-memory response cache in front of a real Garmin backend
 * (docs/DESIGN.md section 4, "Rate limits").
 *
 * The Personal API does not publish its limits, and AI apps often ask the same thing twice in
 * one conversation. So answers are kept for a short time, per backend instance (one per user),
 * in an LRU with at most 200 entries and 20 MB. The web service also gives all its caches one
 * shared budget (CacheBudget, 128 MB by default): when the caches of all users together hold
 * more, the least recently used entries of any user go.
 *
 * - activity lists: 2 minutes (new activities appear after every sync);
 * - an activity by id and its file: 30 minutes (they rarely change); a file over the size limit
 *   is never kept, since garmin_export_workout_fit refuses it anyway;
 * - daily data (summaries, sleep, steps, stress, heart rate, body battery, HRV, weight, VO2max):
 *   30 minutes for windows that end before yesterday (UTC), 2 minutes otherwise (new data
 *   arrives after every sync);
 * - the profile settings: 30 minutes.
 *
 * Errors are not kept, except "too large": the same request would only be refused again, after
 * spending another call. The Personal API is pull-only, so there are no writes to invalidate.
 * The demo backend is never wrapped.
 *
 * An entry is dropped when it expires (a timer), so no answer stays in memory longer than its
 * time. Every answer is a copy: callers may change what they get without changing the cache.
 */

import { addDays } from "../util/dates.js";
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
} from "./types.js";

export interface CachedBackendOptions {
  /** The clock (epoch ms), for tests. */
  now?: () => number;
  /** Most entries kept (default 200). */
  maxEntries?: number;
  /** Most bytes kept, estimated (default 20 MB). */
  maxBytes?: number;
  /** A byte budget shared with other caches (the web pool passes one for all users). */
  budget?: CacheBudget;
}

export const CACHE_MAX_ENTRIES = 200;
export const CACHE_MAX_BYTES = 20 * 1024 * 1024;
/** Lists and daily windows that reach into today. */
export const SHORT_TTL_MS = 2 * 60_000;
/** An activity by id, its file, the settings, and daily windows before today. */
export const LONG_TTL_MS = 30 * 60_000;
/**
 * The default byte budget of all caches of a server together (CacheBudget).
 */
export const SERVER_CACHE_MAX_BYTES = 128 * 1024 * 1024;
/** The estimated size of a kept refusal. */
const ERROR_BYTES = 64;

const DAY_MS = 86_400_000;

/** Entries are kept under a group (the method), so clear() can drop them together. */
type Group = "activities" | "daily";

interface Entry {
  value: unknown;
  /** A kept refusal ("too large"): thrown instead of returning a value. */
  error?: unknown;
  bytes: number;
  expiresAt: number;
  group: Group;
  /** When the entry was last stored or served (for the shared budget's LRU). */
  usedAt: number;
}

/** A copy that shares nothing with the cached value (a Buffer stays a Buffer). */
function copy<T>(value: T): T {
  if (Buffer.isBuffer(value)) return Buffer.from(value) as T;
  if (typeof value !== "object" || value === null) return value;
  return structuredClone(value);
}

/** Rough memory use of a value: exact for Buffers and strings, the JSON length for the rest. */
function sizeOf(value: unknown): number {
  if (Buffer.isBuffer(value)) return value.length;
  if (typeof value === "string") return Buffer.byteLength(value);
  if (value === undefined || value === null) return 16;
  try {
    return (JSON.stringify(value)?.length ?? 16) + 16;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/** True for an answer larger than the HTTP layer reads (GarminHttpError kind "too_large"). */
function isTooLarge(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { kind?: unknown }).kind === "too_large";
}

/**
 * A byte budget shared by several caches (the web pool passes one to the caches of all users).
 * When their total is over it, expired entries go first, then the least recently used entry of
 * any cache, until the total fits. Each cache keeps its own limits too.
 */
export class CacheBudget {
  readonly maxBytes: number;
  private readonly members = new Set<CachedBackend>();
  private total = 0;

  constructor(maxBytes: number = SERVER_CACHE_MAX_BYTES) {
    this.maxBytes = Math.max(0, maxBytes);
  }

  /** Estimated bytes kept by all caches of the budget. */
  get bytes(): number {
    return this.total;
  }

  /** The caches that use the budget now. */
  get size(): number {
    return this.members.size;
  }

  /** @internal A cache starts or stops using the budget. */
  join(cache: CachedBackend): void {
    this.members.add(cache);
  }

  /** @internal */
  leave(cache: CachedBackend): void {
    this.members.delete(cache);
  }

  /** @internal A cache kept (positive) or dropped (negative) this many bytes. */
  change(bytes: number): void {
    this.total += bytes;
  }

  /** @internal Drop entries of any cache until the total fits. */
  fit(): void {
    if (this.total <= this.maxBytes) return;
    for (const cache of this.members) cache.dropExpired();
    while (this.total > this.maxBytes) {
      let oldest: CachedBackend | undefined;
      let at = Number.POSITIVE_INFINITY;
      for (const cache of this.members) {
        const used = cache.oldestUse();
        if (used !== undefined && used < at) {
          at = used;
          oldest = cache;
        }
      }
      if (!oldest) break;
      oldest.dropOldest();
    }
  }
}

export class CachedBackend implements ActivityBackend {
  readonly kind: ActivityBackend["kind"];
  readonly inner: ActivityBackend;
  private readonly now: () => number;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly budget: CacheBudget | undefined;
  /** Drops expired entries at the earliest expiry (unref'd: it never keeps the process alive). */
  private timer: NodeJS.Timeout | undefined;
  private timerAt = Number.POSITIVE_INFINITY;
  /** Map order is the LRU order: the first entry is the least recently used. */
  private readonly entries = new Map<string, Entry>();
  /** Calls in progress, shared by identical concurrent calls. */
  private readonly inflight = new Map<string, Promise<unknown>>();
  /** Grows on clear(), so an answer fetched before the clear is not stored after it. */
  private readonly generation: Record<Group, number> = { activities: 0, daily: 0 };
  private totalBytes = 0;

  constructor(inner: ActivityBackend, opts: CachedBackendOptions = {}) {
    this.inner = inner;
    this.kind = inner.kind;
    this.now = opts.now ?? Date.now;
    this.maxEntries = Math.max(0, opts.maxEntries ?? CACHE_MAX_ENTRIES);
    this.maxBytes = Math.max(0, opts.maxBytes ?? CACHE_MAX_BYTES);
    this.budget = opts.budget;
    this.budget?.join(this);
  }

  /** Number of entries kept. */
  get size(): number {
    return this.entries.size;
  }

  /** Estimated bytes kept. */
  get bytes(): number {
    return this.totalBytes;
  }

  /** Forget everything. */
  clear(): void {
    this.budget?.change(-this.totalBytes);
    this.entries.clear();
    this.inflight.clear();
    this.totalBytes = 0;
    this.stopTimer();
    for (const group of Object.keys(this.generation) as Group[]) this.generation[group]++;
  }

  /** Drop every expired entry. */
  dropExpired(): void {
    const now = this.now();
    for (const [key, entry] of this.entries) if (entry.expiresAt <= now) this.remove(key, entry);
  }

  /** @internal When the least recently used entry was last used (CacheBudget). */
  oldestUse(): number | undefined {
    const first = this.entries.values().next();
    return first.done ? undefined : first.value.usedAt;
  }

  /** @internal Drop the least recently used entry (CacheBudget). */
  dropOldest(): void {
    const first = this.entries.entries().next();
    if (!first.done) this.remove(first.value[0], first.value[1]);
  }

  // -------------------------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------------------------

  listActivities(q: ListActivitiesQuery): Promise<WireActivity[]> {
    const key = `listActivities|${q.startDate ?? ""}|${q.endDate ?? ""}|${q.activityType ?? ""}|${q.search ?? ""}|${q.start}|${q.limit}`;
    return this.cached(key, "activities", SHORT_TTL_MS, () => this.inner.listActivities(q));
  }

  getActivity(activityId: number): Promise<WireActivityDetail> {
    return this.cached(`getActivity|${activityId}`, "activities", LONG_TTL_MS, () => this.inner.getActivity(activityId));
  }

  getActivityWorkouts(activityId: number): Promise<WireWorkout[]> {
    return this.cached(`getActivityWorkouts|${activityId}`, "activities", LONG_TTL_MS, () => this.inner.getActivityWorkouts(activityId));
  }

  downloadActivity(activityId: number): Promise<Buffer> {
    return this.cached(`downloadActivity|${activityId}`, "activities", LONG_TTL_MS, () => this.inner.downloadActivity(activityId));
  }

  dailySummaries(from: string, to: string): Promise<WireDailySummary[]> {
    return this.dayWindow("dailySummaries", from, to, () => this.inner.dailySummaries(from, to));
  }

  sleep(from: string, to: string): Promise<WireSleep[]> {
    return this.dayWindow("sleep", from, to, () => this.inner.sleep(from, to));
  }

  steps(from: string, to: string): Promise<WireSteps[]> {
    return this.dayWindow("steps", from, to, () => this.inner.steps(from, to));
  }

  stress(from: string, to: string): Promise<WireStress[]> {
    return this.dayWindow("stress", from, to, () => this.inner.stress(from, to));
  }

  heartRate(date: string): Promise<WireHeartRate | null> {
    return this.dayWindow("heartRate", date, date, () => this.inner.heartRate(date));
  }

  bodyBattery(from: string, to: string): Promise<WireBodyBattery[]> {
    return this.dayWindow("bodyBattery", from, to, () => this.inner.bodyBattery(from, to));
  }

  hrv(from: string, to: string): Promise<WireHrvSummary[]> {
    return this.dayWindow("hrv", from, to, () => this.inner.hrv(from, to));
  }

  weight(from: string, to: string): Promise<WireWeight[]> {
    return this.dayWindow("weight", from, to, () => this.inner.weight(from, to));
  }

  fitnessAge(date: string): Promise<WireFitnessAge | null> {
    return this.dayWindow("fitnessAge", date, date, () => this.inner.fitnessAge(date));
  }

  vo2max(from: string, to: string): Promise<WireVo2Max[]> {
    return this.dayWindow("vo2max", from, to, () => this.inner.vo2max(from, to));
  }

  settings(): Promise<WireSettings> {
    return this.cached("settings", "activities", LONG_TTL_MS, () => this.inner.settings());
  }

  async close(): Promise<void> {
    this.clear();
    this.budget?.leave(this);
    await this.inner.close();
  }

  // -------------------------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------------------------

  /**
   * A daily window. A window that ends on the latest calendar date is kept for 2 minutes (new
   * data arrives after every sync), earlier windows for 30 minutes. The window's dates are in
   * the user's time zone, whose "today" can be a day ahead of or behind UTC, so a window that
   * ends within the last two UTC calendar days is treated as still accumulating.
   */
  private dayWindow<T>(method: string, from: string, to: string, load: () => Promise<T>): Promise<T> {
    const today = new Date(this.now()).toISOString().slice(0, 10);
    const ttl = to < addDays(today, -1) ? LONG_TTL_MS : SHORT_TTL_MS;
    return this.cached(`${method}|${from}|${to}`, "daily", ttl, load);
  }

  private async cached<T>(key: string, group: Group, ttlMs: number, load: () => Promise<T>): Promise<T> {
    const hit = this.lookup(key);
    if (hit) {
      if (hit.error !== undefined) throw hit.error;
      return copy(hit.value as T);
    }

    // Identical calls at the same time share one request.
    const running = this.inflight.get(key) as Promise<T> | undefined;
    if (running) return copy(await running);

    const generation = this.generation[group];
    const promise = load();
    this.inflight.set(key, promise);
    try {
      const value = await promise;
      // A clear() ran while the call was running: the answer may be from before it.
      const current = this.generation[group] === generation;
      const tooBig = Buffer.isBuffer(value) && value.length > CACHE_MAX_BINARY_BYTES;
      const now = this.now();
      if (current && !tooBig) this.store(key, { value, bytes: sizeOf(value), expiresAt: now + ttlMs, group, usedAt: now });
      return copy(value);
    } catch (error) {
      // A file over the size limit would only be refused again, after another call to Garmin.
      if (isTooLarge(error) && this.generation[group] === generation) {
        const now = this.now();
        this.store(key, { value: undefined, error, bytes: ERROR_BYTES, expiresAt: now + ttlMs, group, usedAt: now });
      }
      throw error;
    } finally {
      if (this.inflight.get(key) === promise) this.inflight.delete(key);
    }
  }

  private lookup(key: string): Entry | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.remove(key, entry);
      return undefined;
    }
    // Most recently used goes to the end.
    this.entries.delete(key);
    entry.usedAt = this.now();
    this.entries.set(key, entry);
    return entry;
  }

  private store(key: string, entry: Entry): void {
    // A cheap pass (at most 200 entries): nothing expired stays, even between timer runs.
    this.dropExpired();
    const old = this.entries.get(key);
    if (old) this.remove(key, old);
    if (this.maxEntries === 0 || entry.bytes > this.maxBytes) return;
    if (this.budget && entry.bytes > this.budget.maxBytes) return;
    this.entries.set(key, entry);
    this.totalBytes += entry.bytes;
    this.budget?.change(entry.bytes);
    this.evict();
    this.budget?.fit();
    if (this.entries.get(key) === entry && entry.expiresAt < this.timerAt) this.startTimer();
  }

  /** Run dropExpired() at the earliest expiry of the entries kept. */
  private startTimer(): void {
    this.stopTimer();
    let next = Number.POSITIVE_INFINITY;
    for (const entry of this.entries.values()) if (entry.expiresAt < next) next = entry.expiresAt;
    if (next === Number.POSITIVE_INFINITY) return;
    this.timerAt = next;
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        this.timerAt = Number.POSITIVE_INFINITY;
        this.dropExpired();
        this.startTimer();
      },
      Math.max(0, next - this.now()),
    );
    this.timer.unref();
  }

  private stopTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.timerAt = Number.POSITIVE_INFINITY;
  }

  /** Drop expired entries first, then the least recently used, until both limits hold. */
  private evict(): void {
    if (this.entries.size <= this.maxEntries && this.totalBytes <= this.maxBytes) return;
    this.dropExpired();
    for (const [key, entry] of this.entries) {
      if (this.entries.size <= this.maxEntries && this.totalBytes <= this.maxBytes) break;
      this.remove(key, entry);
    }
  }

  private remove(key: string, entry: Entry): void {
    if (this.entries.get(key) !== entry) return;
    this.entries.delete(key);
    this.totalBytes -= entry.bytes;
    this.budget?.change(-entry.bytes);
  }
}

/** The largest binary answer the cache keeps (larger files are never stored). */
export const CACHE_MAX_BINARY_BYTES = 20 * 1024 * 1024;
