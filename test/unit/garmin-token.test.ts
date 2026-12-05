import { describe, expect, it } from "vitest";
import type { GarminEndpoints } from "../../src/garmin/endpoints.js";
import {
  apiKey,
  apiKeyHeader,
  decodeJwt,
  EXCHANGE_MARGIN_MS,
  exchangeToken,
  type TokenExchangeOptions,
  GarminAuthError,
  GarminTokenManager,
  type GarminTokenManagerOptions,
  InvalidKeyError,
  keyFingerprint,
  jwtExpiresAt,
  REFUSED_KEY_COOLDOWN_MS,
  TOKEN_PATH,
  tokenExpiresAt,
  tokenFromAnswer,
  type StoredGarminToken,
  type TokenSink,
} from "../../src/garmin/token.js";
import { UserFacingError } from "../../src/util/errors.js";
import { fakeJwt, jsonResponse, refusedError, scriptedFetch, timeoutError, tokenResponse, type FetchResponder } from "../helpers/mock-garmin.js";

const T0 = 1_800_000_000_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const ENDPOINTS: GarminEndpoints = { apiUrl: "https://api.test" };
/** A key shaped like a personal API key. */
const KEY = "0f1e2d3c4b5a69788796a5b4c3d2e1f09c8b7a654321fedcba9876543210123456";
const OTHER_KEY = "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c";

function recordingSink(): TokenSink & { saved: StoredGarminToken[]; invalidated: string[] } {
  const saved: StoredGarminToken[] = [];
  const invalidated: string[] = [];
  return { saved, invalidated, save: (t) => void saved.push(t), invalid: (r) => void invalidated.push(r) };
}

/** A manager on a scripted fetch and a movable fake clock (tests never pass `now` in opts). */
function manager(responder: FetchResponder, opts: Partial<GarminTokenManagerOptions> = {}) {
  const m = scriptedFetch(responder);
  const clock = { now: T0 };
  const sink = recordingSink();
  const g = new GarminTokenManager({
    apiKey: KEY,
    endpoints: ENDPOINTS,
    fetch: m.fetch,
    sink,
    backoffMs: 0,
    now: () => clock.now,
    ...opts,
  });
  return { g, sink, requests: m.requests, clock };
}

/** A sink over one shared store (like a token cache several processes use). */
function storeSink(store: { tokens: StoredGarminToken | undefined }): TokenSink & { saved: StoredGarminToken[]; invalidated: string[]; loads: number } {
  const sink = {
    saved: [] as StoredGarminToken[],
    invalidated: [] as string[],
    loads: 0,
    save(t: StoredGarminToken) {
      sink.saved.push(t);
      store.tokens = { ...t };
    },
    invalid(r: string) {
      sink.invalidated.push(r);
    },
    load() {
      sink.loads++;
      return store.tokens ? { ...store.tokens } : undefined;
    },
  };
  return sink;
}

async function authError(p: Promise<unknown>): Promise<GarminAuthError> {
  const e = await p.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(e).toBeInstanceOf(GarminAuthError);
  expect(e).toBeInstanceOf(UserFacingError);
  return e as GarminAuthError;
}

async function failure(p: Promise<unknown>): Promise<Error> {
  const e = await p.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(e).toBeInstanceOf(UserFacingError);
  return e as Error;
}

describe("tokenFromAnswer", () => {
  it("reads a plain JWT (the documented form of a personal API token)", () => {
    const token = fakeJwt({ nowMs: T0 });
    expect(tokenFromAnswer(token, "text/plain; charset=utf-8")).toEqual({ accessToken: token, expiresAt: T0 + DAY });
    expect(tokenFromAnswer(`  ${token}  `, "")).toEqual({ accessToken: token, expiresAt: T0 + DAY });
  });

  it("accepts a JSON object with an access_token, with the expiry from exp", () => {
    const token = fakeJwt({ nowMs: T0 });
    const r = tokenFromAnswer(JSON.stringify({ access_token: token }), "application/json");
    expect(r).toEqual({ accessToken: token, expiresAt: T0 + DAY });
  });

  it("takes a non-JWT access_token from expires_in", () => {
    const before = Date.now();
    const r = tokenFromAnswer(JSON.stringify({ access_token: "opaque-token", expires_in: 7200 }), "application/json");
    const after = Date.now();
    expect(r.accessToken).toBe("opaque-token");
    expect(r.expiresAt).toBeGreaterThanOrEqual(before + 7_200_000);
    expect(r.expiresAt).toBeLessThanOrEqual(after + 7_200_000);
  });

  it("treats an opaque non-JSON text as a token without a known expiry", () => {
    expect(tokenFromAnswer("opaque-token", "")).toEqual({ accessToken: "opaque-token", expiresAt: undefined });
  });

  it("fails clearly on an answer that is not a token", () => {
    const bad: Array<[string, string]> = [
      ["<html><body>sign in</body></html>", "text/html"],
      ["", "text/plain"],
      [JSON.stringify({ error: "weird" }), "application/json"],
      [JSON.stringify({ access_token: 5 }), "application/json"],
    ];
    for (const [body, type] of bad) {
      let caught: unknown;
      try {
        tokenFromAnswer(body, type);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(GarminAuthError);
      expect(caught).toBeInstanceOf(UserFacingError);
      expect((caught as GarminAuthError).code).toBe("unknown");
      expect((caught as Error).message).toBe("Garmin answered the key exchange with something that is not a token. Try again later.");
    }
  });
});

describe("exchangeToken", () => {
  const TOKEN_URL = `${ENDPOINTS.apiUrl}${TOKEN_PATH}`;

  function exchange(key: string, responder: FetchResponder, extra: Partial<TokenExchangeOptions> = {}) {
    const m = scriptedFetch(responder);
    const waits: number[] = [];
    const p = exchangeToken(key, {
      endpoints: ENDPOINTS,
      fetch: m.fetch,
      backoffMs: 0,
      sleep: async (ms) => void waits.push(ms),
      ...extra,
    });
    return { p, requests: m.requests, waits };
  }

  it("posts the key once and returns the token with its expiry", async () => {
    const token = fakeJwt({ nowMs: T0 });
    const { p, requests } = exchange(KEY, () => tokenResponse(token));
    expect(await p).toEqual({ accessToken: token, expiresAt: T0 + DAY });
    expect(requests).toHaveLength(1);
    const req = requests[0]!;
    expect(req.method).toBe("POST");
    expect(req.url).toBe(TOKEN_URL);
    expect(req.headers.authorization).toBe(`ApiKey ${KEY}`);
    expect(req.headers.accept).toBe("application/json, text/plain, */*");
    expect(req.headers["user-agent"]).toBe("garmin-mcp");
  });

  it("trims the key in the Authorization header", async () => {
    const { p, requests } = exchange(`  ${KEY}  `, () => tokenResponse(fakeJwt({ nowMs: T0 })));
    await p;
    expect(requests[0]!.headers.authorization).toBe(`ApiKey ${KEY}`);
  });

  it("maps a refused key (401 or 403) to invalid_key, without retrying", async () => {
    for (const status of [401, 403]) {
      const { p, requests } = exchange(KEY, () => jsonResponse("refused", status));
      const e = await authError(p);
      expect(e.code).toBe("invalid_key");
      expect(e.status).toBe(status);
      expect(e.message).toMatch(/create a new one/);
      expect(requests).toHaveLength(1);
    }
  });

  it("maps 429 and 503 to busy, without retrying", async () => {
    for (const status of [429, 503]) {
      const { p, requests } = exchange(KEY, () => new Response("busy", { status }));
      const e = await authError(p);
      expect(e.code).toBe("busy");
      expect(e.message).toMatch(/token service is busy/);
      expect(requests).toHaveLength(1);
    }
  });

  it("maps any other answer to unknown, without retrying (an answer counted)", async () => {
    for (const status of [500, 501]) {
      const { p, requests } = exchange(KEY, () => new Response("boom", { status }));
      const e = await authError(p);
      expect(e.code).toBe("unknown");
      expect(e.status).toBe(status);
      expect(requests).toHaveLength(1);
    }
  });

  it("tries again only when the connection never opened, and fails with network", async () => {
    const all = exchange(KEY, () => {
      throw refusedError();
    });
    const e = await authError(all.p);
    expect(e.code).toBe("network");
    expect(e.message).toBe("Could not reach Garmin to get a token. Check the network and try again later.");
    expect(all.requests).toHaveLength(3);
    expect(all.waits).toEqual([0, 0]);
    let n = 0;
    const ok = exchange(KEY, () => {
      if (++n < 2) throw refusedError();
      return tokenResponse(fakeJwt({ nowMs: T0 }));
    });
    expect((await ok.p).accessToken).toMatch(/^eyJ/);
    expect(ok.requests).toHaveLength(2);
  });

  it("does not retry after a timeout", async () => {
    const { p, requests, waits } = exchange(KEY, () => Promise.reject(timeoutError()));
    const e = await authError(p);
    expect(e.code).toBe("network");
    expect(e.message).toBe("Could not reach Garmin to get a token (timeout). Try again later.");
    expect(requests).toHaveLength(1);
    expect(waits).toEqual([]);
  });

  it("accepts a 201 answer too", async () => {
    const token = fakeJwt({ nowMs: T0 });
    const { p } = exchange(KEY, () => tokenResponse(token, 201));
    expect((await p).accessToken).toBe(token);
  });
});

describe("JWT reading", () => {
  it("decodes a JWT payload, or undefined for anything else", () => {
    const token = fakeJwt({ nowMs: T0, claims: { n: 7 } });
    expect(decodeJwt(token)).toMatchObject({ n: 7, exp: T0 / 1000 + 86_400 });
    expect(decodeJwt("not-a-jwt")).toBeUndefined();
    expect(decodeJwt("a.b")).toBeUndefined();
    expect(decodeJwt("a.!!!.c")).toBeUndefined();
    expect(decodeJwt(`x.${Buffer.from("[1,2]").toString("base64url")}.y`)).toBeUndefined();
  });

  it("reads the exp claim (seconds), or undefined when absent or not positive", () => {
    expect(jwtExpiresAt({ exp: 123 })).toBe(123_000);
    expect(jwtExpiresAt({ exp: "123" })).toBe(123_000);
    expect(jwtExpiresAt({ exp: 0 })).toBeUndefined();
    expect(jwtExpiresAt({ exp: -5 })).toBeUndefined();
    expect(jwtExpiresAt({ exp: "abc" })).toBeUndefined();
    expect(jwtExpiresAt({})).toBeUndefined();
  });

  it("tokenExpiresAt is the exp in ms, or undefined for a non-JWT", () => {
    const token = fakeJwt({ nowMs: T0, ttlS: 3600 });
    expect(tokenExpiresAt(token)).toBe(T0 + 3_600_000);
    expect(tokenExpiresAt("opaque-token")).toBeUndefined();
    expect(tokenExpiresAt("a.b.c")).toBeUndefined();
  });
});

describe("key shape", () => {
  it("accepts a long key and trims it", () => {
    expect(apiKey(`  ${KEY}  `)).toBe(KEY);
    expect(apiKey("abcdefgh")).toBe("abcdefgh");
    expect(apiKey("a".repeat(500))).toBe("a".repeat(500));
  });

  it("rejects anything that is not a personal API key", () => {
    for (const bad of ["", "abcdefg", "a".repeat(501), "abc defg", "line\nbreak", "a@b.c"]) {
      expect(() => apiKey(bad)).toThrow(InvalidKeyError);
      expect(() => apiKey(bad)).toThrow(/does not look like a Garmin personal API key/);
    }
  });

  it("builds the Authorization header and a stable fingerprint", () => {
    expect(apiKeyHeader("  key123  ")).toBe("ApiKey key123");
    expect(keyFingerprint("  key  ")).toBe(keyFingerprint("key"));
    expect(keyFingerprint(KEY)).toMatch(/^[0-9a-f]{64}$/);
    expect(keyFingerprint(KEY)).not.toBe(keyFingerprint(OTHER_KEY));
  });

  it("exports the margin, the cool-down and the token path", () => {
    expect(EXCHANGE_MARGIN_MS).toBe(3_600_000);
    expect(REFUSED_KEY_COOLDOWN_MS).toBe(600_000);
    expect(TOKEN_PATH).toBe("/personalapitoken-service/personal-api/personal-api-key/token");
  });
});

describe("GarminTokenManager", () => {
  it("exchanges the key when nothing is stored, and saves the token", async () => {
    const token = fakeJwt({ nowMs: T0 });
    const { g, sink, requests } = manager(() => tokenResponse(token));
    expect(g.tokenExpiresAt).toBeUndefined();
    expect(g.storedToken).toEqual({ accessToken: "", keyFingerprint: keyFingerprint(KEY) });
    expect(await g.accessToken()).toBe(token);
    expect(requests[0]!.headers.authorization).toBe(`ApiKey ${KEY}`);
    expect(requests).toHaveLength(1);
    expect(sink.saved).toEqual([{ accessToken: token, accessTokenExpiresAt: T0 + DAY, keyFingerprint: keyFingerprint(KEY) }]);
    expect(g.storedToken).toEqual(sink.saved[0]);
    expect(g.tokenExpiresAt).toBe(T0 + DAY);
    expect(g.expired).toBe(false);
    // The second call reuses it, no request.
    expect(await g.accessToken()).toBe(token);
    expect(requests).toHaveLength(1);
  });

  it("uses a stored token of the same key while more than an hour is left", async () => {
    const token = fakeJwt({ nowMs: T0 });
    const { g, requests } = manager(
      () => {
        throw new Error("no request expected");
      },
      {
        storedToken: { accessToken: token, keyFingerprint: keyFingerprint(KEY) },
        now: () => T0 + 5_000,
      },
    );
    expect(await g.accessToken()).toBe(token);
    expect(g.tokenExpiresAt).toBe(T0 + DAY);
    expect(requests).toHaveLength(0);
  });

  it("re-exchanges a stored token with less than an hour left or an expired one", async () => {
    const short = fakeJwt({ nowMs: T0, ttlS: 3600 });
    const a = manager(() => tokenResponse(fakeJwt({ nowMs: T0 })), {
      storedToken: { accessToken: short, keyFingerprint: keyFingerprint(KEY) },
      now: () => T0 + 1_000,
    });
    expect(await a.g.accessToken()).not.toBe(short);
    expect(a.requests).toHaveLength(1);
    const dead = fakeJwt({ nowMs: T0 - DAY, ttlS: 3600 });
    const b = manager(() => tokenResponse(fakeJwt({ nowMs: T0 })), {
      storedToken: { accessToken: dead, keyFingerprint: keyFingerprint(KEY) },
      now: () => T0,
    });
    expect(await b.g.accessToken()).not.toBe(dead);
    expect(b.requests).toHaveLength(1);
  });

  it("never reuses a stored token of another key (rotation)", async () => {
    const old = fakeJwt({ nowMs: T0 });
    const { g, sink, requests } = manager(() => tokenResponse(fakeJwt({ nowMs: T0, claims: { n: 1 } })), {
      apiKey: OTHER_KEY,
      storedToken: { accessToken: old, keyFingerprint: keyFingerprint(KEY) },
    });
    expect(await g.accessToken()).not.toBe(old);
    expect(requests).toHaveLength(1);
    expect(sink.saved[0]!.keyFingerprint).toBe(keyFingerprint(OTHER_KEY));
    expect(g.fingerprint).toBe(keyFingerprint(OTHER_KEY));
  });

  it("uses a stored token without a known expiry while its stated expiry holds", async () => {
    const { g, requests } = manager(
      () => {
        throw new Error("no request expected");
      },
      {
        storedToken: { accessToken: "opaque-token", accessTokenExpiresAt: T0 + DAY, keyFingerprint: keyFingerprint(KEY) },
        now: () => T0 + 5_000,
      },
    );
    expect(await g.accessToken()).toBe("opaque-token");
    expect(requests).toHaveLength(0);
  });

  it("shares one exchange between concurrent callers", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const token = fakeJwt({ nowMs: T0 });
    const { g, requests, sink } = manager(async () => {
      await gate;
      return tokenResponse(token);
    });
    const all = Promise.all([g.accessToken(), g.accessToken(), g.reissueNow()]);
    release();
    expect(await all).toEqual([token, token, token]);
    expect(requests).toHaveLength(1);
    expect(sink.saved).toHaveLength(1);
  });

  it("keeps the usable old token while the token service is down or busy", async () => {
    const old = fakeJwt({ nowMs: T0, ttlS: 3600 });
    const a = manager(
      () => {
        throw refusedError();
      },
      {
        storedToken: { accessToken: old, keyFingerprint: keyFingerprint(KEY) },
        now: () => T0 + 1_000,
      },
    );
    expect(await a.g.accessToken()).toBe(old);
    expect(a.requests).toHaveLength(3);
    expect(a.sink.invalidated).toEqual([]);
    expect(a.g.expired).toBe(false);
    const b = manager(() => new Response("busy", { status: 503 }), {
      storedToken: { accessToken: old, keyFingerprint: keyFingerprint(KEY) },
      now: () => T0 + 1_000,
    });
    expect(await b.g.accessToken()).toBe(old);
    expect(b.requests).toHaveLength(1);
  });

  it("propagates busy and network when there is no token to fall back on", async () => {
    const a = manager(() => new Response("busy", { status: 429 }));
    const e = await authError(a.g.accessToken());
    expect(e.code).toBe("busy");
    expect(a.requests).toHaveLength(1);
    expect(a.g.expired).toBe(false);
    let n = 0;
    const b = manager(() => {
      if (++n <= 3) throw refusedError();
      return tokenResponse(fakeJwt({ nowMs: T0 }));
    });
    await authError(b.g.accessToken());
    expect(n).toBe(3);
    expect(b.g.expired).toBe(false);
    expect(await b.g.accessToken()).toMatch(/^eyJ/);
  });

  it("marks the key invalid when Garmin refuses it, and retries once after the cool-down", async () => {
    let deny = true;
    const { g, sink, requests, clock } = manager(
      () => (deny ? jsonResponse("no such key", 401) : tokenResponse(fakeJwt({ nowMs: clock.now }))),
      { connectAgain: "Connect Garmin again at https://example.test/account." },
    );
    const e = await failure(g.accessToken());
    expect(e).toBeInstanceOf(GarminAuthError);
    expect((e as GarminAuthError).code).toBe("invalid_key");
    expect(e.message).toBe(
      "Your Garmin key is no longer valid. Create a new personal API key on connect.garmin.com (settings, personal API token). Connect Garmin again at https://example.test/account.",
    );
    expect(sink.invalidated).toEqual(["Garmin refused the personal API key (expired or revoked)"]);
    expect(g.expired).toBe(true);
    // During the cool-down every call fails at once, without a request.
    await expect(g.accessToken()).rejects.toThrow(/key is no longer valid/);
    await expect(g.reissueNow()).rejects.toThrow(/key is no longer valid/);
    expect(requests).toHaveLength(1);
    // After the cool-down the key is tried once more.
    clock.now += REFUSED_KEY_COOLDOWN_MS;
    await expect(g.accessToken()).rejects.toThrow(/key is no longer valid/);
    expect(requests).toHaveLength(2);
    expect(sink.invalidated).toHaveLength(2);
    clock.now += REFUSED_KEY_COOLDOWN_MS;
    deny = false;
    expect(await g.accessToken()).toMatch(/^eyJ/);
    expect(g.expired).toBe(false);
  });

  it("honors a shorter cool-down option", async () => {
    let deny = true;
    const { g, requests, clock } = manager(
      () => (deny ? new Response("no", { status: 403 }) : tokenResponse(fakeJwt({ nowMs: T0 }))),
      { refusedKeyCooldownMs: 5_000 },
    );
    await expect(g.accessToken()).rejects.toThrow(/key is no longer valid/);
    clock.now += 4_000;
    await expect(g.accessToken()).rejects.toThrow(/key is no longer valid/);
    expect(requests).toHaveLength(1);
    clock.now += 1_000;
    deny = false;
    expect(await g.accessToken()).toMatch(/^eyJ/);
    expect(requests).toHaveLength(2);
  });

  it("reissues: a stale token that another caller already replaced is not exchanged again", async () => {
    let n = 0;
    const { g, requests } = manager(() => tokenResponse(fakeJwt({ nowMs: T0, claims: { n: ++n } })));
    const first = await g.accessToken();
    expect(await g.reissueNow(first)).not.toBe(first);
    expect(await g.reissueNow(first)).toBe(g.storedToken.accessToken);
    expect(requests).toHaveLength(2);
  });

  it("masks the key and the current token in secrets()", async () => {
    const token = fakeJwt({ nowMs: T0 });
    const { g } = manager(() => tokenResponse(token));
    expect(g.secrets()).toEqual([KEY]);
    await g.accessToken();
    expect(g.secrets()).toEqual([KEY, token]);
  });

  describe("stored tokens of another process (TokenSink.load)", () => {
    it("takes over a newer stored token before it exchanges", async () => {
      const ours = fakeJwt({ nowMs: T0 - 23 * HOUR, claims: { n: 0 } }); // 1 h left: an exchange is due
      const theirs = fakeJwt({ nowMs: T0, claims: { n: 1 } }); // a full day left
      const store = { tokens: { accessToken: theirs, keyFingerprint: keyFingerprint(KEY) } as StoredGarminToken | undefined };
      const sink = storeSink(store);
      const { g, requests } = manager(() => tokenResponse(fakeJwt({ nowMs: T0, claims: { n: 2 } })), {
        storedToken: { accessToken: ours, keyFingerprint: keyFingerprint(KEY) },
        sink,
      });
      expect(await g.accessToken()).toBe(theirs);
      expect(requests).toHaveLength(0);
      expect(sink.saved).toHaveLength(0);
      // The adopted token counts as current: a re-issue of it does a real exchange.
      expect(await g.reissueNow(theirs)).not.toBe(theirs);
      expect(requests).toHaveLength(1);
      expect(store.tokens?.accessToken).not.toBe(theirs);
    });

    it("ignores an older stored token and a token of another key", async () => {
      const fresh = fakeJwt({ nowMs: T0, claims: { n: 0 } });
      const stored = [
        { accessToken: fakeJwt({ nowMs: T0 - DAY, claims: { n: 1 } }), keyFingerprint: keyFingerprint(KEY) }, // older
        { accessToken: fakeJwt({ nowMs: T0, claims: { n: 1 } }), keyFingerprint: keyFingerprint(OTHER_KEY) }, // another key
      ];
      for (const t of stored) {
        const store = { tokens: t as StoredGarminToken | undefined };
        const sink = storeSink(store);
        const a = manager(() => tokenResponse(fakeJwt({ nowMs: T0, claims: { n: 2 } })), {
          storedToken: { accessToken: fresh, keyFingerprint: keyFingerprint(KEY) },
          sink,
          now: () => T0 + 2 * DAY, // the stored token is spent: an exchange is due
        });
        await a.g.accessToken();
        expect(a.requests).toHaveLength(1);
        expect(sink.saved[0]!.accessToken).not.toBe(t.accessToken);
        expect(store.tokens?.accessToken).not.toBe(t.accessToken);
      }
    });

    it("ignores a sink whose load throws", async () => {
      const { g, requests } = manager(() => tokenResponse(fakeJwt({ nowMs: T0, claims: { n: 2 } })), {
        storedToken: { accessToken: fakeJwt({ nowMs: T0 - 23 * HOUR, claims: { n: 0 } }), keyFingerprint: keyFingerprint(KEY) },
        sink: {
          save: () => {},
          invalid: () => {},
          load: () => {
            throw new Error("disk error");
          },
        },
        now: () => T0,
      });
      expect(await g.accessToken()).toMatch(/^eyJ/);
      expect(requests).toHaveLength(1);
    });

    it("loads right before each exchange, not on every call", async () => {
      const store = { tokens: undefined as StoredGarminToken | undefined };
      const sink = storeSink(store);
      let n = 0;
      const { g, clock } = manager(() => tokenResponse(fakeJwt({ nowMs: clock.now, claims: { n: ++n } })), { sink });
      await g.accessToken();
      await g.accessToken();
      await g.accessToken();
      expect(sink.loads).toBe(1);
      clock.now += DAY; // the token is spent: the next call loads again
      await g.accessToken();
      expect(sink.loads).toBe(2);
    });

    it("a newer stored token ends the cool-down after a refused key", async () => {
      const store = { tokens: undefined as StoredGarminToken | undefined };
      const sink = storeSink(store);
      const { g, requests } = manager(() => new Response("no", { status: 401 }), { sink });
      await expect(g.accessToken()).rejects.toThrow(/key is no longer valid/);
      await expect(g.accessToken()).rejects.toThrow(/key is no longer valid/);
      expect(requests).toHaveLength(1);
      // Another process exchanged with the same key meanwhile: the next call works, in the cool-down.
      const theirs = fakeJwt({ nowMs: T0, claims: { n: 1 } });
      store.tokens = { accessToken: theirs, keyFingerprint: keyFingerprint(KEY) };
      expect(await g.accessToken()).toBe(theirs);
      expect(g.expired).toBe(false);
      expect(requests).toHaveLength(1);
    });
  });

  it("survives a sink that throws", async () => {
    const m = scriptedFetch(() => tokenResponse(fakeJwt({ nowMs: T0 })));
    const g = new GarminTokenManager({
      apiKey: KEY,
      endpoints: ENDPOINTS,
      fetch: m.fetch,
      now: () => T0,
      sink: {
        save: () => {
          throw new Error("disk full");
        },
        invalid: () => {
          throw new Error("disk full");
        },
      },
    });
    expect(await g.accessToken()).toMatch(/^eyJ/);
    expect(g.storedToken.accessToken).toMatch(/^eyJ/);
    expect(m.requests).toHaveLength(1);
  });
});
