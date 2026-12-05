/**
 * GarminTokenManager: the token manager of one Garmin Personal API connection.
 *
 * The credential is a personal API key (the user creates it on
 * https://connect.garmin.com/app/settings/personalApiToken). The key is exchanged for a bearer
 * token by one POST to the token service (src/garmin/token.ts: exchangeToken); the token is a
 * plain JWT, valid 24 hours, with no refresh token and no OAuth dance (docs/garmin-api.md 2).
 *
 * Rules:
 * - the manager keeps the current token in memory and asks its TokenSink to store it, so the
 *   next start of this process (or another process) does not exchange again: at most one
 *   exchange per 24 hours per user;
 * - a stored token is used only while it was issued for the current key (stored tokens carry a
 *   fingerprint of the key) and has more than one hour left (a short token may be a clock
 *   skew): otherwise the key is exchanged again;
 * - another process may have exchanged with the same key and stored a newer token: right before
 *   an exchange the manager asks the sink, and takes over a stored token that is at least as
 *   fresh as its own;
 * - when Garmin refuses the key (401 or 403 on the exchange: the key expired or was revoked),
 *   sink.invalid() is called and every call fails with "Create a new personal API key" without
 *   a request. Garmin has sent false refusals during outages, so after a cool-down (10 minutes)
 *   the next call tries the key once more;
 * - network problems and a busy token service are not final: while the old token has not
 *   expired, accessToken() keeps using it.
 */

import { createHash } from "node:crypto";
import { UserFacingError } from "../util/errors.js";
import type { GarminEndpoints } from "./endpoints.js";
import { failedBeforeSending, isTimeout, realSleep, backoff } from "./http.js";

// ---------------------------------------------------------------------------------------------
// JWT reading
// ---------------------------------------------------------------------------------------------

/**
 * The payload of a JWT (the Garmin bearer token). There is no signature check: the token comes
 * straight from Garmin's token service over HTTPS, Garmin checks it on every request, and the
 * signing key is not documented. We only read the expiry ("exp").
 */
export type JwtPayload = Record<string, unknown>;

/** The payload of a JWT, or undefined when the text is not a JWT with a JSON object payload. */
export function decodeJwt(token: string): JwtPayload | undefined {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return undefined;
  try {
    const json = Buffer.from(parts[1], "base64url").toString("utf8");
    const payload: unknown = JSON.parse(json);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
    return payload as JwtPayload;
  } catch {
    return undefined;
  }
}

function num(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** When the token expires (epoch milliseconds), from the "exp" claim (seconds since the epoch). */
export function jwtExpiresAt(payload: JwtPayload): number | undefined {
  const s = num(payload.exp);
  return s !== undefined ? s * 1000 : undefined;
}

/** The expiry of a token (epoch ms), or undefined when it is not a JWT or has no "exp". */
export function tokenExpiresAt(token: string): number | undefined {
  const payload = decodeJwt(token);
  return payload ? jwtExpiresAt(payload) : undefined;
}

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

/**
 * - invalid_key: Garmin refused the key (401/403 on the exchange): the key expired or was
 *   revoked, the user must create a new one;
 * - busy: the token service answered a rate limit or an error;
 * - network: Garmin could not be reached or could not answer now (try again later);
 * - unknown: anything else (for example an answer that is not a token at all).
 */
export type GarminAuthErrorCode = "invalid_key" | "busy" | "network" | "unknown";

/** A key exchange problem. The message is safe to show (never a key or a token). */
export class GarminAuthError extends UserFacingError {
  readonly code: GarminAuthErrorCode;
  /** HTTP status, when Garmin answered. */
  readonly status?: number;

  constructor(code: GarminAuthErrorCode, message: string, options?: { status?: number; cause?: unknown }) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "GarminAuthError";
    this.code = code;
    if (options?.status !== undefined) this.status = options.status;
  }
}

/** The key the user gave is not a personal API key at all (checked before any request). */
export class InvalidKeyError extends UserFacingError {
  constructor(message: string) {
    super(message);
    this.name = "InvalidKeyError";
  }
}

/** The key of a personal API token, in the "Authorization" header of the token request. */
export function apiKeyHeader(key: string): string {
  return `ApiKey ${key.trim()}`;
}

// ---------------------------------------------------------------------------------------------
// Token exchange
// ---------------------------------------------------------------------------------------------

/** The path of the token service below the API base. */
export const TOKEN_PATH = "/personalapitoken-service/personal-api/personal-api-key/token";

export interface TokenExchangeOptions {
  endpoints: GarminEndpoints;
  fetch?: typeof fetch;
  /** Per request, default 20 s. */
  timeoutMs?: number;
  /** First backoff step of a retry whose connection never opened (tests use 0). */
backoffMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Tries for a request that never left this machine (default 3). */
  tries?: number;
}

export interface TokenResult {
  /** The bearer token (a JWT). */
  accessToken: string;
  /** Epoch milliseconds, from the token's "exp" claim. */
  expiresAt: number | undefined;
}

/**
 * Read the token of an exchange answer. The documented form is a plain JWT; a JSON object with
 * an access_token is accepted too, in case the service grows a standard OAuth shape.
 */
export function tokenFromAnswer(text: string, contentType: string): TokenResult {
  const body = text.trim();
  if (body.startsWith("{")) {
    try {
      const json = JSON.parse(body) as Record<string, unknown>;
      const access = typeof json.access_token === "string" ? json.access_token.trim() : "";
      if (!access) throw new Error();
      const expiresIn = num(json.expires_in);
      const expiresAt = tokenExpiresAt(access) ?? (expiresIn !== undefined ? Date.now() + expiresIn * 1000 : undefined);
      return { accessToken: access, expiresAt };
    } catch {
      throw new GarminAuthError("unknown", "Garmin answered the key exchange with something that is not a token. Try again later.");
    }
  }
  const token = body;
  if (!token || token.startsWith("<")) throw new GarminAuthError("unknown", "Garmin answered the key exchange with something that is not a token. Try again later.");
  return { accessToken: token, expiresAt: tokenExpiresAt(token) };
}

/**
 * Exchange a personal API key for a bearer token (one POST, never sent twice: a refused key is
 * not retried, a refused token would only prove the key is dead again).
 */
export async function exchangeToken(key: string, opts: TokenExchangeOptions): Promise<TokenResult> {
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? realSleep;
  const base = opts.backoffMs ?? 500;
  const tries = Math.max(1, opts.tries ?? 3);
  const url = `${opts.endpoints.apiUrl}${TOKEN_PATH}`;
  const headers = new Headers();
  headers.set("Authorization", apiKeyHeader(key));
  headers.set("Accept", "application/json, text/plain, */*");
  headers.set("User-Agent", "garmin-mcp");

  let last: unknown;
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await doFetch(url, { method: "POST", headers, signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000) });
      const text = await readBody(res);
      if (res.status === 200 || res.status === 201 || res.status === 204) {
        return tokenFromAnswer(text, res.headers.get("content-type") ?? "");
      }
      if (res.status === 401 || res.status === 403) {
        throw new GarminAuthError(
          "invalid_key",
          "Garmin did not accept this personal API key. It expired or was revoked: create a new one on connect.garmin.com (settings, personal API token) and connect again.",
          { status: res.status },
        );
      }
      if (res.status === 429) {
        throw new GarminAuthError("busy", "Garmin's token service is busy right now (too many requests). Try again later.");
      }
      if (res.status === 503) {
        throw new GarminAuthError("busy", "Garmin's token service is busy right now. Try again later.");
      }
      throw new GarminAuthError("unknown", `Garmin's token service answered HTTP ${res.status}. Try again later.`, { status: res.status });
    } catch (error) {
      if (error instanceof GarminAuthError) throw error;
      last = error;
      // Only a request that never left this machine is tried again; one that timed out or got an
      // answer counted, and a second exchange of the same key could be refused as a duplicate.
      if (isTimeout(error) || !failedBeforeSending(error) || attempt >= tries) break;
      await sleep(backoff(base, attempt));
    }
  }
  if (isTimeout(last)) throw new GarminAuthError("network", "Could not reach Garmin to get a token (timeout). Try again later.", { cause: last });
  throw new GarminAuthError("network", "Could not reach Garmin to get a token. Check the network and try again later.", { cause: last });
}

/** Read a body as text, never throwing, at most 64 KB (a token answer is a few KB). */
async function readBody(res: Response): Promise<string> {
  try {
    const text = await res.text();
    return text.slice(0, 65_536);
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------------------------------------
// The token manager
// ---------------------------------------------------------------------------------------------

/** What is kept between runs (encrypted in the web service, a 0600 file or memory locally). */
export interface StoredGarminToken {
  accessToken: string;
  /** Epoch milliseconds. */
  accessTokenExpiresAt?: number;
  /** SHA-256 of the key this token was issued for, so a rotated key never reuses an old token. */
  keyFingerprint: string;
}

/** Where a manager reports token changes (the web store, a cache file, or nothing). */
export interface TokenSink {
  /** An exchange produced a new token: keep it (it replaces the stored one). */
  save(token: StoredGarminToken): void;
  /** The stored key no longer works: the user must connect again with a new key. */
  invalid(reason: string): void;
  /**
   * The token stored now (it may be newer than the manager's: another process exchanged with
   * the same key), or undefined. Called right before an exchange, so it must be cheap. A throw
   * counts as undefined.
   */
  load?(): StoredGarminToken | undefined;
}

export interface GarminTokenManagerOptions {
  /** The personal API key (the credential; never shown or logged). */
  apiKey: string;
  endpoints: GarminEndpoints;
  /** A stored token, from the last run, when it is for the same key. */
  storedToken?: StoredGarminToken;
  sink?: TokenSink;
  fetch?: typeof fetch;
  /** Per exchange request, default 20 s. */
  timeoutMs?: number;
  /** The clock (epoch ms), for tests. */
  now?: () => number;
  /**
   * The sentence that tells the user how to connect again, for example "Connect Garmin again at
   * https://garmin.mcp.example/account." Default "Connect Garmin again."
   */
  connectAgain?: string;
  /** First backoff step of an exchange whose connection never opened (tests use 0). */
  backoffMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /**
   * The sentence that tells the user how to create a new key. Default: the connect.garmin.com
   * settings page.
   */
  newKeyHint?: string;
  /** How long to wait after a refused key before it is tried again (default 10 minutes). */
  refusedKeyCooldownMs?: number;
}

/** Re-exchange the key when less than this is left of the token. */
export const EXCHANGE_MARGIN_MS = 60 * 60_000;
/** A token just received is used even when it is short-lived (clock skew), for this long. */
const JUST_EXCHANGED_MS = 60_000;
/** After a refused key, the key is tried again after this long. */
export const REFUSED_KEY_COOLDOWN_MS = 10 * 60_000;

/** The SHA-256 of a key (the fingerprint stored with a token; the key itself is never stored). */
export function keyFingerprint(key: string): string {
  return createHash("sha256").update(key.trim()).digest("hex");
}

interface CurrentToken {
  accessToken: string;
  expiresAt: number | undefined;
  /** When this manager received or stored it (0 for a stored token). */
  exchangedAt: number;
}

/** The current token of a stored token, when it has a known expiry and is for the same key. */
function storedCurrent(stored: StoredGarminToken, key: string): CurrentToken | undefined {
  if (stored.keyFingerprint !== keyFingerprint(key)) return undefined;
  const expiresAt = stored.accessTokenExpiresAt ?? tokenExpiresAt(stored.accessToken);
  if (!expiresAt) return undefined;
  return { accessToken: stored.accessToken, expiresAt, exchangedAt: 0 };
}

export class GarminTokenManager {
  private current: CurrentToken | undefined;
  private inflight: Promise<string> | undefined;
  private refused: { error: GarminAuthError; at: number } | undefined;
  /** A token Garmin already refused (HTTP 401): never adopted back from the sink. */
  private refusedToken: string | undefined;
  private readonly now: () => number;
  /** The sentence that tells the user how to connect again. */
  readonly connectAgain: string;
  /** The sentence that tells the user where a new key comes from. */
  readonly newKeyHint: string;
  /** SHA-256 of the key (for storage and for masking; the key itself is never exposed). */
  readonly fingerprint: string;

  constructor(
    private readonly opts: GarminTokenManagerOptions,
  ) {
    const key = apiKey(opts.apiKey);
    this.fingerprint = keyFingerprint(key);
    this.now = opts.now ?? Date.now;
    this.connectAgain = opts.connectAgain?.trim() || "Connect Garmin again.";
    this.newKeyHint = opts.newKeyHint?.trim() || "Create a new personal API key on connect.garmin.com (settings, personal API token).";
    if (opts.storedToken) {
      this.current = storedCurrent(opts.storedToken, key);
    }
  }

  /** A valid bearer token (exchanges the key first when needed). */
  async accessToken(): Promise<string> {
    this.throwIfRefused();
    if (this.isFresh()) return this.current!.accessToken;
    try {
      return await this.renew();
    } catch (error) {
      // The token service is down or busy, but the current token still works for a while.
      if (!this.refused && this.isUsable()) return this.current!.accessToken;
      throw error;
    }
  }

  /**
   * Exchange the key now (after an HTTP 401 on a data request) and return a new token. With
   * `staleToken`, the token that was refused: when another caller already replaced it, the
   * current token is returned without a new exchange.
   */
  async reissueNow(staleToken?: string): Promise<string> {
    this.throwIfRefused();
    if (staleToken && this.current && this.current.accessToken !== staleToken && this.isUsable()) return this.current.accessToken;
    if (this.inflight) return this.inflight;
    return this.renew(staleToken);
  }

  /** When the current token expires (epoch milliseconds), once known. */
  get tokenExpiresAt(): number | undefined {
    return this.current?.expiresAt;
  }

  /** The current token (what a sink would store). */
  get storedToken(): StoredGarminToken {
    if (!this.current) return { accessToken: "", keyFingerprint: this.fingerprint };
    return {
      accessToken: this.current.accessToken,
      ...(this.current.expiresAt !== undefined ? { accessTokenExpiresAt: this.current.expiresAt } : {}),
      keyFingerprint: this.fingerprint,
    };
  }

  /** True while Garmin's last answer to the key was a refusal (the user must create a new key). */
  get expired(): boolean {
    return this.refused !== undefined;
  }

  /** The secrets that must never appear in output (the key and the current token). */
  secrets(): string[] {
    const out = [this.opts.apiKey.trim()];
    if (this.current) out.push(this.current.accessToken);
    return out.filter((s) => s.length > 0);
  }

  /** The current token of the sink, when it is for the same key and at least as fresh. */
  private newerStored(): CurrentToken | undefined {
    let stored: StoredGarminToken | undefined;
    try {
      stored = this.opts.sink?.load?.();
    } catch {
      // A sink that cannot read must not hide the real state; the manager goes on with its own token.
      return undefined;
    }
    const theirs = stored ? storedCurrent(stored, this.opts.apiKey) : undefined;
    if (!theirs) return undefined;
    if (theirs.accessToken === this.current?.accessToken) return undefined;
    // The sink may still hold the very token Garmin refused; adopting it would only fail again.
    if (this.refusedToken && theirs.accessToken === this.refusedToken) return undefined;
    const theirExp = theirs.expiresAt;
    const ourExp = this.current?.expiresAt;
    if (theirExp !== undefined && ourExp !== undefined && theirExp < ourExp) return undefined;
    return theirs;
  }

  /** Take over a newer stored token (see newerStored). Returns true when it did. */
  private adoptStored(): boolean {
    const stored = this.newerStored();
    if (!stored) return false;
    this.current = { ...stored, exchangedAt: 0 };
    this.refused = undefined;
    return true;
  }

  /** Fresh: more than the margin left, or exchanged a moment ago and not expired yet. */
  private isFresh(): boolean {
    const c = this.current;
    if (!c) return false;
    const now = this.now();
    if (c.expiresAt === undefined) return false;
    if (now < c.expiresAt - EXCHANGE_MARGIN_MS) return true;
    return now - c.exchangedAt < JUST_EXCHANGED_MS && now < c.expiresAt;
  }

  /** Usable: not expired yet (a request may still pass). */
  private isUsable(): boolean {
    if (!this.current) return false;
    if (this.current.expiresAt === undefined) return true;
    return this.now() < this.current.expiresAt;
  }

  /**
   * During the cool-down after a refused key, fail at once without a request. A newer token in
   * the sink (the user connected again, or another process exchanged) ends the cool-down.
   */
  private throwIfRefused(): void {
    const r = this.refused;
    if (!r || this.now() - r.at >= (this.opts.refusedKeyCooldownMs ?? REFUSED_KEY_COOLDOWN_MS)) return;
    if (this.adoptStored()) return;
    throw r.error;
  }

  /** One exchange at a time; concurrent callers share it. */
  private renew(staleToken?: string): Promise<string> {
    if (this.inflight) return this.inflight;
    const run = this.doRenew(staleToken).finally(() => {
      if (this.inflight === run) this.inflight = undefined;
    });
    this.inflight = run;
    return run;
  }

  private async doRenew(staleToken?: string): Promise<string> {
    // Another process may have exchanged with the same key already: its stored token is newer.
    if (this.adoptStored() && this.isFresh()) return this.current!.accessToken;
    let result: TokenResult;
    try {
      result = await exchangeToken(this.opts.apiKey, {
        endpoints: this.opts.endpoints,
        ...(this.opts.fetch ? { fetch: this.opts.fetch } : {}),
        ...(this.opts.timeoutMs ? { timeoutMs: this.opts.timeoutMs } : {}),
        ...(this.opts.backoffMs !== undefined ? { backoffMs: this.opts.backoffMs } : {}),
        ...(this.opts.sleep ? { sleep: this.opts.sleep } : {}),
        now: this.now,
      });
    } catch (error) {
      if (error instanceof GarminAuthError && error.code === "invalid_key") throw this.refuse(error, staleToken);
      throw error;
    }
    this.refused = undefined;
    this.current = { accessToken: result.accessToken, expiresAt: result.expiresAt, exchangedAt: this.now() };
    try {
      this.opts.sink?.save({ ...this.storedToken });
    } catch {
      // A sink that cannot save must not break the request; the token still works in memory.
    }
    return result.accessToken;
  }

  /**
   * Garmin refused the key: tell the sink and start the cool-down. `staleToken` is the token
   * the data request carried when it got the 401 (the one Garmin refused); the current one is
   * the fallback when the exchange failed on its own. Both are remembered so the cool-down
   * cannot end by adopting the refused token back from the sink.
   */
  private refuse(error: GarminAuthError, staleToken?: string): GarminAuthError {
    this.refusedToken = staleToken ?? this.current?.accessToken;
    this.current = undefined;
    const invalid = new GarminAuthError("invalid_key", `Your Garmin key is no longer valid. ${this.newKeyHint} ${this.connectAgain}`, { cause: error, ...(error.status !== undefined ? { status: error.status } : {}) });
    this.refused = { error: invalid, at: this.now() };
    try {
      this.opts.sink?.invalid("Garmin refused the personal API key (expired or revoked)");
    } catch {
      // A sink that cannot record it must not hide the real error.
    }
    return invalid;
  }
}

/** A trimmed key that looks like a personal API key (or an InvalidKeyError). */
export function apiKey(key: string): string {
  const k = key.trim();
  // The key is shown once when created and is a long random string; anything short is a paste
  // of something else (a token, an email, a word).
  if (k.length < 8 || k.length > 500 || /[\s]/.test(k)) {
    throw new InvalidKeyError(
      "This does not look like a Garmin personal API key. Open connect.garmin.com, go to settings, personal API token, and copy the key (it is a long string, shown once).",
    );
  }
  return k;
}
