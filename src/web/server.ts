/**
 * Multi-user web mode: accounts, admin page, OAuth for Claude custom connectors and a per-user
 * MCP endpoint, all in one process.
 */

import type { Server } from "node:http";
import express, { type NextFunction, type Request, type Response } from "express";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { callLimitsFromEnv, envValue, testNowFrom } from "../config.js";
import { demoRegistry, type DemoRegistry } from "../demo/index.js";
import { endpointsFromEnv, isLoopbackHost } from "../garmin/endpoints.js";
import { CallLimiter, type CallLimits, type CallUsageStore } from "../garmin/limiter.js";
import { ConfigError, maskEmails, redactForLog } from "../util/errors.js";
import { VERSION } from "../version.js";
import { operatorOverrides, ServicePool } from "./accounts.js";
import { ANALYTICS_JS, matomoFromEnv, type MatomoSettings } from "./analytics.js";
import { APP_CSS, APP_JS } from "./assets.js";
import { page, type WebContext } from "./context.js";
import { hashPassword, loadMasterKey, SecretBox } from "./crypto.js";
import { openDatabase } from "./db.js";
import { html, layout } from "./html.js";
import { brandMark } from "./icons.js";
import { brandRoutes } from "./brand.js";
import { securityTxtRoutes } from "./security-txt.js";
import { mediaRoutes } from "./media.js";
import { ActivityHub } from "./live.js";
import { McpAnalytics, type HitSender } from "./mcp-analytics.js";
import { mcpRoutes } from "./mcp-endpoint.js";
import { OAuthProvider, plainText } from "./oauth.js";
import { accountRoutes } from "./routes-account.js";
import { adminRoutes } from "./routes-admin.js";
import { authRoutes, passwordProblem } from "./routes-auth.js";
import { recoveryRoutes } from "./routes-recovery.js";
import { homeRoutes } from "./routes-home.js";
import { legalRoutes } from "./routes-legal.js";
import { oauthRoutes } from "./routes-oauth.js";
import { hubRoutes } from "./hub.js";
import { RequestNotices, smtpSender, smtpUrlProblem, smtpUserAddress, type NoticeSender, type NoticeTiming } from "./request-notices.js";
import { imapSentAppender, SentCopies, sentImapUrlProblem } from "./sent-copy.js";
import { localeMiddleware, t } from "./i18n/index.js";
import { isEmail } from "./email.js";
import { Cookies, LANGUAGE_COOKIE_DAYS, locals, parseCookies, securityHeaders, sessionMiddleware } from "./session.js";
import { Store } from "./store.js";
import { ALIAS_PATHS, parseHostList, Sites } from "./sites.js";

export interface WebOptions {
  publicUrl: URL;
  /**
   * Other host names that serve the same MCP endpoint and OAuth (for example an older address that
   * apps and directory listings still use). Pages there redirect to publicUrl. See sites.ts.
   */
  aliasDomains?: string[];
  /** Host name of the hub page that lists the operator's MCP servers (hub.ts). */
  hubDomain?: string;
  host: string;
  port: number;
  dataDir: string;
  masterKey?: string;
  trustProxy?: string;
  adminEmail?: string;
  adminPassword?: string;
  /** Allow client metadata documents on private addresses (tests only). */
  allowPrivateClientMetadata?: boolean;
  /** The operator's Garmin host override (GARMIN_API_URL), for tests against a mock. Never secrets. */
  operator: Record<string, string>;
  /**
   * The limits of Garmin data requests (GARMIN_CALLS_PER_MINUTE, GARMIN_CALLS_PER_USER_PER_DAY,
   * GARMIN_CALLS_PER_USER_PER_WEEK). Default WEB_DEFAULT_LIMITS: 10 per minute for the whole
   * server, 100 per user per day and 100 per user in any 7 days.
   */
  callLimits?: CallLimits;
  /** The operator's SMTP server for e-mails to administrators (none: no e-mails). */
  smtpUrl?: string;
  /** Sender address of those e-mails (default: the SMTP user when it is an e-mail address; one of them is needed). */
  notifyFrom?: string;
  /** The sender's IMAP account, to save a copy of each e-mail sent through smtpUrl (none: no copies). */
  sentImapUrl?: string;
  /** The mailbox for those copies (default: the one the IMAP server flags as \Sent). */
  sentImapMailbox?: string;
  /** Matomo web analytics on the website pages (MATOMO_SITE_ID, ...; none: no tracking). */
  matomo?: MatomoSettings;
  /** How the MCP endpoint's Matomo events are sent (tests; default: over HTTP). */
  sendMatomoHit?: HitSender;
  platform?: NodeJS.Platform;
  /** The commit the Docker image was built from (REVISION); /healthz reports it. */
  revision?: string;
  /** The CI run that built the image (BUILD); /healthz reports it, so a rebuild of a commit is told apart. */
  build?: string;
  /** Keep-alive interval of the live activity streams (tests use a short one). */
  liveHeartbeatMs?: number;
  /** The demo accounts' in-memory stores (default: the process-wide registry; tests pass their own). */
  demo?: DemoRegistry;
  /** fetch for every request to Garmin (tests pass a mock; default: the global fetch). */
  garminFetch?: typeof fetch;
  /** How e-mails about access requests are sent, and when (tests). */
  sendNotice?: NoticeSender;
  noticeTiming?: NoticeTiming;
  /**
   * How long the administrator's test e-mail and the welcome e-mail (approving a request) wait
   * for the mail server to deliver before they say it did not answer (default 20 seconds; tests
   * use a short one).
   */
  checkTimeoutMs?: number;
  /** How long a password-reset link stays valid (default one hour; tests use a short one). */
  recoveryTtlMs?: number;
  log: (m: string) => void;
}

type Env = Record<string, string | undefined>;

/**
 * SMTP_URL without a sender address. The administrator's own address is not used as the sender:
 * relays such as Amazon SES or SendGrid refuse senders they do not know, and other servers send
 * e-mails that bounce (DMARC).
 */
const NO_SENDER = "Set NOTIFY_FROM to a sender address your SMTP server accepts (the user name in SMTP_URL is not an e-mail address).";

/** An example administrator password that must never be used. */
const EXAMPLE_ADMIN_PASSWORD = "change-me-to-a-long-password";

/**
 * The default limits of Garmin data requests in web mode: at most 10 calls per minute for the
 * whole server, at most 100 calls per user per UTC day, and at most 100 per user in any 7 days.
 * The counts are kept in the database, so a restart does not reset them.
 */
export const WEB_DEFAULT_LIMITS: CallLimits = { perMinute: 10, perUserPerDay: 100, perUserPerWeek: 100 };

/** The host name of a Host header (an IPv6 address in brackets), lower-cased; undefined for anything else. */
function hostNameOf(hostHeader: string | undefined): string | undefined {
  // A host name or an IPv6 address in brackets, maybe with a port; nothing else.
  const match = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+?)\.?(?::\d{1,5})?$/i.exec(hostHeader?.trim() ?? "");
  return match ? match[1]!.toLowerCase() : undefined;
}

/**
 * Whether a Host header names this server: PUBLIC_URL's host, or any loopback name when PUBLIC_URL
 * is a loopback address (localhost, 127.0.0.1 and [::1] are the same machine). Other names are
 * refused, so a web page cannot reach a local server through DNS rebinding.
 */
export function isPublicHost(hostHeader: string | undefined, publicUrl: URL): boolean {
  const hostname = hostNameOf(hostHeader);
  if (hostname === undefined) return false;
  const own = publicUrl.hostname.toLowerCase();
  if (hostname === own) return true;
  return isLoopbackHost(own) && isLoopbackHost(hostname);
}

/** A web log line: one line (no forged lines from client text) and no e-mail addresses (DESIGN.md section 9). */
function webLog(log: (m: string) => void): (m: string) => void {
  return (m) => log(maskEmails(plainText(m)));
}

function readSecret(env: Env, name: string): string | undefined {
  const direct = env[name]?.trim();
  if (direct) return direct;
  const file = env[`${name}_FILE`]?.trim();
  if (file) return readFileSync(file, "utf8").trim();
  return undefined;
}

/** Read the web-mode settings from the environment (and CLI overrides). */
export function webOptionsFromEnv(env: Env, cli: { host?: string; port?: number }, log: (m: string) => void): WebOptions {
  // Docker Compose passes unset variables as empty strings: those mean "not set".
  const rawPort = envValue(env, "PORT") ?? envValue(env, "MCP_HTTP_PORT");
  const port = cli.port ?? (rawPort !== undefined ? Number(rawPort) : 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new ConfigError("PORT must be a valid port");
  const host = cli.host ?? (env.HOST || env.MCP_HTTP_HOST || "127.0.0.1");
  const rawUrl = (env.PUBLIC_URL ?? "").trim() || `http://localhost:${port}`;
  let publicUrl: URL;
  try {
    publicUrl = new URL(rawUrl);
  } catch {
    throw new ConfigError(`PUBLIC_URL is not a valid URL: ${rawUrl}`);
  }
  if (publicUrl.search || publicUrl.hash) throw new ConfigError("PUBLIC_URL must not contain a query or fragment");
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(publicUrl.hostname);
  if (publicUrl.protocol !== "https:" && !local) {
    log(`warning: PUBLIC_URL ${publicUrl.href} is not https. AI apps only connect to https servers; put this behind an HTTPS reverse proxy.`);
  }
  const smtpUrl = readSecret(env, "SMTP_URL");
  const smtpProblem = smtpUrl ? smtpUrlProblem(smtpUrl) : undefined;
  if (smtpProblem) throw new ConfigError(smtpProblem);
  const sentImapUrl = readSecret(env, "SENT_IMAP_URL");
  const sentImapProblem = sentImapUrl ? sentImapUrlProblem(sentImapUrl) : undefined;
  if (sentImapProblem) throw new ConfigError(sentImapProblem);
  if (sentImapUrl && !smtpUrl) throw new ConfigError("SENT_IMAP_URL needs SMTP_URL: without it no e-mail is sent");
  const sentImapMailbox = env.SENT_IMAP_MAILBOX?.trim();
  const notifyFrom = env.NOTIFY_FROM?.trim();
  // An address, or a name and an address: "MCP for Garmin <noreply@example.com>".
  const fromAddress = notifyFrom?.match(/^[^<>\r\n]*<([^<>\s]+)>$/)?.[1] ?? notifyFrom;
  if (fromAddress && !isEmail(fromAddress)) throw new ConfigError("NOTIFY_FROM must be an e-mail address (or a name and an address in < >)");
  if (smtpUrl && !notifyFrom && !smtpUserAddress(smtpUrl)) throw new ConfigError(NO_SENDER);
  const matomo = matomoFromEnv(env, () => readSecret(env, "MATOMO_TOKEN"));
  return {
    publicUrl,
    ...(parseHostList(env.ALIAS_DOMAINS).length ? { aliasDomains: parseHostList(env.ALIAS_DOMAINS) } : {}),
    ...(parseHostList(env.HUB_DOMAIN)[0] ? { hubDomain: parseHostList(env.HUB_DOMAIN)[0]! } : {}),
    host,
    port,
    dataDir: env.DATA_DIR?.trim() || "./data",
    ...(readSecret(env, "MASTER_KEY") ? { masterKey: readSecret(env, "MASTER_KEY")! } : {}),
    ...(env.TRUST_PROXY?.trim() ? { trustProxy: env.TRUST_PROXY.trim() } : {}),
    ...(env.ADMIN_EMAIL?.trim() ? { adminEmail: env.ADMIN_EMAIL.trim() } : {}),
    ...(readSecret(env, "ADMIN_PASSWORD") ? { adminPassword: readSecret(env, "ADMIN_PASSWORD")! } : {}),
    allowPrivateClientMetadata: env.ALLOW_PRIVATE_CLIENT_METADATA === "true",
    operator: operatorOverrides(env),
    // A ConfigError for a value that is not a whole number of 0 or more.
    callLimits: callLimitsFromEnv(env, { perUserPerDay: WEB_DEFAULT_LIMITS.perUserPerDay, perUserPerWeek: WEB_DEFAULT_LIMITS.perUserPerWeek ?? 0 }),
    ...(smtpUrl ? { smtpUrl } : {}),
    ...(notifyFrom ? { notifyFrom } : {}),
    ...(sentImapUrl ? { sentImapUrl } : {}),
    ...(sentImapMailbox ? { sentImapMailbox } : {}),
    ...(matomo ? { matomo } : {}),
    ...(env.REVISION?.trim() ? { revision: env.REVISION.trim() } : {}),
    ...(env.BUILD?.trim() ? { build: env.BUILD.trim() } : {}),
    log,
  };
}

/** The call limiter's counts and block, in the web store. */
function storeCallUsage(store: Store): CallUsageStore {
  return {
    callTimes: (key, sinceMs) => store.garminCallTimes(key, sinceMs),
    recordCall: (key, at) => store.recordGarminCall(key, at),
    loadBlocks: () => store.getGarminBlocks(),
    saveBlock: (key, until) => store.saveGarminBlock(key, until),
  };
}

function trustProxyValue(v: string | undefined): boolean | number | string {
  if (!v) return false;
  if (v === "true") return true;
  if (v === "false") return false;
  if (/^\d+$/.test(v)) return Number(v);
  return v; // e.g. "loopback", "uniquelocal" or a list of addresses
}

/** Why a request body was refused by a parser (body-parser's error types and zlib's errors). */
type BodyProblem = "parse" | "tooLarge" | "charset" | "encoding" | "other";

function bodyProblem(error: { type?: unknown; code?: unknown }): BodyProblem {
  if (error.type === "entity.parse.failed") return "parse";
  if (error.type === "entity.too.large" || error.type === "parameters.too.many") return "tooLarge";
  if (error.type === "charset.unsupported") return "charset";
  // A body that is not the gzip (or deflate, br) its header says.
  if (error.type === "encoding.unsupported" || (typeof error.code === "string" && error.code.startsWith("Z_"))) return "encoding";
  return "other";
}

/**
 * What apps are told about a refused body, in English and in fixed words: the parser's own
 * message can quote the request (a JSON syntax error repeats part of the body).
 */
const BODY_PROBLEM_TEXT: Record<BodyProblem, string> = {
  parse: "The request body is not valid JSON. Send it again as valid JSON.",
  tooLarge: "The request body is too large. Send a smaller request.",
  charset: "The request body uses a character set this server does not read. Send it as UTF-8.",
  encoding: "The request body is compressed in a way this server cannot read, or is damaged. Send it uncompressed.",
  other: "The request could not be read. Send it again as UTF-8, uncompressed.",
};

/** Endpoints that answer apps in OAuth's JSON format (RFC 6749 5.2), not with pages. */
const OAUTH_PATHS = /^\/(token|revoke|register)\/?$|^\/\.well-known\//;

export interface WebApp {
  app: express.Express;
  ctx: WebContext;
  close(): Promise<void>;
}

export async function createWebApp(webOpts: WebOptions): Promise<WebApp> {
  // Every log line of the web mode is one line without e-mail addresses.
  const opts: WebOptions = { ...webOpts, log: webLog(webOpts.log) };
  const db = openDatabase(opts.dataDir);
  // An in-memory database (tests) gets an ephemeral key unless one is given.
  const masterKey =
    opts.dataDir === ":memory:" && !opts.masterKey ? randomBytes(32) : loadMasterKey(opts.dataDir, opts.masterKey, opts.log);
  const box = new SecretBox(masterKey);
  const store = new Store(db, box);
  const sites = new Sites(opts.publicUrl, opts.aliasDomains ?? [], opts.hubDomain);
  for (const warning of sites.warnings) opts.log(`warning: ${warning}`);
  const publicUrl = sites.main.publicUrl;
  const mcpUrl = sites.main.mcpUrl;
  const provider = new OAuthProvider({
    store,
    sites,
    allowPrivateMetadataHosts: !!opts.allowPrivateClientMetadata,
    log: opts.log,
  });
  const demo = opts.demo ?? demoRegistry;
  // The operator's Garmin settings: only the host override, and never a key (every user brings
  // their own personal key, so there is nothing shared to leak).
  const operator = operatorOverrides(opts.operator);
  const garminEndpoints = endpointsFromEnv(operator);
  // One limiter of Garmin data requests for the whole process (the user id is its key). Its counts
  // per user and a block after Garmin's own call limit answer are kept in the database. It exists
  // also without limits: the block stops every user's requests after Garmin refused one.
  const limits = opts.callLimits ?? WEB_DEFAULT_LIMITS;
  const limiter = new CallLimiter({
    perMinute: limits.perMinute,
    ...(limits.perUserPerDay > 0 ? { perKeyPerDay: limits.perUserPerDay } : {}),
    ...((limits.perUserPerWeek ?? 0) > 0 ? { perKeyPerWeek: limits.perUserPerWeek } : {}),
    usage: storeCallUsage(store),
  });
  const pool = new ServicePool(store, {
    operator,
    demo,
    log: opts.log,
    ...(opts.garminFetch ? { fetch: opts.garminFetch } : {}),
    connectAgain: `Connect Garmin again at ${publicUrl.href.replace(/\/+$/, "")}/account.`,
    limiter,
    limits,
  });
  const sentCopies = opts.sentImapUrl ? new SentCopies(imapSentAppender(opts.sentImapUrl, opts.sentImapMailbox), opts.log) : undefined;
  const send = opts.sendNotice ?? (opts.smtpUrl ? smtpSender(opts.smtpUrl, sentCopies && ((raw) => sentCopies.save(raw))) : undefined);
  const from = opts.notifyFrom ?? (opts.smtpUrl ? smtpUserAddress(opts.smtpUrl) : undefined);
  if (send && !from) throw new ConfigError(NO_SENDER);
  const mcpAnalytics = opts.matomo?.trackMcp
    ? new McpAnalytics({ matomo: opts.matomo, mcpUrl: mcpUrl.href, masterKey, log: opts.log, ...(opts.sendMatomoHit ? { send: opts.sendMatomoHit } : {}) })
    : undefined;
  const cookies = new Cookies(publicUrl.protocol === "https:");
  const ctx: WebContext = {
    store,
    provider,
    pool,
    demo,
    ...(mcpAnalytics ? { mcpAnalytics } : {}),
    notices: new RequestNotices({
      store,
      publicUrl,
      log: opts.log,
      ...(send ? { send } : {}),
      ...(from ? { from } : {}),
      ...opts.noticeTiming,
      ...(opts.checkTimeoutMs ? { sendTimeoutMs: opts.checkTimeoutMs } : {}),
    }),
    live: new ActivityHub({ sessionActive: (hash) => store.sessionActive(hash), ...(opts.liveHeartbeatMs ? { heartbeatMs: opts.liveHeartbeatMs } : {}) }),
    cookies,
    publicUrl,
    mcpUrl,
    sites,
    operator,
    garminNow: testNowFrom(opts.operator, opts.log),
    garminEndpoints,
    ...(opts.garminFetch ? { garminFetch: opts.garminFetch } : {}),
    version: VERSION,
    platform: opts.platform ?? process.platform,
    log: opts.log,
  };

  if (opts.adminEmail && opts.adminPassword && !store.getUserByEmail(opts.adminEmail)) {
    // The value an earlier deploy/.env.example shipped: everyone who read it knows it.
    if (opts.adminPassword === EXAMPLE_ADMIN_PASSWORD) throw new ConfigError("ADMIN_PASSWORD is still the example value; set your own");
    const problem = passwordProblem(opts.adminPassword);
    if (problem) throw new ConfigError(`ADMIN_PASSWORD: ${problem}`);
    store.createUser(opts.adminEmail, await hashPassword(opts.adminPassword), true);
    // The address itself is not logged (DESIGN.md section 9: no e-mail addresses in logs).
    opts.log("Created the administrator account from ADMIN_EMAIL");
  } else if (!!opts.adminEmail !== !!opts.adminPassword && store.countUsers() === 0) {
    opts.log("warning: set both ADMIN_EMAIL and ADMIN_PASSWORD to create the administrator; with only one of them, the first person who signs up becomes the administrator.");
  }

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", trustProxyValue(opts.trustProxy));
  // Keep express-rate-limit quiet about proxy headers when no proxy is trusted.
  app.use((req, _res, next) => {
    if (!opts.trustProxy) delete req.headers["x-forwarded-for"];
    next();
  });

  // The hub has its own pages. Other addresses serve what AI apps call there and send everything
  // else (pages, where people sign in) to the main address.
  const localeHandler = localeMiddleware(
    { name: cookies.lang, serialize: (value) => cookies.serialize(cookies.lang, value, LANGUAGE_COOKIE_DAYS * 86_400) },
    (header) => parseCookies(header)[cookies.lang],
  );
  const hub = sites.hub ? hubRoutes(ctx, localeHandler) : undefined;
  // Host names that reach the server but are not configured (for example an older address left
  // out of ALIAS_DOMAINS after DOMAIN changed) are refused by the host check below. Logged once
  // per name, so the mistake is visible.
  const unknownHosts = new Set<string>();
  app.use((req, res, next) => {
    if (hub && sites.isHub(req)) return hub(req, res, next);
    if (!sites.forRequest(req).main && !ALIAS_PATHS.test(req.path)) {
      // Temporary and not cached, so the move can be undone without browsers keeping the redirect.
      res.setHeader("cache-control", "no-store");
      res.redirect(307, `${sites.main.issuer}${req.originalUrl.startsWith("/") ? req.originalUrl : `/${req.originalUrl}`}`);
      return;
    }
    const host = hostNameOf(req.headers.host) ?? "";
    if (!sites.isKnownHost(host) && unknownHosts.size < 20 && /^[a-z0-9.-]{1,253}$/.test(host) && !/^(localhost|127\.\d+\.\d+\.\d+)$/.test(host) && !unknownHosts.has(host)) {
      unknownHosts.add(host);
      opts.log(`warning: a request for ${host}, which is neither the public URL, ALIAS_DOMAINS nor HUB_DOMAIN, is refused`);
    }
    next();
  });

  // The pipeline's pull mode waits until revision and build are those of the image it published.
  const build = { ...(opts.revision ? { revision: opts.revision } : {}), ...(opts.build ? { build: opts.build } : {}) };
  app.get("/healthz", (_req, res) => void res.json({ status: "ok", version: VERSION, ...build }));
  // Every other request must name this server (the health check above is asked by address).
  // The decision uses the Host header only: with a trusted proxy req.hostname also reads the
  // client's X-Forwarded-Host (a web page sets it freely, and a proxy may append values), so a
  // 421 decided on it would not happen. A reverse proxy passes the original Host on (the
  // examples and the README require it), so the Host header is enough.
  app.use((req, res, next) => {
    const host = hostNameOf(req.headers.host);
    if (isPublicHost(req.headers.host, publicUrl) || (host !== undefined && sites.isKnownHost(host))) return next();
    res.status(421).type("text").send("This server does not answer for this host name.");
  });
  app.use(brandRoutes());
  app.use(securityTxtRoutes(sites));
  app.use(mediaRoutes());
  app.get("/static/app.css", (_req, res) => void res.type("css").set("cache-control", "public, max-age=3600").send(APP_CSS));
  app.get("/static/app.js", (_req, res) => void res.type("js").set("cache-control", "public, max-age=3600").send(APP_JS));
  if (opts.matomo) {
    app.get("/static/analytics.js", (_req, res) => void res.type("js").set("cache-control", "public, max-age=3600").send(ANALYTICS_JS));
  }

  // Machine endpoints (no cookies, no HTML).
  app.use(mcpRoutes(ctx));

  // Browser endpoints, in the visitor's language.
  app.use(localeHandler);
  app.use(sessionMiddleware(store, cookies, opts.matomo?.userId === true));
  const { matomo } = opts;
  if (matomo) {
    const analytics = { matomo, siteUrl: publicUrl.href.replace(/\/+$/, "") };
    app.use((_req, res, next) => {
      locals(res).analytics = analytics;
      next();
    });
  }
  app.use(oauthRoutes(ctx));
  app.use(securityHeaders());
  app.use(homeRoutes(ctx));
  app.use(legalRoutes(ctx));
  app.use(authRoutes(ctx));
  app.use(recoveryRoutes(ctx, opts.recoveryTtlMs ? { ttlMs: opts.recoveryTtlMs } : {}));
  app.use(accountRoutes(ctx));
  app.use(adminRoutes(ctx));

  app.use((req, res) => {
    // Browsers get a page; API clients (which do not ask for text/html) get plain text.
    if (req.method === "GET" && (req.headers.accept ?? "").includes("text/html")) {
      page(
        req,
        res,
        { title: t("common.error.notFoundTitle") },
        html`<div class="sheet"><div class="sheet-head">${brandMark("lg")}<h1>${t("common.error.notFoundTitle")}</h1><p>${t("common.error.notFoundText")}</p></div><div class="center"><a class="button" href="/">${t("common.error.goHome")}</a></div></div>`,
        404,
      );
      return;
    }
    res.status(404).type("text").send("Not found");
  });
  app.use((error: Error & { status?: number; statusCode?: number; type?: string; code?: unknown }, req: Request, res: Response, _next: NextFunction) => {
    const status = error.status ?? error.statusCode ?? 500;
    if (status >= 500) opts.log(`Unhandled error: ${redactForLog(error.message, [])}`);
    if (res.headersSent) {
      // The answer has started (a stream) and cannot become an error page. Left open, it would
      // only end when the client gives up; closing it tells the client at once.
      res.destroy();
      return;
    }
    if (status >= 400 && status < 500) {
      // Client errors, mostly from the body parsers (too large, malformed JSON, an unknown
      // charset or a damaged compressed body). Each caller gets them in its own format.
      const problem = bodyProblem(error);
      if (problem === "tooLarge") {
        // The parser abandoned the unread body, so the connection dies with it: say so, or a
        // client would reuse the socket that is about to be reset and lose its next request.
        res.setHeader("connection", "close");
      }
      if (req.path === "/mcp" || req.path.startsWith("/mcp/")) {
        // A JSON-RPC error, like the MCP SDK's own answers.
        const code = problem === "parse" ? -32700 : -32600;
        res.status(status).json({ jsonrpc: "2.0", error: { code, message: `${code === -32700 ? "Parse error" : "Invalid request"}: ${BODY_PROBLEM_TEXT[problem]}` }, id: null });
        return;
      }
      if (OAUTH_PATHS.test(req.path)) {
        res.status(status).json({ error: "invalid_request", error_description: BODY_PROBLEM_TEXT[problem] });
        return;
      }
      // Everything else is a page or a form sent from one. Forms of the consent page are read
      // before the app-wide security headers are set, so they are set here.
      securityHeaders()(req, res, () => undefined);
      page(
        req,
        res,
        { title: t("common.error.badRequestTitle") },
        html`<div class="sheet"><div class="sheet-head">${brandMark("lg")}<h1>${t("common.error.badRequestTitle")}</h1><p>${t(problem === "tooLarge" ? "common.error.tooLarge" : "common.error.badRequest")}</p></div><div class="center"><a class="button" href="/">${t("common.error.goHome")}</a></div></div>`,
        status,
      );
      return;
    }
    if (req.method === "GET" && (req.headers.accept ?? "").includes("text/html")) {
      res
        .status(500)
        .type("html")
        .send(layout({ title: t("common.error.title") }, html`<div class="sheet"><div class="sheet-head"><h1>${t("common.error.somethingWrong")}</h1><p>${t("common.error.tryAgain")}</p></div></div>`));
      return;
    }
    res.status(500).type("text").send("Something went wrong.");
  });

  // Requests that came in just before the last stop and were not reported yet.
  ctx.notices.start();

  const cleanup = setInterval(() => {
    try {
      store.cleanup();
    } catch (error) {
      opts.log(`Cleanup failed: ${(error as Error).message}`);
    }
  }, 3600_000);
  cleanup.unref();

  return {
    app,
    ctx,
    async close() {
      clearInterval(cleanup);
      ctx.live.closeAll();
      // An e-mail being sent would write to the closed database.
      await ctx.notices.close();
      // After the notices: an e-mail that just went out may still need its copy.
      await sentCopies?.close();
      await pool.closeAll();
      // After the pool: a tool call that just ended recorded its event.
      await mcpAnalytics?.close();
      db.close();
    },
  };
}

export async function startWebServer(opts: WebOptions): Promise<{ server: Server; web: WebApp }> {
  const web = await createWebApp(opts);
  const server = await new Promise<Server>((resolve, reject) => {
    const s = web.app.listen(opts.port, opts.host, () => resolve(s));
    s.once("error", reject);
  });
  opts.log(`Web mode listening on http://${opts.host}:${opts.port} (public URL ${web.ctx.publicUrl.href})`);
  opts.log(`MCP endpoint for AI apps: ${web.ctx.mcpUrl.href}`);
  for (const alias of web.ctx.sites.aliases) opts.log(`Also answering on ${alias.publicUrl.href} (MCP endpoint ${alias.mcpUrl.href}; pages redirect to the main address)`);
  if (web.ctx.sites.hub) opts.log(`Hub page: ${web.ctx.sites.hub.href}`);
  if (web.ctx.store.countUsers() === 0) opts.log(`No accounts yet: open ${web.ctx.publicUrl.href}signup to create the administrator account.`);
  const unreadable = web.ctx.store.countUnreadableSettings();
  if (unreadable > 0) {
    opts.log(
      `warning: the Garmin connection of ${unreadable} user(s) cannot be decrypted with the current key (MASTER_KEY or ${opts.dataDir}/master.key changed?). They will be asked to connect Garmin again.`,
    );
  }
  return { server, web };
}
