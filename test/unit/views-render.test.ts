// @vitest-environment happy-dom
/**
 * views/src/views.ts rendering the real tool answers of the demo account, and calling tools the
 * way a host forwards them. Invented data only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../../src/config.js";
import { DemoActivityStore } from "../../src/demo/activity.js";
import { createServices } from "../../src/server.js";
import { jsonResult } from "../../src/tooling.js";
import type { ToolResultLike } from "../../views/src/model.js";
import { renderView, type CallTool } from "../../views/src/views.js";

// Invented test data only.
const ENV = { GARMIN_PERSONAL_API_KEY: "a1b2c3d4e5f60718293a4b5c6d7e8f901234567890abcdef1234567890abcdef12", GARMIN_TIMEZONE: "Europe/Zurich" };
const activity = () => createServices(loadConfig(ENV), { demo: new DemoActivityStore() }).activity!;

/** The answer of a tool, as the tool returns it (JSON text). */
const answer = (data: unknown) => jsonResult(data) as ToolResultLike;

/** A host that forwards view tool calls to the demo account and records them. */
function demoHost() {
  const service = activity();
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const callTool: CallTool = async (name, args) => {
    calls.push({ name, args });
    if (name !== "garmin_get_workout") throw new Error(`unexpected tool ${name}`);
    return answer(await service.getWorkout(args as never));
  };
  return { service, calls, callTool };
}

// The demo data follows the calendar: on some days the listed weeks hold no swim.
vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-21T12:00:00Z") });

let root: HTMLElement;
beforeEach(() => {
  document.body.innerHTML = "";
  root = document.createElement("main");
  document.body.append(root);
});

const text = () => root.textContent ?? "";
const until = async (check: () => boolean) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(check()).toBe(true);
};

/** The fact sections and their labels, by section title. */
const sections = () =>
  Object.fromEntries([...root.querySelectorAll("section.facts")].map((sec) => [sec.getAttribute("aria-label"), [...sec.querySelectorAll("dt")].map((d) => d.textContent)]));

describe("workouts view", () => {
  it("lists the activities and opens one with a tool call, then goes back", async () => {
    const host = demoHost();
    const list = (await host.service.listWorkouts({ limit: 5 })) as { activities: Array<{ activity_id: number; sport: string; name?: string }> };
    renderView("workouts", answer(list), root, host.callTool);
    const rows = [...root.querySelectorAll<HTMLButtonElement>("button.workout-row")];
    expect(rows).toHaveLength(5);
    const first = list.activities[0]!;
    expect(rows[0]!.textContent).toContain(first.sport);

    rows[0]!.click();
    await until(() => root.querySelector("h2")?.textContent !== "Workouts" && !text().includes("Loading"));
    // In the units of the list's answer.
    expect(host.calls).toEqual([{ name: "garmin_get_workout", args: { activity_id: first.activity_id, units: "metric" } }]);
    expect(root.querySelector("h2")!.textContent).toBe(first.name ?? first.sport);
    expect(text()).toContain("Duration");

    root.querySelector<HTMLButtonElement>("button.back")!.click();
    expect(root.querySelector("h2")!.textContent).toBe("Workouts");
    expect(root.querySelectorAll("button.workout-row")).toHaveLength(5);
  });

  it("shows the whole workout at once, without a load button (Garmin answers without samples)", async () => {
    const host = demoHost();
    const list = (await host.service.listWorkouts({ limit: 20 })) as { activities: Array<{ activity_id: number; sport: string }> };
    const run = list.activities.find((w) => w.sport === "Running")!;
    renderView("workouts", answer(await host.service.getWorkout({ activity_id: run.activity_id })), root, host.callTool);
    expect(root.querySelector("button.primary")).toBeNull();
    expect(root.querySelector(".route")).toBeNull();
    expect(root.querySelector(".chart")).toBeNull();
    expect(host.calls).toEqual([]);
  });

  it("shows each main sport's own sections", async () => {
    const host = demoHost();
    const list = (await host.service.listWorkouts({ limit: 100 })) as { activities: Array<{ activity_id: number; sport: string }> };
    const of = async (sport: string) => {
      const w = list.activities.find((x) => x.sport === sport)!;
      renderView("workouts", answer(await host.service.getWorkout({ activity_id: w.activity_id })), root, host.callTool);
      return sections();
    };
    const run = await of("Running");
    expect(run.Details).toEqual(expect.arrayContaining(["Steps", "Descent"]));
    expect(run.Effort).toEqual(expect.arrayContaining(["VO2max", "Perceived effort"]));
    expect(run.Conditions).toContain("Temperature");

    const ride = await of("Cycling");
    expect(ride.Details).toEqual(expect.arrayContaining(["Avg power", "Max power"]));

    const swim = await of("Open water swimming");
    expect(swim.Swim).toEqual(expect.arrayContaining(["SWOLF", "Strokes"]));
    expect(swim.Details ?? []).not.toContain("Max speed");

    const strength = await of("Strength training");
    expect(Object.keys(strength)).toEqual(["Effort"]);
  });

  it("shows the splits as a table", () => {
    const workout = {
      activity_id: 123456,
      sport: "Running",
      duration_s: 590,
      units: { distance: "km", elevation: "m", speed: "km/h", pace: "min/km" },
      splits: [
        { split: 1, duration_s: 300, distance: 1, avg_pace: "5:00 /km", avg_hr: 140 },
        { split: 2, duration_s: 290, distance: 1, avg_pace: "4:50 /km", avg_hr: 151 },
      ],
    };
    renderView("workouts", answer(workout), root, demoHost().callTool);
    const table = root.querySelector('section[aria-label="Splits"] table.laps')!;
    expect([...table.querySelectorAll("th")].map((th) => th.textContent)).toEqual(["Split", "Time", "Distance", "Pace", "Avg HR"]);
    expect([...table.querySelectorAll("tbody tr")].map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent))).toEqual([
      ["1", "5:00", "1 km", "5:00 /km", "140"],
      ["2", "4:50", "1 km", "4:50 /km", "151"],
    ]);
  });

  it("shows a failing tool call as an error, not as a crash", async () => {
    const host = demoHost();
    const failing: CallTool = vi.fn(async () => ({ isError: true, content: [{ type: "text", text: "Garmin said no." }] }));
    renderView("workouts", answer(await host.service.listWorkouts({ limit: 1 })), root, failing);
    root.querySelector<HTMLButtonElement>("button.workout-row")!.click();
    await until(() => root.querySelector(".message.error") !== null);
    expect(root.querySelector(".message.error")!.textContent).toBe("Garmin said no.");

    const throwing: CallTool = async () => {
      throw new Error("host gone");
    };
    renderView("workouts", answer(await host.service.listWorkouts({ limit: 1 })), root, throwing);
    root.querySelector<HTMLButtonElement>("button.workout-row")!.click();
    await until(() => root.querySelector(".message.error") !== null);
    expect(root.querySelector(".message.error")!.textContent).toBe("Could not load the workout: host gone");
  });

  it("opens a workout in the units of the answer", async () => {
    const host = demoHost();
    const list = (await host.service.listWorkouts({ limit: 20, sport: "Running", units: "imperial" })) as { activities: Array<{ activity_id: number }>; units: { distance: string } };
    expect(list.units.distance).toBe("mi");
    renderView("workouts", answer(list), root, host.callTool);
    expect(root.querySelector(".workout-row")!.textContent).toContain(" mi");
    root.querySelector<HTMLButtonElement>("button.workout-row")!.click();
    await until(() => root.querySelector(".tiles") !== null && !text().includes("Loading"));
    expect(host.calls[0]!.args.units).toBe("imperial");
    expect(root.querySelector(".tiles")!.textContent).toContain(" mi");
  });

  it("shows a swim's pace with its own unit", async () => {
    const host = demoHost();
    const list = (await host.service.listWorkouts({ limit: 100 })) as { activities: Array<{ activity_id: number; sport: string }> };
    const swim = list.activities.find((w) => w.sport === "Open water swimming")!;
    const detail = (await host.service.getWorkout({ activity_id: swim.activity_id })) as { avg_pace?: string };
    renderView("workouts", answer(detail), root, host.callTool);
    const pace = [...root.querySelectorAll(".tile")].find((t) => t.querySelector("dt")!.textContent === "Pace");
    if (detail.avg_pace) {
      expect(pace!.querySelector("dd")!.textContent).toBe(detail.avg_pace);
      expect(pace!.textContent).not.toContain("min/km");
    }
  });

  it("shows user text as text, never as HTML", () => {
    const evil = '<img src=x onerror="alert(1)">';
    renderView(
      "workouts",
      answer({ activities: [{ activity_id: 123456, sport: "Running", name: evil, start: "2026-11-19T07:07:48+01:00", duration_s: 60 }], units: {} }),
      root,
      demoHost().callTool,
    );
    expect(root.querySelector("img")).toBeNull();
    expect(text()).toContain(evil);
    renderView("workouts", answer({ activity_id: 654321, sport: "Running", name: evil, description: evil, duration_s: 60, units: {} }), root, demoHost().callTool);
    expect(root.querySelector("img")).toBeNull();
    expect(root.querySelector("h2")!.textContent).toBe(evil);
  });

  it("shows an error result and an empty list as messages", () => {
    renderView("workouts", { isError: true, content: [{ type: "text", text: "Connect Garmin first." }] }, root, demoHost().callTool);
    expect(root.querySelector(".message.error")!.textContent).toBe("Connect Garmin first.");
    renderView("workouts", answer({ activities: [], units: {} }), root, demoHost().callTool);
    expect(text()).toContain("No workouts in this range.");
  });
});

describe("training view", () => {
  it("shows the totals and one bar per period, and switches the metric", async () => {
    const stats = (await activity().workoutStats({ group_by: "month" })) as { groups: unknown[]; count: number };
    renderView("training", answer(stats), root, demoHost().callTool);
    expect(root.querySelector("h2")!.textContent).toBe("Training");
    expect(root.querySelector(".tiles")!.textContent).toContain(String(stats.count));
    expect(root.querySelectorAll(".chart rect.bar")).toHaveLength(stats.groups.length);
    expect(root.querySelector(".chart h3")!.textContent).toBe("Distance per month");
    expect(root.querySelector(".axis")!.textContent).toMatch(/[A-Z][a-z]{2} \d{2}/);
    [...root.querySelectorAll<HTMLButtonElement>(".toggles button")].find((b) => b.textContent === "Workouts")!.click();
    expect(root.querySelector(".chart h3")!.textContent).toBe("Workouts per month");
    root.querySelector<SVGRectElement>(".chart rect.bar")!.dispatchEvent(new FocusEvent("focus"));
    expect(root.querySelector(".chart .detail")!.textContent).toMatch(/^\d{4}-\d{2}: \d+ · \d+ workouts$/);
  });

  it("has no chart without group_by", async () => {
    renderView("training", answer(await activity().workoutStats({})), root, demoHost().callTool);
    expect(root.querySelector(".tiles")).not.toBeNull();
    expect(root.querySelector(".chart")).toBeNull();
  });
});

describe("sleep view", () => {
  it("stacks the sleep stages of every night and describes a night on focus", async () => {
    const to = new Date().toISOString().slice(0, 10);
    const from = new Date(Date.now() - 13 * 864e5).toISOString().slice(0, 10);
    const sleep = (await activity().sleep({ from, to })) as { sleeps: Array<{ is_nap: boolean }> };
    const nights = sleep.sleeps.filter((s) => !s.is_nap).length;
    expect(nights).toBeGreaterThan(0);
    renderView("sleep", answer(sleep), root, demoHost().callTool);
    expect(root.querySelectorAll(".chart g.night")).toHaveLength(nights);
    expect(root.querySelectorAll(".chart rect.stage")).toHaveLength(nights * 4);
    root.querySelector<SVGGElement>(".chart g.night")!.dispatchEvent(new FocusEvent("focus"));
    expect(root.querySelector(".chart .detail")!.textContent).toMatch(/^\d{4}-\d{2}-\d{2} · deep \d+:\d{2} · light \d+:\d{2} · REM \d+:\d{2} · awake \d+:\d{2}/);
  });

  it("draws a night without sleep stages as one neutral bar, not as awake", () => {
    renderView("sleep", answer({ sleeps: [{ date: "2026-11-03", is_nap: false, duration_s: 27000 }], averages: { duration_s: 27000 } }), root, demoHost().callTool);
    expect(root.querySelectorAll(".chart rect.stage")).toHaveLength(1);
    expect(root.querySelector(".chart rect.stage.unknown")).not.toBeNull();
    expect(root.querySelector(".chart rect.stage.awake")).toBeNull();
    root.querySelector<SVGGElement>(".chart g.night")!.dispatchEvent(new FocusEvent("focus"));
    expect(root.querySelector(".chart .detail")!.textContent).toBe("2026-11-03 · 7:30, no sleep stages");
    expect(root.querySelector(".legend")!.textContent).toContain("No stages");
  });

  it("draws a night with only some stages as one neutral bar, and names the known ones", () => {
    renderView("sleep", answer({ sleeps: [{ date: "2026-11-05", is_nap: false, duration_s: 28800, deep_s: 3600 }] }), root, demoHost().callTool);
    expect(root.querySelector(".chart rect.stage.awake")).toBeNull();
    expect(root.querySelectorAll(".chart rect.stage.unknown")).toHaveLength(1);
    root.querySelector<SVGGElement>(".chart g.night")!.dispatchEvent(new FocusEvent("focus"));
    expect(root.querySelector(".chart .detail")!.textContent).toBe("2026-11-05 · 8:00 · deep 1:00 · other stages unknown");
  });

  it("says when a range holds only naps", () => {
    renderView("sleep", answer({ sleeps: [{ date: "2026-11-03", is_nap: true, duration_s: 1200 }, { date: "2026-11-04", is_nap: true, duration_s: 900 }] }), root, demoHost().callTool);
    expect(text()).toContain("Only naps in this range: 2.");
  });

  it("says so when there is no sleep", () => {
    renderView("sleep", answer({ sleeps: [], from: "2026-01-01", to: "2026-01-02" }), root, demoHost().callTool);
    expect(text()).toContain("No sleep in this range.");
  });
});
