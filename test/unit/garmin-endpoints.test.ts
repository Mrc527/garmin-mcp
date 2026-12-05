import { describe, expect, it } from "vitest";
import { customEndpoints, DEFAULT_ENDPOINTS, endpointEnv, endpointsFromEnv, isLoopbackHost } from "../../src/garmin/endpoints.js";
import { ConfigError } from "../../src/util/errors.js";

describe("Garmin endpoints", () => {
  it("uses the production host without overrides", () => {
    expect(DEFAULT_ENDPOINTS).toEqual({ apiUrl: "https://personal.connectapi.garmin.com" });
    expect(endpointsFromEnv({})).toEqual(DEFAULT_ENDPOINTS);
    expect(endpointsFromEnv({ GARMIN_API_URL: "  " })).toEqual(DEFAULT_ENDPOINTS);
    expect(customEndpoints(DEFAULT_ENDPOINTS)).toEqual([]);
  });

  it("takes https overrides and strips trailing slashes", () => {
    const e = endpointsFromEnv({ GARMIN_API_URL: "https://api.example.test/base//" });
    expect(e).toEqual({ apiUrl: "https://api.example.test/base" });
    expect(customEndpoints(e)).toEqual(["GARMIN_API_URL"]);
    expect(customEndpoints({ ...DEFAULT_ENDPOINTS, apiUrl: "https://x.test" })).toEqual(["GARMIN_API_URL"]);
    expect(customEndpoints(DEFAULT_ENDPOINTS)).toEqual([]);
  });

  it("allows plain http only on a loopback host (a local mock server)", () => {
    expect(endpointsFromEnv({ GARMIN_API_URL: "http://127.0.0.1:8080/cloudapi" }).apiUrl).toBe("http://127.0.0.1:8080/cloudapi");
    expect(endpointsFromEnv({ GARMIN_API_URL: "http://localhost:9000" }).apiUrl).toBe("http://localhost:9000");
    expect(endpointsFromEnv({ GARMIN_API_URL: "http://[::1]:9000/" }).apiUrl).toBe("http://[::1]:9000");
    expect(() => endpointsFromEnv({ GARMIN_API_URL: "http://api.example.test" })).toThrow(ConfigError);
    expect(() => endpointsFromEnv({ GARMIN_API_URL: "http://api.example.test" })).toThrow(/GARMIN_API_URL must use https/);
  });

  it("refuses values that are not usable https URLs", () => {
    expect(() => endpointsFromEnv({ GARMIN_API_URL: "not a url" })).toThrow(/GARMIN_API_URL is not a valid URL/);
    expect(() => endpointsFromEnv({ GARMIN_API_URL: "ftp://api.example.test" })).toThrow(/must be an https URL/);
    expect(() => endpointsFromEnv({ GARMIN_API_URL: "https://user:pw@api.example.test" })).toThrow(/user name or password/);
    expect(() => endpointsFromEnv({ GARMIN_API_URL: "https://api.example.test/?x=1" })).toThrow(/query or a fragment/);
    expect(() => endpointsFromEnv({ GARMIN_API_URL: "https://api.example.test#frag" })).toThrow(/query or a fragment/);
  });

  it("lists the override variables that are set", () => {
    expect(endpointEnv({ GARMIN_API_URL: "https://a.test", OTHER: "x" })).toEqual({ GARMIN_API_URL: "https://a.test" });
    expect(endpointEnv({ GARMIN_API_URL: "" })).toEqual({});
    expect(endpointEnv({})).toEqual({});
  });

  it("knows loopback hosts", () => {
    for (const host of ["localhost", "app.localhost", "127.0.0.1", "127.1.2.3", "::1", "[::1]"]) expect(isLoopbackHost(host)).toBe(true);
    for (const host of ["example.com", "128.0.0.1", "localhost.example.com", "10.0.0.1"]) expect(isLoopbackHost(host)).toBe(false);
  });
});
