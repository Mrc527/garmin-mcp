/**
 * Configuration loaded from environment variables (and a few CLI flags), for the single-user
 * modes (stdio, --http, --check, --login). The web service builds the same AppConfig per user.
 *
 * The credential is a personal API key (created on connect.garmin.com, settings, personal API
 * token; shown once, with a 30/90/180/365-day lifetime): GARMIN_PERSONAL_API_KEY, or a file with
 * it (GARMIN_PERSONAL_API_KEY_FILE). The bearer token is exchanged from the key by the server;
 * GARMIN_TOKEN_CACHE names the file (mode 0600) where the last token is kept, so a new start of
 * the process does not exchange again. The Garmin host can be changed by the operator only
 * (see src/garmin/endpoints.ts).
 *
 * Docker Compose passes unset variables as empty strings, so an empty or whitespace-only value
 * means "not set" everywhere in this file.
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { UnitChoice } from "./activity/types.js";
import { customEndpoints, endpointsFromEnv, type GarminEndpoints } from "./garmin/endpoints.js";
import { DEFAULT_LIMITS, type CallLimits } from "./garmin/limiter.js";
import type { StoredGarminToken } from "./garmin/token.js";
import { ConfigError } from "./util/errors.js";
import { isValidTimeZone, systemTimeZone } from "./util/dates.js";
import { parseBool, parseList } from "./util/text.js";

export interface GarminSettings {
  /** GARMIN_PERSONAL_API_KEY (or the file): the credential. Always set by loadConfig (single-user needs it). */
  personalKey?: string;
  /**
   * File with the last bearer token (mode 0600), written after every exchange. Unset: memory
   * only. An absolute path: a leading "~/" is the home folder.
   */
  tokenCache?: string;
  endpoints: GarminEndpoints;
}

export interface HttpSettings {
  host: string;
  port: number;
  /** Bearer token required on every HTTP request. */
  token?: string;
  /** Extra Host header values accepted (DNS rebinding protection). */
  allowedHosts: string[];
  /** Allowed browser origins (CORS). Empty = no cross-origin browser access. */
  allowedOrigins: string[];
}

export interface AppConfig {
  garmin: GarminSettings;
  /**
   * Units of answers when a call names none and the account has no measurement system setting
   * (the account's own setting wins).
   */
  units: UnitChoice;
  readOnly: boolean;
  /** IANA time zone of the user, when the account has no time zone setting. */
  timeZone: string;
  /** The user's own units choice (GARMIN_UNITS, when set): wins over the account's measurement system. */
  garminUnits?: UnitChoice;
  /** The user's own time zone (GARMIN_TIMEZONE, when set): wins over the account's time zone setting. */
  garminTimeZone?: string;
  transport: "stdio" | "http";
  http: HttpSettings;
  /** Secrets that must never appear in output (personal key, HTTP token). */
  secrets: string[];
  /**
   * The Garmin call limits of this process (GARMIN_CALLS_PER_MINUTE, GARMIN_CALLS_PER_USER_PER_DAY,
   * GARMIN_CALLS_PER_USER_PER_WEEK).
   * Set by loadConfig; single-user mode builds its limiter from them (default DEFAULT_LIMITS).
   */
  callLimits?: CallLimits;
  /**
   * The clock for calendar dates ("today", day windows): Date.now, or the fixed instant of
   * GARMIN_TEST_NOW (tests, so a suite that runs across midnight still sees one day).
   */
  now: () => number;
}

type Env = Record<string, string | undefined>;

/** Where people find their personal API key (for error messages). */
const KEY_HELP =
  "Create a personal API key on connect.garmin.com (settings, personal API token). It is shown once when created and expires after 30, 90, 180 or 365 days.";

/** A trimmed value, or undefined when the variable is unset, empty or only whitespace. */
export function envValue(env: Env, name: string): string | undefined {
  const value = env[name];
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/** The fixed test clock (epoch ms or ISO 8601) of GARMIN_TEST_NOW, or Date.now when unset. */
export const TEST_NOW_ENV = "GARMIN_TEST_NOW";

export function testNowFrom(env: Env, warn: (message: string) => void): () => number {
  const raw = envValue(env, TEST_NOW_ENV);
  if (!raw) return Date.now;
  const ms = /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw);
  if (!Number.isFinite(ms)) throw new ConfigError(`GARMIN_TEST_NOW "${raw}" is not a time (epoch milliseconds or ISO 8601).`);
  warn("Using a fixed clock for calendar dates (GARMIN_TEST_NOW); tests only.");
  return () => ms;
}

/** A secret from NAME, or from the file named by NAME_FILE. */
export function readSecret(env: Env, name: string): string | undefined {
  const direct = envValue(env, name);
  if (direct) return direct;
  const file = envValue(env, `${name}_FILE`);
  if (file) {
    try {
      return readFileSync(file, "utf8").trim() || undefined;
    } catch (error) {
      throw new ConfigError(`Could not read ${name}_FILE (${file}): ${(error as NodeJS.ErrnoException).code ?? (error as Error).message}`);
    }
  }
  return undefined;
}

/** The personal API key from GARMIN_PERSONAL_API_KEY (or _FILE), when set. */
export function personalKeyFromEnv(env: Env): string | undefined {
  return readSecret(env, "GARMIN_PERSONAL_API_KEY");
}

function parsePort(value: string | undefined, fallback: number, name: string): number {
  if (!value) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0 || n > 65535) throw new ConfigError(`${name} must be a valid port, got "${value}"`);
  return n;
}

/** A whole number of 0 or more from NAME, or the fallback when it is unset. */
function limitValue(env: Env, name: string, fallback: number): number {
  const raw = envValue(env, name);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n)) {
    throw new ConfigError(`${name} must be a whole number of 0 or more (0 means no limit), got "${raw}"`);
  }
  return n;
}

/**
 * The Garmin call limits (DESIGN.md section 4, call limiter): GARMIN_CALLS_PER_MINUTE (default
 * 10 for the whole process), GARMIN_CALLS_PER_USER_PER_DAY (default 0) and
 * GARMIN_CALLS_PER_USER_PER_WEEK (default 0; any 7 days). 0 means no limit, an empty value
 * means unset. The Personal API does not publish its limits; the per-user caps can be set once
 * the behaviour on a key is known.
 */
export function callLimitsFromEnv(env: Env, defaults: Partial<CallLimits> = {}): CallLimits {
  return {
    perMinute: limitValue(env, "GARMIN_CALLS_PER_MINUTE", defaults.perMinute ?? DEFAULT_LIMITS.perMinute),
    perUserPerDay: limitValue(env, "GARMIN_CALLS_PER_USER_PER_DAY", defaults.perUserPerDay ?? DEFAULT_LIMITS.perUserPerDay),
    perUserPerWeek: limitValue(env, "GARMIN_CALLS_PER_USER_PER_WEEK", defaults.perUserPerWeek ?? DEFAULT_LIMITS.perUserPerWeek ?? 0),
  };
}

/** A path with a leading "~" or "~/" in the home folder, made absolute (MCP apps do not expand "~"). */
export function expandPath(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/") || path.startsWith("~\\")) return join(homedir(), path.slice(2));
  return resolve(path);
}

/** The JSON of a token cache file (src/server.ts writes it). */
interface TokenCacheFile {
  accessToken: string;
  /** Epoch milliseconds. */
  accessTokenExpiresAt?: number;
  /** SHA-256 of the key the token was issued for. */
  keyFingerprint: string;
}

/**
 * What a token cache file holds: the token, or why it cannot be used ("missing" when there is no
 * file). The reason fits after "The token cache <file> ..." and never holds a token or a key.
 * Never throws.
 */
export function inspectTokenCache(file: string): { token: StoredGarminToken } | { problem: string; missing: boolean } {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return { problem: "does not exist", missing: true };
    return { problem: `cannot be read (${code ?? "error"})`, missing: false };
  }
  let data: Partial<TokenCacheFile>;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    data = parsed as Partial<TokenCacheFile>;
  } catch {
    return { problem: "is not a valid token cache (not JSON; it may be damaged)", missing: false };
  }
  if (typeof data.accessToken !== "string" || !data.accessToken.trim() || typeof data.keyFingerprint !== "string" || !data.keyFingerprint.trim()) {
    return { problem: "holds no Garmin token", missing: false };
  }
  const expires = typeof data.accessTokenExpiresAt === "number" && Number.isFinite(data.accessTokenExpiresAt) ? data.accessTokenExpiresAt : undefined;
  return {
    token: {
      accessToken: data.accessToken.trim(),
      ...(expires !== undefined ? { accessTokenExpiresAt: expires } : {}),
      keyFingerprint: data.keyFingerprint.trim(),
    },
  };
}

function bool(env: Env, name: string, fallback: boolean): boolean {
  try {
    return parseBool(env[name], fallback);
  } catch (error) {
    throw new ConfigError(`${name}: ${(error as Error).message}`);
  }
}

function choice<T extends string>(env: Env, name: string, allowed: readonly T[], fallback: T): T {
  const raw = (envValue(env, name) ?? "").toLowerCase();
  if (!raw) return fallback;
  const found = allowed.find((a) => a === raw);
  if (!found) throw new ConfigError(`${name} must be one of ${allowed.join(", ")} (got "${raw}")`);
  return found;
}

/**
 * The user's time zone: GARMIN_TIMEZONE, else TZ, else the system's. An invalid GARMIN_TIMEZONE
 * is an error; TZ is only used when it is an IANA name (it can also be a POSIX rule or a path).
 */
function timeZoneFrom(env: Env, warn: (message: string) => void): string {
  const explicit = envValue(env, "GARMIN_TIMEZONE");
  if (explicit) {
    if (!isValidTimeZone(explicit)) throw new ConfigError(`GARMIN_TIMEZONE "${explicit}" is not a valid IANA time zone (for example Europe/Zurich)`);
    return explicit;
  }
  const tz = envValue(env, "TZ");
  if (tz && !tz.startsWith(":") && isValidTimeZone(tz)) return tz;
  if (tz) warn(`TZ "${tz}" is not an IANA time zone; using the system time zone. Set GARMIN_TIMEZONE (for example Europe/Zurich).`);
  return systemTimeZone();
}

export interface CliOverrides {
  transport?: "stdio" | "http";
  port?: number;
  host?: string;
}

/** What a mode needs: the serving modes need the personal key; --login stores one. */
type Mode = "serve" | "login";

function buildConfig(env: Env, cli: CliOverrides, warn: (message: string) => void, mode: Mode): AppConfig {
  const personalKey = personalKeyFromEnv(env);
  if (!personalKey) {
    throw new ConfigError(`GARMIN_PERSONAL_API_KEY is not set. ${KEY_HELP}`);
  }
  const tokenCacheRaw = envValue(env, "GARMIN_TOKEN_CACHE");
  const tokenCache = tokenCacheRaw ? expandPath(tokenCacheRaw) : undefined;

  if (mode === "serve" && tokenCache && existsSync(tokenCache)) {
    // A cache that is there but cannot be used is never skipped in silence.
    const cache = inspectTokenCache(tokenCache);
    if ("problem" in cache && !cache.missing) {
      warn(`The token cache ${tokenCache} (GARMIN_TOKEN_CACHE) ${cache.problem}. The key will be exchanged again.`);
    }
  }

  // The account's own settings win over a default, never over an explicit choice.
  const units = choice(env, "GARMIN_UNITS", ["metric", "imperial"] as const, "metric");
  const garminUnits = envValue(env, "GARMIN_UNITS") ? (units as UnitChoice) : undefined;
  const endpoints = endpointsFromEnv(env);
  const custom = customEndpoints(endpoints);
  if (custom.length) warn(`Using a custom Garmin host (${custom.join(", ")}). Only do this for tests.`);
  const timeZone = timeZoneFrom(env, warn);
  const garminTimeZone = envValue(env, "GARMIN_TIMEZONE");

  const transportRaw = (cli.transport ?? envValue(env, "MCP_TRANSPORT") ?? "stdio").toLowerCase();
  if (transportRaw !== "stdio" && transportRaw !== "http") {
    throw new ConfigError(`MCP_TRANSPORT must be "stdio" or "http" (got "${transportRaw}")`);
  }

  const httpToken = readSecret(env, "MCP_HTTP_TOKEN");

  const config: AppConfig = {
    garmin: {
      personalKey,
      ...(tokenCache ? { tokenCache } : {}),
      endpoints,
    },
    units,
    ...(garminUnits ? { garminUnits } : {}),
    readOnly: bool(env, "GARMIN_READ_ONLY", false),
    timeZone,
    ...(garminTimeZone ? { garminTimeZone } : {}),
    transport: transportRaw,
    http: {
      host: cli.host ?? envValue(env, "MCP_HTTP_HOST") ?? "127.0.0.1",
      port: cli.port ?? parsePort(envValue(env, "MCP_HTTP_PORT") ?? envValue(env, "PORT"), 3000, "MCP_HTTP_PORT"),
      ...(httpToken ? { token: httpToken } : {}),
      allowedHosts: parseList(env.MCP_HTTP_ALLOWED_HOSTS),
      allowedOrigins: parseList(env.MCP_HTTP_ALLOWED_ORIGINS),
    },
    secrets: [personalKey, httpToken].filter((s): s is string => !!s),
    callLimits: callLimitsFromEnv(env),
    now: testNowFrom(env, warn),
  };

  if (config.transport === "http" && !isLoopback(config.http.host) && !config.http.token) {
    throw new ConfigError(
      `Refusing to listen on ${config.http.host} without authentication. Set MCP_HTTP_TOKEN to a long random string, or bind to 127.0.0.1.`,
    );
  }

  return config;
}

/**
 * The configuration of the serving modes (stdio, --http, --check). Needs GARMIN_PERSONAL_API_KEY
 * (or _FILE); GARMIN_TOKEN_CACHE keeps the last token between runs.
 */
export function loadConfig(env: Env = process.env, cli: CliOverrides = {}, warn: (message: string) => void = () => {}): AppConfig {
  return buildConfig(env, cli, warn, "serve");
}

/**
 * The configuration of `garmin-mcp --login`: the personal key, stored to GARMIN_TOKEN_CACHE after
 * a successful exchange and check.
 */
export function loadLoginConfig(env: Env = process.env, warn: (message: string) => void = () => {}): AppConfig {
  const config = buildConfig(env, { transport: "stdio" }, warn, "login");
  if (!config.garmin.tokenCache) {
    throw new ConfigError(
      "GARMIN_TOKEN_CACHE is not set. --login saves the token to that file: set it to a file path, for example ~/.config/garmin-mcp/token.json, and use the same value when you run the server.",
    );
  }
  return config;
}

export function isLoopback(host: string): boolean {
  const h = host.trim().toLowerCase();
  return h === "localhost" || h === "::1" || h === "[::1]" || /^127(\.\d{1,3}){3}$/.test(h);
}

/** Configuration summary that is safe to show (no secrets, no keys). */
export function describeConfig(config: AppConfig): Record<string, unknown> {
  const s = config.garmin;
  const custom = customEndpoints(s.endpoints);
  return {
    // Not named "personal_key": redact masks every JSON field that can hold the key, and this
    // summary field ("set") must survive it in the --check output.
    garmin_key: s.personalKey ? "set" : "not set",
    ...(s.tokenCache ? { token_cache: s.tokenCache } : {}),
    units: config.units,
    read_only: config.readOnly,
    time_zone: config.timeZone,
    ...(custom.length ? { custom_endpoints: custom } : {}),
  };
}
