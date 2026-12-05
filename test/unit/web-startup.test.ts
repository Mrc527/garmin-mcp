/**
 * Settings the web service checks when it starts, and the deploy files that feed them.
 */
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { VERSION } from "../../src/version.js";
import { operatorOverrides } from "../../src/web/accounts.js";
import { createWebApp, webOptionsFromEnv } from "../../src/web/server.js";
import { DEFAULT_ENDPOINTS } from "../../src/garmin/endpoints.js";

const env = (extra: Record<string, string>) => ({ PUBLIC_URL: "https://garmin.example.com", ...extra });
const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
/** The old model's shared app keys: no such variables exist for the Personal API model. */
const KEYS = { GARMIN_CLIENT_ID: "invented-client", GARMIN_CLIENT_SECRET: "invented-secret-value", GARMIN_SUBSCRIPTION_KEY: "0123456789abcdef0123456789abcdef" };

describe("the operator's Garmin settings", () => {
  it("keeps only the host override as operator settings, checked at startup", () => {
    // The old shared-key variables are ignored: every user brings their own personal key, so there
    // is nothing to read, refuse or store at the operator level.
    const opts = webOptionsFromEnv(env({ ...KEYS, GARMIN_API_URL: "http://127.0.0.1:9/cloudapi" }), {}, () => {});
    expect(opts.operator).toEqual({ GARMIN_API_URL: "http://127.0.0.1:9/cloudapi" });
    // The keys never travel in the operator settings.
    expect(JSON.stringify(opts.operator)).not.toContain("invented-secret-value");
    expect(() => webOptionsFromEnv(env({ GARMIN_API_URL: "http://api.example.com" }), {}, () => {})).toThrow(/GARMIN_API_URL must use https/);
    expect(operatorOverrides({ GARMIN_API_URL: " " })).toEqual({});
    expect(operatorOverrides({ ...KEYS })).toEqual({});
  });

  it("talks to the production Personal API without an override, and to the host override with one", async () => {
    const web = await createWebApp({ publicUrl: new URL("http://127.0.0.1:1"), host: "127.0.0.1", port: 0, dataDir: ":memory:", operator: {}, log: () => {} });
    try {
      expect(web.ctx.operator).toEqual({});
      expect(web.ctx.garminEndpoints).toEqual({ ...DEFAULT_ENDPOINTS });
      expect(web.ctx.pool.endpoints).toEqual({ ...DEFAULT_ENDPOINTS });
    } finally {
      await web.close();
    }
    // With the host override (as tests do against a local mock): the users' keys go there.
    const configured = await createWebApp({ publicUrl: new URL("http://127.0.0.1:1"), host: "127.0.0.1", port: 0, dataDir: ":memory:", operator: { ...KEYS, GARMIN_API_URL: "http://127.0.0.1:2" }, log: () => {} });
    try {
      expect(configured.ctx.operator).toEqual({ GARMIN_API_URL: "http://127.0.0.1:2" });
      expect(configured.ctx.garminEndpoints.apiUrl).toBe("http://127.0.0.1:2");
      expect(JSON.stringify(configured.ctx.operator)).not.toContain("invented-secret-value");
    } finally {
      await configured.close();
    }
  });
});

describe("the listening port", () => {
  it("treats an empty PORT as not set", () => {
    expect(webOptionsFromEnv(env({ PORT: "" }), {}, () => {}).port).toBe(3000);
    expect(webOptionsFromEnv(env({ PORT: " ", MCP_HTTP_PORT: "4000" }), {}, () => {}).port).toBe(4000);
    expect(webOptionsFromEnv(env({ PORT: "5000", MCP_HTTP_PORT: "4000" }), {}, () => {}).port).toBe(5000);
    expect(webOptionsFromEnv(env({ PORT: "" }), { port: 6000 }, () => {}).port).toBe(6000);
    expect(() => webOptionsFromEnv(env({ PORT: "abc" }), {}, () => {})).toThrow(/PORT must be a valid port/);
  });
});

describe("the Garmin call limits", () => {
  it("default to 10 per minute, 100 per user per day and 100 per user in 7 days, and can be changed or turned off", () => {
    expect(webOptionsFromEnv(env({}), {}, () => {}).callLimits).toEqual({ perMinute: 10, perUserPerDay: 100, perUserPerWeek: 100 });
    expect(
      webOptionsFromEnv(env({ GARMIN_CALLS_PER_MINUTE: "", GARMIN_CALLS_PER_USER_PER_DAY: "", GARMIN_CALLS_PER_USER_PER_WEEK: "" }), {}, () => {}).callLimits,
    ).toEqual({ perMinute: 10, perUserPerDay: 100, perUserPerWeek: 100 });
    expect(
      webOptionsFromEnv(env({ GARMIN_CALLS_PER_MINUTE: "30", GARMIN_CALLS_PER_USER_PER_DAY: "0", GARMIN_CALLS_PER_USER_PER_WEEK: "0" }), {}, () => {}).callLimits,
    ).toEqual({ perMinute: 30, perUserPerDay: 0, perUserPerWeek: 0 });
    expect(() => webOptionsFromEnv(env({ GARMIN_CALLS_PER_USER_PER_DAY: "many" }), {}, () => {})).toThrow(/GARMIN_CALLS_PER_USER_PER_DAY/);
  });
});

describe("the administrator from ADMIN_EMAIL and ADMIN_PASSWORD", () => {
  it("is not created with the password an earlier example file had", async () => {
    const opts = { publicUrl: new URL("http://127.0.0.1:1"), host: "127.0.0.1", port: 0, dataDir: ":memory:", operator: {}, log: () => {} };
    await expect(createWebApp({ ...opts, adminEmail: "admin@example.com", adminPassword: "change-me-to-a-long-password" })).rejects.toThrow(/example value/);
    const web = await createWebApp({ ...opts, adminEmail: "admin@example.com", adminPassword: "a long password of my own" });
    try {
      expect(web.ctx.store.getUserByEmail("admin@example.com")?.isAdmin).toBe(true);
    } finally {
      await web.close();
    }
  });
});

describe("/healthz", () => {
  it("reports the commit and the CI run of the image (REVISION, BUILD) when it has them", async () => {
    const fromEnv = webOptionsFromEnv(env({ REVISION: " 0123456789abcdef0123456789abcdef01234567 ", BUILD: " 123.2 " }), {}, () => {});
    expect([fromEnv.revision, fromEnv.build]).toEqual(["0123456789abcdef0123456789abcdef01234567", "123.2"]);
    // The Dockerfile sets both to an empty value when the build passes none.
    const empty = webOptionsFromEnv(env({ REVISION: "", BUILD: "" }), {}, () => {});
    expect([empty.revision, empty.build]).toEqual([undefined, undefined]);
    const opts = { publicUrl: new URL("http://127.0.0.1:1"), host: "127.0.0.1", port: 0, dataDir: ":memory:", operator: {}, log: () => {} };
    for (const revision of [undefined, "0123456789abcdef0123456789abcdef01234567"]) {
      const web = await createWebApp({ ...opts, ...(revision ? { revision, build: "123.2" } : {}) });
      const server = web.app.listen(0, "127.0.0.1");
      try {
        await new Promise<void>((resolve) => server.once("listening", resolve));
        const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/healthz`);
        expect(await res.json()).toEqual(revision ? { status: "ok", version: VERSION, revision, build: "123.2" } : { status: "ok", version: VERSION });
      } finally {
        await new Promise((resolve) => server.close(resolve));
        await web.close();
      }
    }
  });
});

describe("deploy files", () => {
  it("put deploy/server and the commit into the image, for pull deploys", () => {
    const ignore = read(".dockerignore").split("\n");
    expect(ignore).not.toContain("deploy");
    expect(ignore).toContain("deploy/*");
    expect(ignore).toContain("!deploy/server");
    const dockerfile = read("Dockerfile");
    const final = dockerfile.slice(dockerfile.lastIndexOf("\nFROM "));
    expect(final).toContain("COPY deploy/server ./deploy/server");
    expect(final).toMatch(/^ARG REVISION=""$/m);
    expect(final).toMatch(/^ARG BUILD=""$/m);
    expect(final).toMatch(/^ENV REVISION=\$REVISION \\\n {4}BUILD=\$BUILD$/m);
    // Every build in CI passes the commit and the run, so the published image is the one tested.
    const ci = read(".github/workflows/ci.yml");
    expect(ci.match(/build-args: \|\n {12}REVISION=\$\{\{ github\.sha \}\}\n {12}BUILD=\$\{\{ github\.run_id \}\}\.\$\{\{ github\.run_attempt \}\}\n/g)).toHaveLength(3);
    expect(ci).toContain('echo "build=$GITHUB_RUN_ID.$GITHUB_RUN_ATTEMPT" >>"$GITHUB_OUTPUT"');
  });

  it("install in pull mode the files the SSH deploy copies", () => {
    const copied = read(".github/scripts/ssh-deploy.sh").match(/tar -C deploy\/server -cf - (.+) \|/)?.[1].split(" ");
    const installed = read("deploy/server/pull-deploy.sh").match(/^FILES=\((.+)\)$/m)?.[1].split(" ");
    expect(copied).toBeDefined();
    expect(installed?.sort()).toEqual(copied?.sort());
    expect(copied).toContain("pull-deploy.sh");
  });

  it("keep SSH deploys unless DEPLOY_MODE is pull, and roll back only over SSH", () => {
    const ci = read(".github/workflows/ci.yml");
    expect(ci.match(/DEPLOY_MODE: \$\{\{ vars\.DEPLOY_MODE \|\| 'ssh' \}\}/g)).toHaveLength(2);
    expect(ci).toContain(`run: .github/scripts/ssh-deploy.sh wait-revision "https://$DOMAIN" "$GITHUB_SHA" "$BUILD"`);
    expect(ci).toContain("BUILD: ${{ needs.image.outputs.build }}");
    expect(ci).toContain("DOMAIN: ${{ vars.GARMIN_DOMAIN || 'garmin.mcp.visin.ch' }}");
    expect(ci).toContain("run: ./pull-deploy.sh rollback");
  });

  it("pass the Garmin call limits to the service, no shared credentials, and name the Compose project", () => {
    for (const path of ["deploy/docker-compose.yml", "deploy/server/compose.yml"]) {
      const compose = read(path);
      for (const name of ["GARMIN_CALLS_PER_MINUTE", "GARMIN_CALLS_PER_USER_PER_DAY", "GARMIN_CALLS_PER_USER_PER_WEEK"]) {
        // Unset in .env: Compose passes an empty value, which the service reads as "use the default".
        expect(compose, `${path}: ${name}`).toContain(`${name}: \${${name}:-}`);
      }
      // The old model's shared credentials and the OAuth redirect: gone from the deployment.
      for (const name of ["GARMIN_CLIENT_ID", "GARMIN_CLIENT_SECRET", "GARMIN_SUBSCRIPTION_KEY", "GARMIN_REFRESH_TOKEN", "GARMIN_REDIRECT_URI", "GARMIN_OAUTH_URL"]) {
        expect(compose, `${path}: ${name}`).not.toContain(name);
      }
      expect(compose, path).toMatch(/^name: garmin-mcp$/m);
    }
  });

  it("explain the Garmin call limits with the defaults the service uses, and set none", () => {
    // What an empty value (as Compose passes an unset one) turns into.
    const limits = webOptionsFromEnv(env({ GARMIN_CALLS_PER_MINUTE: "", GARMIN_CALLS_PER_USER_PER_DAY: "", GARMIN_CALLS_PER_USER_PER_WEEK: "" }), {}, () => {}).callLimits!;
    for (const path of ["deploy/.env.example", "deploy/server/.env.example"]) {
      const text = read(path);
      for (const name of ["GARMIN_CALLS_PER_MINUTE", "GARMIN_CALLS_PER_USER_PER_DAY", "GARMIN_CALLS_PER_USER_PER_WEEK"]) {
        // Commented out: the defaults apply until the operator sets a value.
        expect(text, `${path}: ${name}`).toMatch(new RegExp(`^#${name}=$`, "m"));
        expect(text, `${path}: ${name}`).not.toMatch(new RegExp(`^${name}=`, "m"));
      }
      // The comment as one line of text (it is wrapped at about 100 characters).
      const comment = text.replace(/\n# ?/g, " ");
      expect(comment, path).toContain(`GARMIN_CALLS_PER_MINUTE counts the requests of the whole service in any 60 seconds (default ${limits.perMinute})`);
      expect(comment, path).toContain(`GARMIN_CALLS_PER_USER_PER_DAY caps each user per UTC day (default ${limits.perUserPerDay})`);
      expect(comment, path).toContain(`GARMIN_CALLS_PER_USER_PER_WEEK caps each user in any 7 days (default ${limits.perUserPerWeek})`);
      expect(comment, path).toContain("0 means no limit;");
      expect(comment, path).toContain("empty means the default.");
      // The Personal API model: the users' own keys, no shared subscription.
      expect(comment, path).toContain("The Personal API does not publish its limits");
    }
  });

  it("publish no port of the service on the server: the proxy reaches it over a Docker network", () => {
    const compose = read("deploy/server/compose.yml");
    const service = compose.slice(compose.indexOf("\n  garmin-mcp:"), compose.indexOf("\n  caddy:"));
    expect(service).toContain("image: ${GARMIN_MCP_IMAGE");
    expect(service).not.toMatch(/^\s+ports:/m);
    // Only the answer "host" in setup-server.sh publishes one, in compose.override.yml.
    const setup = read("deploy/server/setup-server.sh");
    expect(setup).toContain('"${BIND_ADDRESS:-127.0.0.1}:${HOST_PORT:-3000}:3000"');
    expect(setup).toContain("traefik.http.routers.garmin-mcp.rule=Host(");
    expect(read("deploy/server/.env.example")).not.toMatch(/^HOST_PORT=/m);
  });

  it("ship no administrator password and no shared Garmin credentials", () => {
    for (const path of ["deploy/.env.example", "deploy/server/.env.example"]) {
      const text = read(path);
      expect(text, path).toMatch(/^ADMIN_EMAIL=$/m);
      expect(text, path).toMatch(/^ADMIN_PASSWORD=$/m);
      expect(text, path).not.toContain("change-me");
      // The service holds no shared Garmin credentials: every user pastes their own personal key.
      for (const name of ["GARMIN_CLIENT_ID", "GARMIN_CLIENT_SECRET", "GARMIN_SUBSCRIPTION_KEY", "GARMIN_REFRESH_TOKEN", "GARMIN_OAUTH_URL", "GARMIN_REDIRECT_URI"]) {
        expect(text, `${path}: ${name}`).not.toContain(name);
      }
      // And it says so, so an operator does not look for key variables.
      expect(text, path).toContain("no shared Garmin credentials");
    }
  });
});
