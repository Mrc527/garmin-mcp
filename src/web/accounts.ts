/**
 * Per-user configuration and service lifecycle for the multi-user web mode.
 *
 * A user's stored connection is their own Garmin personal API key (pasted from connect.garmin.com)
 * plus the last bearer token it exchanged. The operator's environment provides only the host
 * override (GARMIN_API_URL, tests only), never any key: nobody can make the server talk to
 * another machine, and there is no shared credential.
 */

import { randomBytes } from "node:crypto";
import { CacheBudget, LONG_TTL_MS, SERVER_CACHE_MAX_BYTES } from "../activity/cache.js";
import type { ActivityBackend, UnitChoice } from "../activity/types.js";
import { loadConfig, type AppConfig } from "../config.js";
import { DEMO_TIME_ZONE, demoRegistry, type DemoRegistry } from "../demo/index.js";
import { closeServices, createServices, type Services } from "../server.js";
import { endpointEnv, endpointsFromEnv, type GarminEndpoints } from "../garmin/endpoints.js";
import { CallLimiter, type CallLimits } from "../garmin/limiter.js";
import { GarminTokenManager, type StoredGarminToken, type TokenSink } from "../garmin/token.js";
import { isValidTimeZone } from "../util/dates.js";
import { ConfigError } from "../util/errors.js";
import type { GarminAccountSettings, ServerSettings, Store, User } from "./store.js";

/**
 * Operator-level settings that apply to every user: the Garmin host (overridden only for tests
 * against a local mock). Checked here, at startup: a typo would otherwise only show up later,
 * as an error in every user's tool calls. Holds no secrets (there are no shared keys).
 */
export function operatorOverrides(env: Record<string, string | undefined>): Record<string, string> {
  // Throws ConfigError for a value that is not an https URL (or http on a loopback host).
  endpointsFromEnv(env);
  const out: Record<string, string> = {};
  // Docker Compose passes unset variables as empty strings: those mean "not set".
  for (const [name, value] of Object.entries(endpointEnv(env))) if (value.trim()) out[name] = value.trim();
  return out;
}

/** The units a stored connection uses ("metric" for anything unexpected). */
function unitsOf(value: unknown): UnitChoice {
  return value === "imperial" ? "imperial" : "metric";
}

/**
 * Build the AppConfig for one user from their stored personal key. Throws ConfigError for invalid
 * settings. The user's own time zone is an explicit choice (it wins over the account's own
 * setting and decides what "today" is); the server's default is only the fallback.
 */
export function buildUserConfig(s: GarminAccountSettings, server: ServerSettings, operator: Record<string, string>): AppConfig {
  const env: Record<string, string | undefined> = {
    ...operator,
    GARMIN_PERSONAL_API_KEY: s.personalKey,
    // The connect form always sends the units: an explicit choice, so it wins over the profile.
    GARMIN_UNITS: unitsOf(s.units),
    GARMIN_READ_ONLY: String(s.readOnly || server.forceReadOnly),
    // The user's own choice wins over the account's own time zone; the server's default is the
    // fallback only (TZ), so the account's zone can win when the user never chose one.
    ...(s.timeZone ? { GARMIN_TIMEZONE: s.timeZone } : { TZ: server.defaultTimeZone }),
  };
  return loadConfig(env);
}

/**
 * A demo account has no personal key; the configuration wants one. It is random, so it can
 * never be mistaken for (or redact) any other text, and the demo services never send it anywhere.
 */
const DEMO_KEY = randomBytes(32).toString("base64url");

/**
 * The fixed configuration of every demo account: "Alex Demo" in Europe/Zurich, metric. Neither
 * the user's stored settings nor the operator's Garmin settings apply: the services use the
 * in-memory demo store only and never talk to Garmin. The administrator's read-only switch still
 * applies.
 */
export function buildDemoConfig(server: ServerSettings, readOnly: boolean): AppConfig {
  return loadConfig({
    GARMIN_PERSONAL_API_KEY: DEMO_KEY,
    GARMIN_TIMEZONE: DEMO_TIME_ZONE,
    GARMIN_UNITS: "metric",
    GARMIN_READ_ONLY: String(readOnly || server.forceReadOnly),
  });
}

/**
 * The configuration of the setup server: a real user whose tool calls cannot reach Garmin yet.
 * Like a demo account it never talks to Garmin. Its time zone and units are the user's saved
 * ones when a readable connection is stored, else the server's default time zone and metric
 * units (what a new connection starts with; the AI app is told they are not known yet).
 */
export function buildSetupConfig(server: ServerSettings, stored?: Pick<GarminAccountSettings, "units" | "readOnly" | "timeZone">): AppConfig {
  const own = stored?.timeZone && isValidTimeZone(stored.timeZone) ? stored.timeZone : undefined;
  return loadConfig({
    GARMIN_PERSONAL_API_KEY: DEMO_KEY,
    // The account's own time zone sits between the user's choice and the server's default.
    ...(own ? { GARMIN_TIMEZONE: own } : { TZ: server.defaultTimeZone }),
    GARMIN_UNITS: unitsOf(stored?.units),
    GARMIN_READ_ONLY: String(stored?.readOnly === true || server.forceReadOnly),
  });
}

/** The stored bearer token of a connection, when there is one and it is for this connection's key. */
export function storedToken(s: GarminAccountSettings): StoredGarminToken | undefined {
  if (!s.accessToken) return undefined;
  return {
    accessToken: s.accessToken,
    ...(s.accessTokenExpiresAt !== undefined ? { accessTokenExpiresAt: s.accessTokenExpiresAt } : {}),
    keyFingerprint: s.keyFingerprint,
  };
}

/** A real user's Garmin connection: one token manager and one cached backend, kept across rebuilds. */
interface Connection {
  /** The stored connection they belong to (a new key pasted later starts a new one). */
  connectedAt: number;
  tokenManager: GarminTokenManager;
  backend: ActivityBackend;
}

interface PoolEntry {
  config: AppConfig;
  services: Services;
  version: string;
  lastUsed: number;
  /** A real user's connection (none for a demo account). */
  connection?: Connection;
}

export interface UserContext {
  config: AppConfig;
  services: Services;
}

/**
 * Services unused for this long are closed (the default). It is longer than the 30 minutes the
 * response cache keeps an answer (src/activity/cache.ts), so those entries can
 * live their full time.
 */
export const POOL_IDLE_MS = LONG_TTL_MS + 5 * 60_000;
/** How long closeAll() waits for running tool calls, so a token exchange they started can be saved. */
export const SHUTDOWN_WAIT_MS = 5_000;

export interface ServicePoolOptions {
  /** The operator's Garmin host overrides (GARMIN_API_URL, tests only). */
  operator: Record<string, string>;
  /** Services unused for this long are closed (default POOL_IDLE_MS, 35 minutes). */
  idleMs?: number;
  /** The demo accounts' in-memory stores (default: the process-wide registry). */
  demo?: DemoRegistry;
  log?: (m: string) => void;
  /** fetch for every request to Garmin (tests pass a mock). */
  fetch?: typeof fetch;
  /** The sentence that tells a user how to connect again, e.g. "Connect Garmin again at <url>/account." */
  connectAgain?: string;
  /**
   * The one limiter of this process for Garmin data requests (the user id is its key). Demo
   * accounts never use it.
   */
  limiter?: CallLimiter;
  /** The limits `limiter` was built with (the admin page shows them). */
  limits?: CallLimits;
  /** The memory all users' response caches may use together (default SERVER_CACHE_MAX_BYTES, 128 MB). */
  cacheBytes?: number;
  /** The clock (epoch ms), for tests. */
  now?: () => number;
}

/** The part of the server settings that changes a user's services. */
function serverVersion(server: ServerSettings): string {
  return `${server.forceReadOnly}:${server.defaultTimeZone}`;
}

/**
 * Keeps services per user, rebuilt when the user's or the server's settings change and closed
 * after a period without use. A rebuild for the same Garmin connection keeps its token manager
 * (so there is only one key exchange at a time) and its response cache. Demo accounts get
 * services on the in-memory demo stores of `demo`, which outlive the services (they are rebuilt
 * after every reset).
 */
export class ServicePool {
  private readonly entries = new Map<string, PoolEntry>();
  private readonly timer: NodeJS.Timeout;
  private readonly operator: Record<string, string>;
  /** The Garmin hosts the operators' overrides applied (production unless GARMIN_API_URL says otherwise). */
  readonly endpoints: GarminEndpoints;
  private readonly idleMs: number;
  private readonly demo: DemoRegistry;
  private readonly log: (m: string) => void;
  private readonly now: () => number;
  /** One memory budget for the response caches of all users. */
  readonly cacheBudget: CacheBudget;
  /** Tool calls running now, and who waits until there are none. */
  private running = 0;
  private idleWaiters: (() => void)[] = [];

  constructor(
    private readonly store: Store,
    private readonly opts: ServicePoolOptions,
  ) {
    this.operator = opts.operator;
    this.endpoints = endpointsFromEnv(opts.operator);
    this.idleMs = opts.idleMs ?? POOL_IDLE_MS;
    this.demo = opts.demo ?? demoRegistry;
    this.log = opts.log ?? (() => {});
    this.now = opts.now ?? Date.now;
    this.cacheBudget = new CacheBudget(opts.cacheBytes ?? SERVER_CACHE_MAX_BYTES);
    this.timer = setInterval(() => void this.sweep(), 60_000);
    this.timer.unref();
  }

  /** The limiter of Garmin data requests (also used by the test request of "Connect Garmin"). */
  get limiter(): CallLimiter | undefined {
    return this.opts.limiter;
  }

  /** The limits of `limiter`, when it has any. */
  get limits(): CallLimits | undefined {
    return this.opts.limits;
  }

  /**
   * Returns undefined when the user has not connected Garmin yet. Throws ConfigError when the
   * stored connection cannot be decrypted.
   */
  get(user: User): UserContext | undefined {
    if (user.demo) return this.getDemo(user);
    if (!user.hasGarmin) return undefined;
    const server = this.store.getSettings();
    const version = `${user.serviceUpdatedAt ?? 0}:${serverVersion(server)}`;
    const existing = this.touch(user.id, version);
    if (existing) return existing;
    const { settings, unreadable } = this.store.readGarminSettings(user.id);
    if (unreadable) {
      void this.drop(user.id);
      throw new ConfigError("it cannot be decrypted (the server's encryption key changed).");
    }
    if (!settings) {
      void this.drop(user.id);
      return undefined;
    }
    const config = buildUserConfig(settings, server, this.operator);
    // The same connection with other settings: keep its token manager and its cache.
    const old = this.entries.get(user.id);
    const kept = old?.connection?.connectedAt === settings.connectedAt ? old.connection : undefined;
    if (kept) this.entries.delete(user.id);
    else void this.drop(user.id);
    const services = kept
      ? createServices(config, { reuse: { tokenManager: kept.tokenManager, backend: kept.backend }, log: this.log, ...(this.opts.limiter ? { limiter: this.opts.limiter } : {}) })
      : createServices(config, {
          // The stored token wins over the cache: it is the newest exchange with this key.
          ...(storedToken(settings) ? { token: storedToken(settings) } : {}),
          tokenSink: this.tokenSink(user.id, settings.connectedAt),
          log: this.log,
          ...(this.opts.fetch ? { fetch: this.opts.fetch } : {}),
          ...(this.opts.connectAgain ? { connectAgain: this.opts.connectAgain } : {}),
          ...(this.opts.limiter ? { limiter: this.opts.limiter, limiterKey: user.id } : {}),
          cacheBudget: this.cacheBudget,
        });
    const connection =
      kept ?? (services.tokenManager && services.backend ? { connectedAt: settings.connectedAt, tokenManager: services.tokenManager, backend: services.backend } : undefined);
    const entry: PoolEntry = { config, services, version, lastUsed: this.now(), ...(connection ? { connection } : {}) };
    this.entries.set(user.id, entry);
    return entry;
  }

  /**
   * Where a user's token manager saves a new exchange: into the store, without rebuilding the
   * services (a saved exchange also clears "needs reconnect"). An exchange Garmin refuses marks
   * the connection "needs reconnect". Both only for the connection the manager belongs to, never
   * for one saved meanwhile (the user pasted a new key while a call was running). load() gives
   * the manager the stored token of its connection: it can be newer than its own (an older
   * manager of the same connection exchanged meanwhile).
   */
  private tokenSink(userId: string, connectedAt: number): TokenSink {
    return {
      save: (token) => {
        try {
          this.store.saveGarminToken(userId, token, connectedAt);
        } catch (error) {
          this.log(`Could not save the new Garmin token: ${(error as Error).message}`);
        }
      },
      invalid: (reason) => {
        try {
          const current = this.store.getGarminSettings(userId);
          if (current && current.connectedAt === connectedAt) this.store.setGarminNeedsReconnect(userId, true);
          this.log(`The Garmin key of a user no longer works (${reason}).`);
        } catch (error) {
          this.log(`Could not mark a Garmin connection for reconnect: ${(error as Error).message}`);
        }
      },
      load: () => {
        try {
          const current = this.store.getGarminSettings(userId);
          return current && current.connectedAt === connectedAt ? storedToken(current) : undefined;
        } catch {
          return undefined;
        }
      },
    };
  }

  /** A demo account: the fixed demo configuration on the user's in-memory store. */
  private getDemo(user: User): UserContext {
    const account = this.demo.account(user.id);
    const server = this.store.getSettings();
    const readOnly = user.demoReadOnly === true;
    const version = `demo:${account.generation}:${readOnly}:${server.forceReadOnly}`;
    const existing = this.touch(user.id, version);
    if (existing) return existing;
    void this.drop(user.id);
    const config = buildDemoConfig(server, readOnly);
    const services = createServices(config, { demo: account.activity, log: this.log });
    const entry: PoolEntry = { config, services, version, lastUsed: this.now() };
    this.entries.set(user.id, entry);
    return entry;
  }

  /** The entry when it is still current (it counts as used now). */
  private touch(userId: string, version: string): PoolEntry | undefined {
    const existing = this.entries.get(userId);
    if (!existing || existing.version !== version) return undefined;
    existing.lastUsed = this.now();
    return existing;
  }

  /** Remove a user's entry and close it, with its connection. */
  private drop(userId: string): Promise<void> {
    const entry = this.entries.get(userId);
    if (!entry) return Promise.resolve();
    this.entries.delete(userId);
    return closeEntry(entry);
  }

  /**
   * The user's settings changed (units, read-only, time zone, or a new key was pasted): the next
   * get() builds new services.
   */
  rebuild(userId: string): void {
    const entry = this.entries.get(userId);
    if (entry) entry.version = "";
  }

  /** Close the user's services and connection (the connection was removed or replaced, or the user is gone). */
  async invalidate(userId: string): Promise<void> {
    await this.drop(userId);
  }

  async sweep(): Promise<void> {
    const cutoff = this.now() - this.idleMs;
    for (const [userId, entry] of this.entries) {
      if (entry.lastUsed < cutoff) await this.drop(userId);
    }
  }

  get size(): number {
    return this.entries.size;
  }

  /**
   * A tool call starts. Returns the function that ends it (calling it again does nothing).
   * closeAll() waits a moment for running calls.
   */
  begin(): () => void {
    this.running++;
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      this.running--;
      if (this.running === 0) for (const resolve of this.idleWaiters.splice(0)) resolve();
    };
  }

  /** Close everything. Running tool calls get up to `waitMs` to end first (a token exchange saves its token). */
  async closeAll(waitMs = SHUTDOWN_WAIT_MS): Promise<void> {
    clearInterval(this.timer);
    if (this.running > 0 && waitMs > 0) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([new Promise<void>((resolve) => this.idleWaiters.push(resolve)), new Promise<void>((resolve) => (timer = setTimeout(resolve, waitMs)))]);
      clearTimeout(timer);
    }
    const all = [...this.entries.values()];
    this.entries.clear();
    await Promise.allSettled(all.map(closeEntry));
  }
}

/** Close an entry's services, and the backend of its connection (rebuilt services leave it open). */
async function closeEntry(entry: PoolEntry): Promise<void> {
  await closeServices(entry.services).catch(() => undefined);
  if (entry.services.reused) await entry.connection?.backend.close().catch(() => undefined);
}
