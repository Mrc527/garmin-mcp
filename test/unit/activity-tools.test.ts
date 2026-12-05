/**
 * The 12 activity tools (docs/DESIGN.md section 6, except garmin_account_info): their
 * registration, the values their schemas accept, the shape of their answers, and what happens
 * when the backend fails. Everything runs on the demo backend or a recording fake: nothing
 * reaches the network.
 */
import { McpServer } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActivityService } from "../../src/activity/service.js";
import { registerActivityTools } from "../../src/activity/tools.js";
import type { ActivityBackend, WireActivity } from "../../src/activity/types.js";
import type { AppConfig } from "../../src/config.js";
import { DemoActivityBackend, DemoActivityStore } from "../../src/demo/activity.js";
import type { ToolContext } from "../../src/tooling.js";
import { addDays } from "../../src/util/dates.js";
import { connectClient } from "../helpers/mcp-client.js";

// Invented test data only.
const NOW = Date.parse("2026-11-10T09:00:00Z");
const TZ = "Europe/Zurich";
const SECRET = "invented-personal-key-value";

const TOOLS = [
  "garmin_list_workouts",
  "garmin_get_workout",
  "garmin_workout_stats",
  "garmin_export_workout_fit",
  "garmin_daily_activity",
  "garmin_sleep",
  "garmin_stress",
  "garmin_body_battery",
  "garmin_heart_rate",
  "garmin_hrv",
  "garmin_weight",
  "garmin_fitness_age",
];

/** Records every backend operation it is asked to run, then delegates. */
function recording(backend: ActivityBackend): ActivityBackend & { ops: string[] } {
  const ops: string[] = [];
  const rec = <K extends keyof ActivityBackend>(name: K) =>
    ((instance: ActivityBackend) => {
      const original = instance[name] as unknown as (...args: unknown[]) => unknown;
      return (...args: unknown[]) => {
        ops.push(name);
        return (original as (...a: unknown[]) => unknown).apply(instance, args);
      };
    }) as never;
  const out = Object.create(Object.getPrototypeOf(backend)) as ActivityBackend;
  Object.assign(out, backend);
  for (const name of ["listActivities", "getActivity", "getActivityWorkouts", "downloadActivity", "dailySummaries", "sleep", "steps", "stress", "heartRate", "bodyBattery", "hrv", "weight", "fitnessAge", "vo2max"] as const) {
    out[name] = rec(name)(backend);
  }
  return Object.assign(out, { ops });
}

interface Connected {
  client: Awaited<ReturnType<typeof connectClient>>;
  logs: string[];
  ops: string[];
}

async function connect(opts: { readOnly?: boolean; backend?: ActivityBackend & { ops: string[] }; maxScanRequests?: number } = {}): Promise<Connected> {
  const backend = (opts.backend ?? recording(new DemoActivityBackend(new DemoActivityStore({ now: () => NOW, timeZone: TZ })))) as ActivityBackend & { ops: string[] };
  const server = new McpServer({ name: "garmin-mcp-test", version: "0.0.0" });
  const config = { readOnly: opts.readOnly ?? false, secrets: [SECRET] } as unknown as AppConfig;
  const logs: string[] = [];
  const ctx: ToolContext = { server, config, log: (m) => logs.push(m) };
  const service = new ActivityService(backend, {
    readOnly: opts.readOnly ?? false,
    units: "metric",
    timeZone: TZ,
    now: () => NOW,
    ...(opts.maxScanRequests !== undefined ? { maxScanRequests: opts.maxScanRequests } : {}),
  });
  registerActivityTools(ctx, service);
  const client = await connectClient(server, "test-client");
  return { client, logs, ops: backend.ops };
}

function text(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content.find((c) => c.type === "text")?.text ?? "";
}

function demo(): DemoActivityBackend {
  return new DemoActivityBackend(new DemoActivityStore({ now: () => NOW, timeZone: TZ }));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("activity tools", () => {
  it("registers every tool of DESIGN section 6 except garmin_account_info, with annotations", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOLS].sort());
    for (const tool of tools) {
      expect(tool.annotations, tool.name).toEqual({
        title: tool.title,
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
      expect(tool.title, tool.name).toBeTruthy();
      expect(tool.description!.length, tool.name).toBeGreaterThan(80);
      // Writing rules: no em dash anywhere the AI app reads.
      expect(JSON.stringify(tool), tool.name).not.toContain(String.fromCharCode(0x2014));
    }
  });

  it("describes accepted values, units and limits", async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    const props = (name: string) => (byName[name]!.inputSchema.properties as Record<string, { description?: string; enum?: string[] }>) ?? {};
    expect(byName.garmin_list_workouts!.description).toMatch(/last 30 days/);
    expect(props("garmin_list_workouts").limit!.description).toMatch(/1-100 \(default 20\)/);
    expect(props("garmin_list_workouts").sport!.description).toMatch(/run.*trail.*bike.*open water/);
    expect(byName.garmin_workout_stats!.description).toMatch(/last 365 days/);
    expect(byName.garmin_workout_stats!.description).toMatch(/2000/);
    expect(props("garmin_workout_stats").group_by!.enum).toEqual(["none", "week", "month", "year", "sport"]);
    expect(byName.garmin_daily_activity!.description).toMatch(/At most 365 days per call/);
    expect(props("garmin_daily_activity").to!.description).toMatch(/365 days in all/);
    expect(byName.garmin_sleep!.description).toMatch(/At most 92 days per call/);
    expect(props("garmin_sleep").to!.description).toMatch(/92 days in all, so at most 91 days after from/);
    expect(props("garmin_get_workout").activity_id!.description).toMatch(/from garmin_list_workouts/);
    expect(byName.garmin_export_workout_fit!.description).toMatch(/20 MB/);
    expect(props("garmin_fitness_age").date!.description).toMatch(/Default: today/);
  });

  it("refuses unknown argument names (strict arguments)", async () => {
    const backend = demo();
    const store = backend.store;
    const id = store.activities()[0]!.detail.activityId!;
    const from = store.firstDate;
    const to = store.lastDate;
    const valid: Record<string, Record<string, unknown>> = {
      garmin_list_workouts: {},
      garmin_get_workout: { activity_id: id },
      garmin_workout_stats: {},
      garmin_export_workout_fit: { activity_id: id },
      garmin_daily_activity: { from, to },
      garmin_sleep: { from, to },
      garmin_stress: { from, to },
      garmin_body_battery: { from, to },
      garmin_heart_rate: { from, to },
      garmin_hrv: { from, to },
      garmin_weight: { from, to },
      garmin_fitness_age: { date: to },
    };
    const { client } = await connect({ backend: recording(backend) });
    for (const [name, args] of Object.entries(valid)) {
      const result = await client.callTool({ name, arguments: { ...args, colour: "red" } });
      expect(result.isError, name).toBe(true);
      expect(text(result), name).toMatch(/colour/);
    }
  });

  it("answers compact JSON with the call's units", async () => {
    const store = demo().store;
    const id = store.activities()[0]!.detail.activityId!;
    const { client } = await connect();
    const from = store.firstDate;
    const to = store.lastDate;
    const list = JSON.parse(text((await client.callTool({ name: "garmin_list_workouts", arguments: { from, to } })) as { content: Array<{ type: string; text?: string }> }));
    expect(list).toMatchObject({ from, to, units: { distance: "km" } });
    expect(list.count).toBe(list.activities.length);
    expect(list.count).toBeGreaterThan(0);
    const imperial = JSON.parse(text((await client.callTool({ name: "garmin_list_workouts", arguments: { from, to, units: "imperial" } })) as { content: Array<{ type: string; text?: string }> }));
    expect(imperial.units).toMatchObject({ distance: "mi" });
    const workout = JSON.parse(text((await client.callTool({ name: "garmin_get_workout", arguments: { activity_id: String(id) } })) as { content: Array<{ type: string; text?: string }> }));
    expect(workout).toMatchObject({ activity_id: id, units: { distance: "km" } });
    const daily = JSON.parse(text((await client.callTool({ name: "garmin_daily_activity", arguments: { from: to, to } })) as { content: Array<{ type: string; text?: string }> }));
    expect(daily.days).toHaveLength(1);
    expect(daily.days[0].date).toBe(to);
    const sleep = JSON.parse(text((await client.callTool({ name: "garmin_sleep", arguments: { from, to } })) as { content: Array<{ type: string; text?: string }> }));
    expect(sleep.count).toBe(sleep.sleeps.length);
    expect(sleep.count).toBeGreaterThan(0);
  });

  it("sends the exported file as an embedded resource after a short JSON text", async () => {
    const id = demo().store.activities()[0]!.detail.activityId!;
    const { client } = await connect();
    const result = (await client.callTool({ name: "garmin_export_workout_fit", arguments: { activity_id: id } })) as { content: Array<Record<string, unknown>> };
    expect(result.isError).toBeFalsy();
    expect(result.content).toHaveLength(2);
    expect(result.content[0]!.type).toBe("text");
    expect(JSON.parse(String(result.content[0]!.text))).toEqual({ activity_id: id, bytes: expect.any(Number), file_name: `garmin-activity-${id}.zip` });
    expect(result.content[1]).toMatchObject({
      type: "resource",
      resource: { uri: `garmin://activities/${id}.zip`, mimeType: "application/zip" },
    });
    expect((result.content[1]!.resource as { blob: string }).blob).toMatch(/^[A-Za-z0-9+/=]+$/);
  });

  it("hides only the file export on a read-only account (a download, switchable off; the rest are reads)", async () => {
    const { client } = await connect({ readOnly: true });
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(TOOLS.filter((n) => n !== "garmin_export_workout_fit").sort());
    expect((await client.listTools()).tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
  });

  it("refuses a non-numeric activity id before calling Garmin", async () => {
    const backend = recording(demo());
    const { client } = await connect({ backend });
    for (const bad of ["Morning_Run", 0, "12345.5"]) {
      const result = (await client.callTool({ name: "garmin_get_workout", arguments: { activity_id: bad } })) as { isError?: boolean; content: Array<{ text?: string }> };
      expect(result.isError, String(bad)).toBe(true);
      expect(text(result), String(bad)).toMatch(/activity_id/);
    }
    expect(backend.ops).toEqual([]);
  });

  it("reports a missing activity as Garmin does, without the other tools running", async () => {
    const backend = recording(demo());
    const { client } = await connect({ backend });
    const result = await client.callTool({ name: "garmin_get_workout", arguments: { activity_id: 99_999_999 } });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/Garmin has no activity with the id 99999999/);
    expect(backend.ops).toEqual(["getActivity"]);
  });

  it("turns backend errors into tool errors, with the secret redacted from the answer and the log", async () => {
    const backend = recording(demo());
    vi.spyOn(backend, "getActivity").mockImplementation(async () => {
      throw new Error(`upstream answered 401: Authorization: ApiKey ${SECRET}`);
    });
    const { client, logs } = await connect({ backend });
    const id = backend.store.activities()[0]!.detail.activityId!;
    const result = await client.callTool({ name: "garmin_get_workout", arguments: { activity_id: id } });
    expect(result.isError).toBe(true);
    expect(text(result)).not.toContain(SECRET);
    expect(logs.join("\n")).not.toContain(SECRET);
  });

  it("reads a range of at most 92 days for sleep, and says so when it is wider", async () => {
    const store = demo().store;
    const to = store.lastDate;
    const { client } = await connect();
    const result = await client.callTool({ name: "garmin_sleep", arguments: { from: addDays(to, -200), to } });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/92/);
  });

  it("stops an activity scan at maxScanRequests and says what is missing", async () => {
    const store = demo().store;
    const base = store.activities();
    // A backend that always answers a full page of 100 with new ids: the scan can never end.
    const page: WireActivity[] = Array.from({ length: 100 }, (_, i) => ({ ...structuredClone(base[i % base.length]!.wire), activityId: 10_000_000 + i }));
    let calls = 0;
    const backend = recording(demo());
    backend.listActivities = async () => {
      calls++;
      return page.map((a) => structuredClone(a));
    };
    const { client } = await connect({ backend, maxScanRequests: 2 });
    const result = await client.callTool({ name: "garmin_workout_stats", arguments: { from: store.firstDate, to: store.lastDate } });
    expect(result.isError).toBeFalsy();
    const stats = JSON.parse(text(result));
    expect(stats.count).toBe(100);
    expect(stats.note).toMatch(/more than 2 Garmin requests one call may send/);
    expect(calls).toBe(2);
  });
});
