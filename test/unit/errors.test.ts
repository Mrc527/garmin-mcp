import { describe, expect, it } from "vitest";
import { GarminHttpError } from "../../src/garmin/http.js";
import { describeError, maskEmails, redact, redactForLog, UnconfirmedWriteError, UserFacingError } from "../../src/util/errors.js";
import { fakeJwt, MOCK_KEY } from "../helpers/mock-garmin.js";

describe("redact", () => {
  it("masks JWT-looking strings (the bearer tokens)", () => {
    const jwt = fakeJwt();
    const out = redact(`token ${jwt} was refused`, []);
    expect(out).toBe("token *** was refused");
    expect(out).not.toContain(jwt.split(".")[1]!);
  });

  it("masks Bearer values, but not short words after Bearer", () => {
    expect(redact("Authorization: Bearer abcdefgh12345678", [])).toBe("Authorization: Bearer ***");
    expect(redact("Bearer token missing", [])).toBe("Bearer token missing");
  });

  it("masks Basic values that look encoded, not English words", () => {
    const basic = Buffer.from("invented-id:invented-secret").toString("base64");
    expect(redact(`header Authorization: Basic ${basic}`, [])).toBe("header Authorization: Basic ***");
    expect(redact("Basic authentication failed", [])).toBe("Basic authentication failed");
  });

  it("masks configured secrets, also in their URL-encoded form", () => {
    const secret = "s3cret/with+chars";
    const out = redact(`a ${secret} b ${encodeURIComponent(secret)} c`, [secret]);
    expect(out).toBe("a *** b *** c");
    // Very short values are not secrets worth masking (they would mask normal words).
    expect(redact("abc", ["abc"])).toBe("abc");
  });

  it("masks the personal API key as it travels to the token service (Authorization: ApiKey)", () => {
    expect(redact(`Authorization: ApiKey ${MOCK_KEY}`, [])).toBe(`Authorization: ApiKey ***`);
    expect(redact(`Authorization: ApiKey ${MOCK_KEY}`, [])).not.toContain(MOCK_KEY);
  });

  it("masks secret JSON fields and query parameters", () => {
    expect(redact(`{"personalKey":"${MOCK_KEY}","accessToken":"abc.def"}`, [])).toBe('{"personalKey":"***","accessToken":"***"}');
    expect(redact(`{"apiKey":"a1b2","api_token":"c3d4"}`, [])).toBe('{"apiKey":"***","api_token":"***"}');
    expect(redact(`?personal_key=${MOCK_KEY}&from=2026-01-01`, [])).toBe(`?personal_key=***&from=2026-01-01`);
    expect(redact(`apiKey=abcdefgh1234&x=1`, [])).toBe("apiKey=***&x=1");
    // Words that only end in "key" or "code" are left alone.
    expect(redact("monkey=banana&error_code=42", [])).toBe("monkey=banana&error_code=42");
  });
});

describe("e-mail masking and describeError", () => {
  it("masks e-mail addresses for logs", () => {
    expect(maskEmails("from river.tester@example.com.")).toBe("from r***@example.com.");
    expect(redactForLog(`river@example.com Bearer ${"x".repeat(20)}`, [])).toBe("r***@example.com Bearer ***");
  });

  it("adds a new-key hint to a 401 that does not have one", () => {
    const plain = Object.assign(new Error("Request failed"), { status: 401 });
    expect(describeError(plain)).toBe("Request failed (Garmin refused the personal API key: it expired or was revoked. Create a new one on connect.garmin.com)");
    // A message that already explains the key problem is not decorated.
    const clear = Object.assign(new UserFacingError("The personal API key was refused."), { status: 401 });
    expect(describeError(clear)).toBe("The personal API key was refused.");
    expect(describeError("text")).toBe("text");
  });

  it("adds no key hint to a rate limit that came as HTTP 401", () => {
    const limited = new GarminHttpError("rate_limit", "Garmin's call limit for this service is reached (HTTP 401). Try again later.", { status: 401 });
    expect(describeError(limited)).toBe("Garmin's call limit for this service is reached (HTTP 401). Try again later.");
    const plain = Object.assign(new Error("Too many requests"), { status: 401, kind: "rate_limit" });
    expect(describeError(plain)).toBe("Too many requests");
  });

  it("UnconfirmedWriteError tells the user to check first", () => {
    const e = new UnconfirmedWriteError();
    expect(e).toBeInstanceOf(UserFacingError);
    expect(e.kind).toBe("unconfirmed_write");
    expect(e.message).toMatch(/before you try again/);
  });
});
