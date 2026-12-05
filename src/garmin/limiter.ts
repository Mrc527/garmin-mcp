/**
 * CallLimiter: keeps the data requests of this process under the limits of a personal API key.
 *
 * - perMinute: at most this many requests in any 60 s (a sliding window), for the whole process.
 *   A request that has no free slot waits for one, up to maxWaitMs (default 45 s). When the wait
 *   would be longer, acquire() fails at once with a rate limit error. 0 means no limit. Inside
 *   withWaitBudget() (every tool call), all requests of the call wait at most that long in all.
 * - perKeyPerDay: at most this many requests per key (a user id) per UTC day. When they are used
 *   up, acquire() fails until the next UTC day. 0 or undefined means no limit.
 * - perKeyPerWeek: at most this many requests per key in any 7 days (a sliding window), so one
 *   user cannot burn through a key's usage. 0 or undefined means no limit.
 * - block(key, ms): Garmin answered a request of that key with a rate limit. The limits count
 *   the key, so every request of that key fails at once, without being sent, until the wait is
 *   over. Other keys go on: a key is spent only for its user.
 *
 * The counts per key and the end of a block are kept in a CallUsageStore: in memory by default;
 * the web service keeps them in its database, so a restart does not reset them.
 *
 * GarminHttp calls acquire() before every data request it sends, retries included. Token
 * exchanges (key to token, once per 24 hours) are not counted.
 *
 * The Personal API does not publish its limits (docs/garmin-api.md 1.3). The defaults are
 * 10 per minute for the whole process and no cap per key: the per-key caps can be set by the
 * operator (GARMIN_CALLS_PER_USER_PER_DAY, GARMIN_CALLS_PER_USER_PER_WEEK) once Garmin's
 * behaviour on a key is known.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { formatWait, realSleep, GarminHttpError } from "./http.js";

export interface CallLimits {
  /** Data requests per minute for the whole process. 0 = no limit. */
  perMinute: number;
  /** Data requests per user per UTC day. 0 = no limit. */
  perUserPerDay: number;
  /** Data requests per user in any 7 days. 0 or undefined = no limit. */
  perUserPerWeek?: number;
}

export const DEFAULT_LIMITS: CallLimits = { perMinute: 10, perUserPerDay: 0, perUserPerWeek: 0 };

/** The sliding window of the per-minute limit. */
const WINDOW_MS = 60_000;
const DAY_MS = 86_400_000;
/** The sliding window of the weekly limit. */
export const WEEK_MS = 7 * DAY_MS;
/** The longest wait for a free slot before acquire() fails. */
export const DEFAULT_MAX_WAIT_MS = 45_000;
/** The longest time all requests of one tool call wait for free slots together. */
export const TOOL_CALL_MAX_WAIT_MS = 45_000;

/**
 * Where a limiter keeps the requests of each key and the end of a block of each key. Times are
 * epoch ms.
 */
export interface CallUsageStore {
  /** The times of the key's requests at or after `sinceMs`, oldest first. */
  callTimes(key: string, sinceMs: number): number[];
  /** Count one request of `key`, sent at `at`. */
  recordCall(key: string, at: number): void;
  /** The end of every block that was saved: [key, until] pairs. */
  loadBlocks(): Array<[string, number]>;
  saveBlock(key: string, until: number): void;
}

/** A CallUsageStore in memory (lost on restart). Requests older than 8 days are forgotten. */
export class MemoryCallUsage implements CallUsageStore {
  private readonly times = new Map<string, number[]>();
  private readonly blockedUntil = new Map<string, number>();

  callTimes(key: string, sinceMs: number): number[] {
    return (this.times.get(key) ?? []).filter((t) => t >= sinceMs);
  }

  recordCall(key: string, at: number): void {
    const list = this.times.get(key) ?? [];
    list.push(at);
    if (list.length > 1 && list[list.length - 2]! > at) list.sort((a, b) => a - b);
    while (list.length > 0 && list[0]! < at - WEEK_MS - DAY_MS) list.shift();
    this.times.set(key, list);
  }

  loadBlocks(): Array<[string, number]> {
    return [...this.blockedUntil.entries()];
  }

  saveBlock(key: string, until: number): void {
    this.blockedUntil.set(key, until);
  }
}

export interface CallLimiterOptions {
  perMinute: number;
  perKeyPerDay?: number;
  perKeyPerWeek?: number;
  /** Where the counts per key and a block are kept (default: in memory). */
  usage?: CallUsageStore;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  maxWaitMs?: number;
}

function count(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

/** The start of the UTC day of a time. */
function utcDayStart(ms: number): number {
  return Math.floor(ms / DAY_MS) * DAY_MS;
}

/** The wait left to the tool call that runs now (withWaitBudget). */
const budgets = new AsyncLocalStorage<{ leftMs: number }>();

/**
 * Run `fn` (one tool call, or the test request of "Connect Garmin") so that all its requests
 * together wait for free slots at most `ms`. A request whose wait would be longer fails at once,
 * with nothing booked or counted.
 */
export function withWaitBudget<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  return budgets.run({ leftMs: Math.max(0, ms) }, fn);
}

/** A refusal of the limiter: nothing was sent. */
function refusal(message: string, waitMs: number): GarminHttpError {
  return new GarminHttpError("rate_limit", message, { sent: false, waitMs: Math.max(0, waitMs) });
}

export class CallLimiter {
  private readonly perMinute: number;
  private readonly perKeyPerDay: number;
  private readonly perKeyPerWeek: number;
  private readonly usage: CallUsageStore;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxWaitMs: number;
  /** The times of the granted requests (sorted; a time can be in the future while a caller waits for it). */
  private granted: number[] = [];
  /** No request of a key is granted before its time (Garmin refused one of the key for its call limit). */
  private readonly blockedUntil = new Map<string, number>();

  constructor(opts: CallLimiterOptions) {
    this.perMinute = count(opts.perMinute);
    this.perKeyPerDay = count(opts.perKeyPerDay);
    this.perKeyPerWeek = count(opts.perKeyPerWeek);
    this.usage = opts.usage ?? new MemoryCallUsage();
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? realSleep;
    this.maxWaitMs = Math.max(0, opts.maxWaitMs ?? DEFAULT_MAX_WAIT_MS);
    for (const [key, until] of this.usage.loadBlocks()) this.blockedUntil.set(key, until);
  }

  /** The per-minute limit (0 = none). */
  get requestsPerMinute(): number {
    return this.perMinute;
  }

  /**
   * Wait for a free slot for one request of `key` (a user id), and count it. Throws a rate limit
   * error (a GarminHttpError of kind "rate_limit", with `waitMs`) when a block is in force, the
   * daily or weekly limit of the key is used up, or the wait would be longer than maxWaitMs or
   * the tool call's wait budget. Nothing is counted then.
   */
  async acquire(key: string): Promise<void> {
    const now = this.now();
    const budget = budgets.getStore();
    // The slot is reserved at once (synchronously), so callers that wait at the same time never
    // get the same slot.
    const at = this.reserve(key, now, Math.min(this.maxWaitMs, budget?.leftMs ?? Number.POSITIVE_INFINITY));
    if (at > now) {
      if (budget) budget.leftMs -= at - now;
      await this.sleep(at - now);
      // Another call of the key may have met a rate limit while we waited: a free slot is no
      // help then, so the block is checked again before the request is sent.
      const blocked = this.blockedUntil.get(key) ?? 0;
      const woke = this.now();
      if (blocked > woke) {
        const wait = blocked - woke;
        throw refusal(`Garmin's call limit for this service is reached. Try again in ${formatWait(wait)}.`, wait);
      }
    }
  }

  /**
   * Garmin refused a request of `key` for its call limit: refuse every request of that key for
   * the next `ms` (measured on the limiter's clock). A block never gets shorter. Other keys go
   * on: the limits count the key, so a key is spent only for its user.
   */
  block(key: string, ms: number): void {
    if (!Number.isFinite(ms) || ms <= 0) return;
    const until = this.now() + ms;
    if (until <= (this.blockedUntil.get(key) ?? 0)) return;
    this.blockedUntil.set(key, until);
    this.usage.saveBlock(key, until);
  }

  /** Reserve a slot and return its time, or throw when there is none. */
  private reserve(key: string, now: number, maxWaitMs: number): number {
    const blocked = this.blockedUntil.get(key) ?? 0;
    if (blocked > now) {
      const wait = blocked - now;
      throw refusal(`Garmin's call limit for this service is reached. Try again in ${formatWait(wait)}.`, wait);
    }

    const counted = this.perKeyPerDay > 0 || this.perKeyPerWeek > 0;
    if (counted) {
      const today = utcDayStart(now);
      const times = this.usage.callTimes(key, this.perKeyPerWeek > 0 ? Math.min(today, now - WEEK_MS + 1) : today);
      if (this.perKeyPerDay > 0 && times.filter((t) => t >= today).length >= this.perKeyPerDay) {
        throw refusal(`You reached this service's daily limit of ${this.perKeyPerDay} Garmin requests for your account. Try again tomorrow.`, today + DAY_MS - now);
      }
      if (this.perKeyPerWeek > 0) {
        const week = times.filter((t) => t > now - WEEK_MS);
        if (week.length >= this.perKeyPerWeek) {
          // One more fits once the request perKeyPerWeek places back leaves the 7 days.
          const wait = week[week.length - this.perKeyPerWeek]! + WEEK_MS - now;
          throw refusal(
            `You reached this service's limit of ${this.perKeyPerWeek} Garmin requests per week for your account. Try again in ${formatWait(wait)}.`,
            wait,
          );
        }
      }
    }

    let at = now;
    if (this.perMinute > 0) {
      // Requests older than the window no longer count.
      while (this.granted.length > 0 && this.granted[0]! <= now - WINDOW_MS) this.granted.shift();
      if (this.granted.length >= this.perMinute) {
        // The slot frees up one window after the request that is perMinute places back.
        at = Math.max(now, this.granted[this.granted.length - this.perMinute]! + WINDOW_MS);
      }
      if (at - now > maxWaitMs) {
        throw refusal(`Garmin's call limit for this service is reached. Try again in ${formatWait(at - now)}.`, at - now);
      }
      this.granted.push(at);
    }
    if (counted) this.usage.recordCall(key, at);
    return at;
  }
}
