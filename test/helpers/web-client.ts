/** Test helpers: a cookie-jar browser and an OAuth client that behaves like Claude. */
import { Client, StreamableHTTPClientTransport, type OAuthClientInformationMixed, type OAuthClientMetadata, type OAuthClientProvider, type OAuthTokens } from "@modelcontextprotocol/client";
import { expect } from "vitest";
import { MOCK_KEY } from "./mock-garmin.js";

let base = "";
export function setBase(url: string): void {
  base = url;
}

/**
 * A request to the test server as if it was sent to another host name (the Host header that
 * fetch cannot set), for servers that answer on several addresses. `base` gives the port.
 */
export async function requestAs(
  host: string,
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; text: string; json: () => any }> {
  const { request } = await import("node:http");
  const target = new URL(base);
  return new Promise((resolve, reject) => {
    const req = request(
      { host: target.hostname, port: target.port, path, method: init.method ?? "GET", headers: { host: `${host}:${target.port}`, ...init.headers } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString();
          resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json: () => JSON.parse(text) });
        });
      },
    );
    req.on("error", reject);
    if (init.body !== undefined) req.write(init.body);
    req.end();
  });
}

/** fetch with a cookie jar and no automatic redirects. */
export class Browser {
  jar = new Map<string, string>();
  async fetch(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.jar.size) headers.set("cookie", [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "));
    const res = await fetch(path.startsWith("http") ? path : `${base}${path}`, { ...init, headers, redirect: "manual" });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair!.indexOf("=");
      const name = pair!.slice(0, i);
      const value = pair!.slice(i + 1);
      if (/Max-Age=0/i.test(c) || value === "") this.jar.delete(name);
      else this.jar.set(name, value);
    }
    return res;
  }
  async page(path: string): Promise<{ res: Response; html: string; csrf: string }> {
    const res = await this.fetch(path);
    const html = await res.text();
    const csrf = html.match(/name="_csrf" value="([^"]+)"/)?.[1] ?? "";
    return { res, html, csrf };
  }
  async post(path: string, form: Record<string, string>): Promise<Response> {
    return this.fetch(path, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form) });
  }
  async signup(email: string, password: string, extra: Record<string, string> = {}): Promise<Response> {
    const { csrf } = await this.page("/signup");
    return this.post("/signup", { _csrf: csrf, email, password, password2: password, consent: "on", ...extra });
  }
  async login(email: string, password: string): Promise<Response> {
    const { csrf } = await this.page("/login");
    return this.post("/login", { _csrf: csrf, email, password });
  }
}

/** The answer of a "Connect Garmin" run against the mock Garmin (test/helpers/mock-garmin.ts). */
export interface GarminConnectRun {
  /** The answer of /account/garmin/connect: a 303 when the key was accepted, 400 when it was not. */
  res: Response;
  /** The Location of a 303 (for example /account?m=connected), parsed against the server's base. */
  location: URL | undefined;
}

/**
 * "Connect Garmin" in a signed-in browser: the form on the account page, with the personal API
 * key the mock accepts (or `opts.key`). `from` is the page with the form (for example
 * "/account?next=/oauth/consent?request=..."); `units`, `timeZone` and `readOnly` the values a
 * real form would send.
 */
export async function connectGarmin(
  browser: Browser,
  opts: { from?: string; key?: string; units?: string; timeZone?: string; readOnly?: boolean } = {},
): Promise<GarminConnectRun> {
  const page = await browser.page(opts.from ?? "/account");
  expect(page.html).toContain('action="/account/garmin/connect"');
  const next = page.html.match(/<input type="hidden" name="next" value="([^"]+)">/)?.[1];
  const form: Record<string, string> = {
    _csrf: page.csrf,
    apiKey: opts.key ?? MOCK_KEY,
    units: opts.units ?? "metric",
    readOnly: opts.readOnly === false ? "" : "on",
  };
  if (opts.timeZone) form.timeZone = opts.timeZone;
  if (next) form.next = next.replace(/&amp;/g, "&");
  const res = await browser.post("/account/garmin/connect", form);
  const loc = res.headers.get("location");
  return { res, location: loc ? new URL(loc, base) : undefined };
}

/** In-memory OAuth client provider that completes the consent page with a signed-in browser. */
export class TestOAuthClient implements OAuthClientProvider {
  info: OAuthClientInformationMixed | undefined;
  savedTokens: OAuthTokens | undefined;
  verifier = "";
  authCode: string | undefined;
  constructor(
    readonly browser: Browser,
    readonly decision: "allow" | "deny" = "allow",
  ) {}
  get redirectUrl() {
    return "https://claude.ai/api/mcp/auth_callback";
  }
  get clientMetadata(): OAuthClientMetadata {
    return { client_name: "Claude", redirect_uris: [this.redirectUrl], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
  }
  clientInformation() {
    return this.info;
  }
  saveClientInformation(info: OAuthClientInformationMixed) {
    this.info = info;
  }
  tokens() {
    return this.savedTokens;
  }
  saveTokens(tokens: OAuthTokens) {
    this.savedTokens = tokens;
  }
  saveCodeVerifier(v: string) {
    this.verifier = v;
  }
  codeVerifier() {
    return this.verifier;
  }
  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier") {
    if (scope === "all" || scope === "tokens") this.savedTokens = undefined;
    if (scope === "all" || scope === "client") this.info = undefined;
  }
  async redirectToAuthorization(url: URL) {
    const first = await this.browser.fetch(url.href);
    expect(first.status).toBe(302);
    const consentUrl = first.headers.get("location")!;
    expect(consentUrl).toMatch(/^\/oauth\/consent\?request=/);
    const consent = await this.browser.page(consentUrl);
    expect(consent.res.status).toBe(200);
    expect(consent.html).toContain("Allow access to your Garmin data?");
    expect(consent.res.headers.get("content-security-policy")).toContain("form-action 'self' https://claude.ai");
    const request = consent.html.match(/name="request" value="([^"]+)"/)![1]!;
    const done = await this.browser.post("/oauth/consent", { _csrf: consent.csrf, request, decision: this.decision });
    expect(done.status).toBe(303);
    const target = new URL(done.headers.get("location")!);
    expect(target.origin + target.pathname).toBe(this.redirectUrl);
    expect(target.searchParams.get("iss")).toBe(base);
    this.authCode = target.searchParams.get("code") ?? undefined;
  }
}

export async function connectMcp(oauth: TestOAuthClient): Promise<Client> {
  const url = new URL(`${base}/mcp`);
  const first = new StreamableHTTPClientTransport(url, { authProvider: oauth });
  const client = new Client({ name: "claude-test", version: "1.0.0" });
  try {
    await client.connect(first);
    return client;
  } catch (error) {
    if (!oauth.authCode) throw error;
  }
  await first.finishAuth(oauth.authCode!);
  oauth.authCode = undefined;
  const client2 = new Client({ name: "claude-test", version: "1.0.0" });
  await client2.connect(new StreamableHTTPClientTransport(url, { authProvider: oauth }));
  return client2;
}

