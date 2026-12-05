/**
 * The Garmin host this server talks to: the Garmin Connect Personal API
 * (https://developer.garmin.com/gc-developer-program/personal/personal-api).
 *
 * - data (activities, sleep, HRV, stress, steps, heart rate, body battery, weight, ...):
 *   https://personal.connectapi.garmin.com (the .cn host serves accounts registered in China);
 * - token: the same host answers /personalapitoken-service/... with a bearer token for a
 *   personal API key (src/garmin/token.ts). There is no separate OAuth host.
 *
 * The operator can change the host through the environment, for tests against a local mock
 * Garmin API. Users never can: they cannot point the server at another host.
 */

import { ConfigError } from "../util/errors.js";

export interface GarminEndpoints {
  /** Base of the Personal API, including /personalapitoken-service/. No trailing slash. */
  apiUrl: string;
}

export const DEFAULT_ENDPOINTS: Readonly<GarminEndpoints> = Object.freeze({
  apiUrl: "https://personal.connectapi.garmin.com",
});

/** The environment variable that overrides the endpoint (operator only). */
export const ENDPOINT_ENV: Readonly<Record<keyof GarminEndpoints, string>> = Object.freeze({
  apiUrl: "GARMIN_API_URL",
});

const KEYS: readonly (keyof GarminEndpoints)[] = ["apiUrl"];

/** True for a host name that can only mean this machine. */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "::1") return true;
  return /^127(?:\.\d{1,3}){3}$/.test(host);
}

/**
 * Check the endpoint URL: https, or plain http only on a loopback host (a local mock server).
 * The personal API key travels to this host, so it must never travel unencrypted.
 */
function checkUrl(name: string, value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError(`${name} is not a valid URL. Use a full https URL, for example ${name}=${DEFAULT_ENDPOINTS.apiUrl}.`);
  }
  if (url.protocol === "http:") {
    if (!isLoopbackHost(url.hostname)) throw new ConfigError(`${name} must use https. Plain http is allowed only for a local test server (localhost or 127.0.0.1).`);
  } else if (url.protocol !== "https:") {
    throw new ConfigError(`${name} must be an https URL.`);
  }
  if (url.username || url.password) throw new ConfigError(`${name} must not contain a user name or password.`);
  if (url.search || url.hash) throw new ConfigError(`${name} must not contain a query or a fragment.`);
  return url.href.replace(/\/+$/, "");
}

/**
 * The endpoint with the operator's override from the environment (GARMIN_API_URL). Without an
 * override, the production Garmin host. Throws ConfigError for a value that is not an https URL
 * (or http on a loopback host).
 */
export function endpointsFromEnv(env: Record<string, string | undefined> = process.env): GarminEndpoints {
  const out: GarminEndpoints = { ...DEFAULT_ENDPOINTS };
  for (const key of KEYS) {
    const value = env[ENDPOINT_ENV[key]]?.trim();
    if (value) out[key] = checkUrl(ENDPOINT_ENV[key], value);
  }
  return out;
}

/** Names of the variables of the endpoint that differ from the production host (for diagnostics). */
export function customEndpoints(endpoints: GarminEndpoints): string[] {
  return KEYS.filter((key) => endpoints[key] !== DEFAULT_ENDPOINTS[key]).map((key) => ENDPOINT_ENV[key]);
}

/** The endpoint override that is set, for passing operator overrides on. The fixed test clock
 * (GARMIN_TEST_NOW, see config.ts) rides along in the same record: it is not an endpoint, but
 * the user configuration it needs is built from this record (buildUserConfig). */
export function endpointEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  const name = ENDPOINT_ENV.apiUrl;
  const value = env[name];
  if (value !== undefined && value !== "") out[name] = value;
  const testNow = env["GARMIN_TEST_NOW"];
  if (testNow !== undefined && testNow !== "") out["GARMIN_TEST_NOW"] = testNow;
  return out;
}
