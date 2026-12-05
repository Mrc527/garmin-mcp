#!/usr/bin/env node
/**
 * MCP for Garmin (command: garmin-mcp): MCP server for Garmin workouts, sleep and recovery.
 *
 *   garmin-mcp              # stdio transport (Claude Desktop, Claude Code, Cursor, ...)
 *   garmin-mcp --web        # multi-user web service for AI apps (paste your personal key, admin page)
 *   garmin-mcp --http       # single-user Streamable HTTP transport with a static bearer token
 *   garmin-mcp --check      # test the Garmin connection and exit
 *   garmin-mcp --login      # exchange your personal key for a token and save it to GARMIN_TOKEN_CACHE
 */

import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { describeConfig, loadConfig, loadLoginConfig, type AppConfig, type CliOverrides } from "./config.js";
import { startHttpServer } from "./http.js";
import { accountInfo, closeServices, createMcpServer, createServices, runLogin } from "./server.js";
import { oneLine } from "./tooling.js";
import { describeError, redact, redactForLog, UserFacingError } from "./util/errors.js";
import { VERSION } from "./version.js";

const HELP = `MCP for Garmin (garmin-mcp) ${VERSION}
MCP server for your Garmin activities, daily activity, sleep, stress, body battery, heart rate,
HRV, weight and fitness age, through the official Garmin Connect Personal API (read-only).
MCP for Garmin is an independent open-source project. It uses the official Garmin Connect
Personal API, but it is not made by, affiliated with, or endorsed by Garmin.
Garmin is a registered trademark of Garmin Oy.

Usage:
  garmin-mcp                         single user, stdio (Claude Desktop, Claude Code, ...)
  garmin-mcp --login                 exchange your personal API key for a bearer token, check
                                     the connection, and save the token to GARMIN_TOKEN_CACHE.
                                     (The token lasts about a day; the running server re-exchanges
                                     it by itself, so this is for --check and other tools.)
  garmin-mcp --check                 test the Garmin connection and exit (single-user settings)
  garmin-mcp --http [--port <n>] [--host <addr>]
                                      single user over HTTP with MCP_HTTP_TOKEN
  garmin-mcp --web [--port <n>] [--host <addr>]
                                      multi-user web service for AI apps (each user pastes a
                                      personal key on the sign-in page). Configure with
                                      PUBLIC_URL, DATA_DIR, MASTER_KEY, TRUST_PROXY, ADMIN_EMAIL,
                                      ADMIN_PASSWORD, and optionally SMTP_URL, NOTIFY_FROM,
                                      SENT_IMAP_URL, SENT_IMAP_MAILBOX. Web analytics of the
                                      website pages (off by default): MATOMO_SITE_ID, MATOMO_URL,
                                      MATOMO_JS, MATOMO_PHP; MATOMO_TRACK_MCP=true (with an
                                      optional MATOMO_TOKEN for IP addresses) also reports the
                                      use of the MCP endpoint; MATOMO_USER_ID=true sends the
                                      sign-in email address as Matomo User ID.
  garmin-mcp --help | --version

Personal API key (created once on connect.garmin.com, settings, personal API token; shown only
once, and it expires after 30, 90, 180 or 365 days):
  GARMIN_PERSONAL_API_KEY   Your personal API key (or GARMIN_PERSONAL_API_KEY_FILE)
  GARMIN_TOKEN_CACHE        File that keeps the current token between runs (mode 0600),
                            for example ~/.config/garmin-mcp/token.json. --login writes it;
                            without it the key is exchanged on every start. Default: none
  GARMIN_UNITS              metric (default) | imperial (when your account has no setting)
  GARMIN_READ_ONLY          true to hide the export tool (default false; the API is read-only anyway)
  GARMIN_TIMEZONE           IANA time zone of your dates (default: TZ, else the system time zone)
  GARMIN_CALLS_PER_MINUTE   Garmin requests per minute for this process (default 10, Garmin's
                            Personal API limit; 0 = no limit)
  GARMIN_CALLS_PER_USER_PER_DAY
                            Garmin requests per user per day (default: no limit here, 100 with
                            --web; 0 = no limit)
  GARMIN_CALLS_PER_USER_PER_WEEK
                            Garmin requests per user in any 7 days (default: no limit here, 100
                            with --web; 0 = no limit)

HTTP mode (--http):
  MCP_HTTP_TOKEN            Bearer token required on every request (or MCP_HTTP_TOKEN_FILE)
  MCP_HTTP_HOST             Address to listen on (default 127.0.0.1)
  MCP_HTTP_PORT             Port (default 3000)
  MCP_HTTP_ALLOWED_HOSTS, MCP_HTTP_ALLOWED_ORIGINS
                            Extra Host header values and browser origins to accept

Operator only (tests against a mock Garmin API): GARMIN_API_URL.

Heart rate, sleep and recovery values come from the watch and are not medical advice.
See README.md for every option.`;

interface ParsedArgs {
  cli: CliOverrides;
  check: boolean;
  login: boolean;
  web: boolean;
}

function parseArgs(argv: string[]): ParsedArgs {
  const cli: CliOverrides = {};
  let check = false;
  let login = false;
  let web = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${arg} needs a value`);
      return v;
    };
    switch (arg) {
      case "--help":
      case "-h":
        process.stdout.write(`${HELP}\n`);
        process.exit(0);
        break;
      case "--version":
      case "-v":
        process.stdout.write(`${VERSION}\n`);
        process.exit(0);
        break;
      case "--http":
        cli.transport = "http";
        break;
      case "--web":
        web = true;
        break;
      case "--stdio":
        cli.transport = "stdio";
        break;
      case "--port":
        cli.port = Number(next());
        if (!Number.isInteger(cli.port) || cli.port <= 0 || cli.port > 65535) throw new Error("--port must be a valid port");
        break;
      case "--host":
        cli.host = next();
        break;
      case "--check":
        check = true;
        break;
      case "--login":
        login = true;
        break;
      default:
        throw new Error(`Unknown argument: ${arg}. Use --help for usage.`);
    }
  }
  if (login && (check || web || cli.transport)) throw new Error("--login cannot be combined with --check, --web, --http or --stdio.");
  // --check tests the single-user settings and exits; --web would start the web service instead.
  if (web && (check || cli.transport)) throw new Error("--web cannot be combined with --check, --http or --stdio.");
  return { cli, check, login, web };
}

// Every log line goes through oneLine: some lines carry text a stranger chose (an argument's name,
// an error message), and a line break or a terminal escape in it could fake or hide a server message.
function log(message: string): void {
  process.stderr.write(`[garmin-mcp] ${oneLine(message)}\n`);
}

async function main(): Promise<void> {
  let parsed: ParsedArgs;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (error) {
    log((error as Error).message);
    process.exit(2);
  }

  if (parsed.login) {
    await runLoginCommand();
    return;
  }

  // MCP_TRANSPORT=web applies unless another mode was chosen explicitly on the command line.
  const envWeb = (process.env.MCP_TRANSPORT ?? "").trim().toLowerCase() === "web" && !parsed.check && !parsed.cli.transport;
  if (parsed.web || envWeb) {
    await runWeb(parsed.cli);
    return;
  }

  let config: AppConfig;
  try {
    // --check does not serve anything: ignore MCP_TRANSPORT (which may say "web").
    const cli = parsed.check ? { ...parsed.cli, transport: parsed.cli.transport ?? ("stdio" as const) } : parsed.cli;
    config = loadConfig(process.env, cli, (w) => log(`warning: ${w}`));
  } catch (error) {
    log(`configuration error: ${(error as Error).message}`);
    process.exit(1);
  }
  // Log lines never hold secrets or e-mail addresses (DESIGN.md section 9).
  const safeLog = (m: string) => log(redactForLog(m, config.secrets));
  const services = createServices(config, { log: safeLog });

  if (parsed.check) {
    let info: Record<string, unknown>;
    try {
      info = await accountInfo(config, services, true);
    } catch (error) {
      info = { connected: false, check: { ok: false, error: describeError(error) } };
    }
    const result = { version: VERSION, config: describeConfig(config), account: info };
    process.stdout.write(`${redact(JSON.stringify(result, null, 2), config.secrets)}\n`);
    await closeServices(services);
    const ok = (info.check as { ok?: boolean } | undefined)?.ok === true;
    process.exit(ok ? 0 : 1);
  }

  let shuttingDown = false;
  const shutdown = async (code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    await closeServices(services).catch(() => undefined);
    process.exit(code);
  };
  process.on("SIGINT", () => void shutdown(0));
  process.on("SIGTERM", () => void shutdown(0));

  if (config.transport === "http") {
    const httpServer = await startHttpServer({
      settings: config.http,
      createMcpServer: () => createMcpServer(config, services, safeLog),
      log: safeLog,
    });
    process.on("exit", () => httpServer.close());
    if (!config.http.token) safeLog("warning: no MCP_HTTP_TOKEN set; only use this on a trusted machine");
    return;
  }

  // Shut down when the connection ends (stdin closed, stdout broken, or the pinned server closed
  // it), not on a server's onclose: serveStdio also closes the server/discover probe it discards
  // when the client then falls back to initialize.
  class ExitOnCloseTransport extends StdioServerTransport {
    override async close(): Promise<void> {
      await super.close();
      void shutdown(0);
    }
  }
  serveStdio(() => createMcpServer(config, services, safeLog), { transport: new ExitOnCloseTransport() });
  safeLog(
    `ready (stdio). Garmin, units ${config.units}, time zone ${config.timeZone}${config.readOnly ? " [read-only]" : ""}${services.activity ? "" : " [no personal key: set GARMIN_PERSONAL_API_KEY]"}`,
  );
}

/** garmin-mcp --login (DESIGN.md section 7): exchange the key, check the connection, save the token. */
async function runLoginCommand(): Promise<void> {
  let config: AppConfig;
  try {
    config = loadLoginConfig(process.env, (w) => log(`warning: ${w}`));
  } catch (error) {
    log(`configuration error: ${(error as Error).message}`);
    process.exit(1);
  }
  const stop = () => {
    log("login stopped.");
    process.exit(130);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    const result = await runLogin(config, { print: (line) => process.stderr.write(`${line}\n`) });
    log(`Garmin is connected${result.displayName ? ` as ${result.displayName}` : ""}. The token is saved in ${result.tokenCache}; use the same GARMIN_TOKEN_CACHE when you start the server.`);
    process.exit(0);
  } catch (error) {
    const text = error instanceof UserFacingError ? error.message : describeError(error);
    log(`login failed: ${redactForLog(text, config.secrets)}`);
    process.exit(1);
  }
}

async function runWeb(cli: CliOverrides): Promise<void> {
  // node:sqlite prints an ExperimentalWarning on Node 22; it is stable enough for this use.
  const emitWarning = process.emitWarning.bind(process);
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    const text = typeof warning === "string" ? warning : warning.message;
    if (/SQLite is an experimental feature/.test(text)) return;
    return (emitWarning as (...args: unknown[]) => void)(warning, ...rest);
  }) as typeof process.emitWarning;
  const { startWebServer, webOptionsFromEnv } = await import("./web/server.js");
  let options;
  try {
    options = webOptionsFromEnv(process.env, { ...(cli.host ? { host: cli.host } : {}), ...(cli.port !== undefined ? { port: cli.port } : {}) }, log);
  } catch (error) {
    log(`configuration error: ${(error as Error).message}`);
    process.exit(1);
  }
  const { server, web } = await startWebServer(options);
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    server.close();
    server.closeAllConnections?.();
    void web.close().finally(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error) => {
  log(`fatal: ${(error as Error).stack ?? String(error)}`);
  process.exit(1);
});
