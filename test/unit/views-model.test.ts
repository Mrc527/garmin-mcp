/** views/src/model.ts: reading tool results and the display values of the views. */
import { describe, expect, it } from "vitest";
import {
  barAt,
  clock,
  duration,
  fmt,
  lapTable,
  localDateTime,
  napCount,
  readResult,
  shortKey,
  sleepBars,
  statsSeries,
  unitChoice,
  workoutFacts,
} from "../../views/src/model.js";

describe("readResult", () => {
  it("reads the JSON text the tools answer with, and prefers structuredContent", () => {
    expect(readResult({ content: [{ type: "text", text: '{"a":1}' }] })).toEqual({ ok: true, data: { a: 1 } });
    expect(readResult({ content: [{ type: "text", text: '{"a":1}' }], structuredContent: { b: 2 } })).toEqual({ ok: true, data: { b: 2 } });
  });

  it("turns errors, text that is not a JSON object, and nothing into a message", () => {
    expect(readResult({ isError: true, content: [{ type: "text", text: "Garmin is not connected." }] })).toEqual({ ok: false, message: "Garmin is not connected." });
    expect(readResult({ isError: true, content: [] })).toEqual({ ok: false, message: "The tool call failed." });
    expect(readResult({ content: [{ type: "text", text: "plain words" }] })).toEqual({ ok: false, message: "plain words" });
    expect(readResult({ content: [{ type: "text", text: "[1,2]" }] })).toEqual({ ok: false, message: "[1,2]" });
    expect(readResult({ content: [] })).toEqual({ ok: false, message: "The result holds no data." });
    expect(readResult(undefined)).toEqual({ ok: false, message: "No result." });
  });
});

describe("formatting", () => {
  it("writes durations as h:mm, or m:ss under an hour on request", () => {
    expect(duration(0)).toBe("0:00");
    expect(duration(2917)).toBe("0:48");
    expect(duration(19161)).toBe("5:19");
    expect(duration(2477, true)).toBe("41:17");
    expect(duration(3725, true)).toBe("1:02");
    expect(duration(undefined)).toBe("–");
    expect(duration(-5)).toBe("–");
  });

  it("writes numbers without trailing zeros, and the activity's own local time", () => {
    expect(fmt(8.55, 2)).toBe("8.55");
    expect(fmt(8.5, 2)).toBe("8.5");
    expect(fmt(1497.94)).toBe("1,497.9");
    expect(fmt(undefined)).toBe("–");
    expect(localDateTime("2026-11-19T07:07:48+01:00")).toBe("2026-11-19 07:07");
    expect(localDateTime("2026-11-19")).toBe("2026-11-19");
    expect(localDateTime(undefined)).toBe("–");
  });

  it("writes elapsed times as m:ss, h:mm:ss from an hour on", () => {
    expect(clock(20)).toBe("0:20");
    expect(clock(2477)).toBe("41:17");
    expect(clock(4800)).toBe("1:20:00");
    expect(clock(3725.4)).toBe("1:02:05");
    expect(clock(undefined)).toBe("–");
  });

  it("knows the units of an answer, for the calls the view makes", () => {
    expect(unitChoice({ distance: "mi" })).toBe("imperial");
    expect(unitChoice({ distance: "km" })).toBe("metric");
    expect(unitChoice({})).toBeUndefined();
  });

  it("shortens axis labels", () => {
    expect(shortKey("2026-W07")).toBe("W07");
    expect(shortKey("2026-05")).toBe("May 26");
    expect(shortKey("2026-11-03")).toBe("11-03");
    expect(shortKey("2026")).toBe("2026");
  });
});

describe("sleep and statistics", () => {
  it("makes one bar per night with the awake time, naps left out, in date order", () => {
    const bars = sleepBars({
      sleeps: [
        { date: "2026-11-02", is_nap: false, duration_s: 1000, deep_s: 100, light_s: 500, rem_s: 200 },
        { date: "2026-11-01", is_nap: false, duration_s: 900, deep_s: 300, light_s: 300, rem_s: 300 },
        { date: "2026-11-02", is_nap: true, duration_s: 600, deep_s: 0, light_s: 600, rem_s: 0 },
      ],
    });
    expect(bars.map((b) => [b.date, b.deep, b.light, b.rem, b.awake])).toEqual([
      ["2026-11-01", 300, 300, 300, 0],
      ["2026-11-02", 100, 500, 200, 200],
    ]);
    expect(sleepBars({})).toEqual([]);
  });

  it("prefers the time awake the watch gave over the derived one", () => {
    const bars = sleepBars({ sleeps: [{ date: "2026-11-02", is_nap: false, duration_s: 27000, deep_s: 4000, light_s: 14000, rem_s: 5000, awake_s: 3900 }] });
    expect(bars.map((b) => [b.stages, b.awake])).toEqual([[true, 3900]]);
  });

  it("does not call a night without stages awake, and counts naps", () => {
    const data = {
      sleeps: [
        { date: "2026-11-03", is_nap: false, duration_s: 27000 },
        { date: "2026-11-03", is_nap: true, duration_s: 1200 },
        { date: "2026-11-04", is_nap: true, duration_s: 900 },
      ],
    };
    expect(sleepBars(data).map((b) => [b.stages, b.awake, b.total])).toEqual([[false, 0, 27000]]);
    // Only some stages: the rest is unknown, not awake.
    expect(sleepBars({ sleeps: [{ date: "2026-11-05", duration_s: 28800, deep_s: 3600 }] }).map((b) => [b.stages, b.awake])).toEqual([[false, 0]]);
    expect(napCount(data)).toBe(2);
    expect(napCount({})).toBe(0);
  });

  it("reads one metric per period", () => {
    const data = { groups: [{ key: "2026-W01", total_distance: 12.5, count: 2 }, { key: "2026-W02", count: 1 }] };
    expect(statsSeries(data, "total_distance").map((s) => [s.key, s.value])).toEqual([
      ["2026-W01", 12.5],
      ["2026-W02", 0],
    ]);
    expect(statsSeries({}, "count")).toEqual([]);
  });

  it("picks the bar under the pointer, also at the edges", () => {
    expect(barAt(0, 4)).toBe(0);
    expect(barAt(0.49, 4)).toBe(1);
    expect(barAt(1, 4)).toBe(3);
    expect(barAt(-0.2, 4)).toBe(0);
    expect(barAt(1.5, 4)).toBe(3);
  });
});

describe("workout facts", () => {
  const units = { distance: "km", elevation: "m", speed: "km/h", pace: "min/km", temperature: "°C" };
  const facts = (data: Record<string, unknown>) => Object.fromEntries(workoutFacts(data).map((s) => [s.title, Object.fromEntries(s.items)]));

  it("shows a run's dynamics, effort and conditions, and leaves out what is not there", () => {
    expect(
      facts({
        units,
        max_speed: 6.9,
        descent: 120,
        max_altitude: 560,
        min_altitude: 380,
        avg_cadence: 176,
        training_effect: 3.4,
        perceived_effort: 5,
        vo2max: 49.2,
        min_temperature: 4.5,
        max_temperature: 11,
        avg_spo2_pct: 96,
      }),
    ).toEqual({
      Details: { "Max speed": "6.9 km/h", Descent: "120 m", "Max altitude": "560 m", "Min altitude": "380 m", "Avg cadence": "176 rpm" },
      Effort: { "Training effect": "3.4", "Perceived effort": "5 of 5", VO2max: "49.2" },
      Conditions: { Temperature: "4.5 to 11 °C", "Avg SpO2": "96 %" },
    });
  });

  it("shows a ride's cadence and power, and no top speed for a swim", () => {
    expect(
      facts({
        units,
        max_speed: 52.4,
        cycling: { avg_cadence: 84, max_cadence: 102, left_balance_pct: 51, right_balance_pct: 49 },
        power: { average_power: 210, max_power: 980, normalized_power: 235 },
      }),
    ).toEqual({
      Cycling: { "Avg cadence": "84 rpm", "Max cadence": "102 rpm", Balance: "51 / 49 %" },
      Details: { "Max speed": "52.4 km/h", "Avg power": "210 W", "Max power": "980 W", "Normalized power": "235 W" },
    });
    expect(
      facts({
        units,
        max_speed: 4.1,
        swim: { avg_swolf: 68, avg_stroke_cadence: 42, total_strokes: 1200, pool_length_m: 25, active_lengths: 48 },
      }),
    ).toEqual({ Swim: { SWOLF: "68", "Stroke rate": "42 /min", Strokes: "1,200", "Pool length": "25 m", Lengths: "48" } });
  });

  it("shows a dive's figures, and its extras that carry their meaning", () => {
    const dive = { max_depth: 40.3, avg_depth: 25.5, bottom_time: "44:27", dive_count: 2, dive_mode: "Nitrox", surface_gas: "EAN32", cylinder_pressure: 210 };
    expect(facts({ units: { ...units, elevation: "ft" }, dive })).toEqual({
      Dive: { "Max depth": "40.3 ft", "Avg depth": "25.5 ft", "Bottom time": "44:27", Dives: "2", "Dive Mode": "Nitrox", "Surface Gas": "EAN32" },
    });
  });

  it("has no sections for a workout without these data, and ignores an effort outside 1-5", () => {
    expect(workoutFacts({ units, perceived_effort: 9 })).toEqual([]);
    expect(workoutFacts({})).toEqual([]);
  });
});

describe("split table", () => {
  const units = { distance: "km", elevation: "m", speed: "km/h", pace: "min/km" };

  it("keeps the columns some split has, with a dash where one has nothing", () => {
    const splits = [
      { split: 1, duration_s: 300, distance: 1, avg_pace: "5:00 /km", avg_hr: 140, ascent: 12 },
      { split: 2, duration_s: 290, distance: 1, avg_pace: "4:50 /km", avg_hr: 151 },
    ];
    expect(lapTable({ units, splits })).toEqual({
      head: ["Split", "Time", "Distance", "Pace", "Avg HR", "Ascent"],
      rows: [
        ["1", "5:00", "1 km", "5:00 /km", "140", "12 m"],
        ["2", "4:50", "1 km", "4:50 /km", "151", "–"],
      ],
    });
  });

  it("uses speed when no split has a pace", () => {
    expect(lapTable({ units, splits: [{ split: 1, avg_speed: 30 }, { split: 2, avg_speed: 28.5 }] })!.head).toEqual(["Split", "Speed"]);
  });

  it("has no table for fewer than two splits", () => {
    expect(lapTable({ units, splits: [{ split: 1, duration_s: 300 }] })).toBeUndefined();
    expect(lapTable({ units })).toBeUndefined();
  });
});
