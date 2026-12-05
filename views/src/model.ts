/**
 * The data side of the views: reading tool results and turning them into display values. No DOM
 * here, so it is tested on its own.
 */

export type Obj = Record<string, unknown>;

export function isObject(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A tool result as the host hands it to the view. */
export interface ToolResultLike {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: unknown;
}

export type ReadResult = { ok: true; data: Obj } | { ok: false; message: string };

/**
 * The data of a tool result. The tools answer with their JSON as text (so text-only clients and
 * the model see the same), so that is read when there is no structuredContent.
 */
export function readResult(result: ToolResultLike | undefined): ReadResult {
  const text = (result?.content ?? [])
    .filter((c) => c.type === "text" && typeof c.text === "string")
    .map((c) => c.text!)
    .join("\n");
  if (!result) return { ok: false, message: "No result." };
  if (result.isError) return { ok: false, message: text || "The tool call failed." };
  if (isObject(result.structuredContent)) return { ok: true, data: result.structuredContent };
  try {
    const parsed: unknown = JSON.parse(text);
    if (isObject(parsed)) return { ok: true, data: parsed };
  } catch {
    // Not JSON: shown as it is.
  }
  return { ok: false, message: text || "The result holds no data." };
}

export function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** Seconds as h:mm (or m:ss under an hour when seconds is true). */
export function duration(seconds: number | undefined, withSeconds = false): string {
  if (seconds === undefined || seconds < 0) return "–";
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (withSeconds && h === 0) return `${m}:${String(sec).padStart(2, "0")}`;
  return `${h}:${String(m).padStart(2, "0")}`;
}

/** Seconds as m:ss, or h:mm:ss from an hour on (elapsed time, time in a zone). */
export function clock(seconds: number | undefined): string {
  if (seconds === undefined || seconds < 0) return "–";
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** metric or imperial, from the units of an answer (for calls the view makes itself). */
export function unitChoice(units: Obj): "metric" | "imperial" | undefined {
  if (units.distance === "mi") return "imperial";
  if (units.distance === "km") return "metric";
  return undefined;
}

/** A number for display, with at most the given decimals and no trailing zeros. */
export function fmt(value: number | undefined, decimals = 1): string {
  if (value === undefined) return "–";
  return value.toLocaleString("en-US", { maximumFractionDigits: decimals });
}

/** "2026-11-19T07:07:48+01:00" as "2026-11-19 07:07", in the activity's own local time. */
export function localDateTime(iso: string | undefined): string {
  if (!iso) return "–";
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso);
  return m ? `${m[1]} ${m[2]}` : iso;
}

export interface SleepBar {
  date: string;
  /** False unless the watch gave all three stages: the time awake is then derived, not measured. */
  stages: boolean;
  deep: number;
  light: number;
  rem: number;
  awake: number;
  total: number;
  night: Obj;
}

/** One bar per night (naps left out): deep, light, REM and awake seconds. */
export function sleepBars(data: Obj): SleepBar[] {
  const sleeps = Array.isArray(data.sleeps) ? data.sleeps.filter(isObject) : [];
  return sleeps
    .filter((s) => s.is_nap !== true)
    .map((s) => {
      const stages = [s.deep_s, s.light_s, s.rem_s].every((v) => num(v) !== undefined);
      const deep = num(s.deep_s) ?? 0;
      const light = num(s.light_s) ?? 0;
      const rem = num(s.rem_s) ?? 0;
      const total = num(s.duration_s) ?? deep + light + rem;
      // The watch gives the time awake when it knows it; without stages it is unknown, not awake.
      const awake = num(s.awake_s) ?? (stages ? Math.max(0, total - deep - light - rem) : 0);
      return { date: str(s.date) ?? "", stages, deep, light, rem, awake, total, night: s };
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** The naps of a sleep answer. */
export function napCount(data: Obj): number {
  return Array.isArray(data.sleeps) ? data.sleeps.filter((s) => isObject(s) && s.is_nap === true).length : 0;
}

export type StatsMetric = "total_distance" | "total_duration_s" | "total_ascent" | "count" | "total_energy_kcal";

/** The per-period values of one metric from garmin_workout_stats groups. */
export function statsSeries(data: Obj, metric: StatsMetric): Array<{ key: string; value: number; group: Obj }> {
  const groups = Array.isArray(data.groups) ? data.groups.filter(isObject) : [];
  return groups.map((g) => ({ key: str(g.key) ?? "", value: num(g[metric]) ?? 0, group: g }));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A short axis label: 2026-W19 as W19, 2026-05 as May 26, 2026-05-03 as 05-03. */
export function shortKey(key: string): string {
  const week = /^\d{4}-W(\d{2})$/.exec(key);
  if (week) return `W${week[1]}`;
  const month = /^(\d{4})-(\d{2})$/.exec(key);
  if (month) return `${MONTHS[Number(month[2]) - 1] ?? month[2]} ${month[1]!.slice(2)}`;
  const day = /^\d{4}-(\d{2}-\d{2})$/.exec(key);
  if (day) return day[1]!;
  return key;
}

/** The bar under a pointer at fraction x (0-1) of the chart width, for n bars. */
export function barAt(x: number, n: number): number {
  return Math.min(n - 1, Math.max(0, Math.floor(x * n)));
}

export interface FactSection {
  title: string;
  items: Array<[label: string, value: string]>;
}

/**
 * The figures of a workout beyond the headline ones, in sections by the data the answer holds (a
 * run's dynamics, a ride's power, a swim, a dive, strength, effort, weather). Sections with
 * nothing in them are left out.
 */
export function workoutFacts(data: Obj): FactSection[] {
  const u = isObject(data.units) ? data.units : {};
  const elev = str(u.elevation) ?? "m";
  const temp = str(u.temperature) ?? "°C";
  const speed = str(u.speed) ?? "km/h";
  const running = isObject(data.running_dynamics) ? data.running_dynamics : undefined;
  const cycling = isObject(data.cycling) ? data.cycling : undefined;
  const swim = isObject(data.swim) ? data.swim : undefined;
  const dive = isObject(data.dive) ? data.dive : undefined;
  const strength = isObject(data.strength) ? data.strength : undefined;
  const power = isObject(data.power) ? data.power : undefined;
  const stress = isObject(data.stress) ? data.stress : undefined;
  const battery = isObject(data.body_battery) ? data.body_battery : undefined;
  const section = (title: string) => ({ title, items: [] as Array<[string, string]> });
  const put = (s: FactSection, label: string, value: unknown, show: (n: number) => string | undefined) => {
    const n = num(value);
    const text = n === undefined ? undefined : show(n);
    if (text !== undefined) s.items.push([label, text]);
  };

  const runningSection = section("Running");
  if (running) {
    put(runningSection, "Avg cadence", running.avg_cadence, (n) => `${fmt(n, 0)} rpm`);
    put(runningSection, "Max cadence", running.max_cadence, (n) => `${fmt(n, 0)} rpm`);
    put(runningSection, "Ground contact", running.ground_contact_time_ms, (n) => `${fmt(n, 0)} ms`);
    put(runningSection, "Stride length", running.stride_length_m, (n) => `${fmt(n, 2)} m`);
    put(runningSection, "Vertical oscillation", running.vertical_oscillation_cm, (n) => `${fmt(n, 1)} cm`);
    put(runningSection, "Vertical ratio", running.vertical_ratio, (n) => `${fmt(n, 1)} %`);
    put(runningSection, "Avg G-force", running.avg_gforce, (n) => `${fmt(n, 1)} g`);
  }

  const cyclingSection = section("Cycling");
  if (cycling) {
    put(cyclingSection, "Avg cadence", cycling.avg_cadence, (n) => `${fmt(n, 0)} rpm`);
    put(cyclingSection, "Max cadence", cycling.max_cadence, (n) => `${fmt(n, 0)} rpm`);
    if (num(cycling.left_balance_pct) !== undefined && num(cycling.right_balance_pct) !== undefined)
      cyclingSection.items.push(["Balance", `${fmt(num(cycling.left_balance_pct)!, 0)} / ${fmt(num(cycling.right_balance_pct)!, 0)} %`]);
  }

  const swimSection = section("Swim");
  if (swim) {
    put(swimSection, "SWOLF", swim.avg_swolf, (n) => fmt(n, 0));
    put(swimSection, "Stroke rate", swim.avg_stroke_cadence, (n) => `${fmt(n, 0)} /min`);
    put(swimSection, "Stroke distance", swim.avg_stroke_distance_m, (n) => `${fmt(n, 2)} m`);
    put(swimSection, "Strokes", swim.total_strokes, (n) => fmt(n, 0));
    put(swimSection, "Pool length", swim.pool_length_m, (n) => (n > 0 ? `${fmt(n, 0)} ${elev}` : undefined));
    put(swimSection, "Lengths", swim.active_lengths, (n) => fmt(n, 0));
  }

  const diveSection = section("Dive");
  if (dive) {
    put(diveSection, "Max depth", dive.max_depth, (n) => `${fmt(n)} ${elev}`);
    put(diveSection, "Avg depth", dive.avg_depth, (n) => `${fmt(n)} ${elev}`);
    if (str(dive.bottom_time)) diveSection.items.push(["Bottom time", str(dive.bottom_time)!]);
    put(diveSection, "Dives", dive.dive_count, (n) => fmt(n, 0));
    // The dive extras (the diveInfo of the detail): strings carry their meaning, the numbers
    // come through without a unit, so they are left to the JSON the model reads.
    for (const [key, value] of Object.entries(dive)) {
      if (["max_depth", "avg_depth", "bottom_time_s", "bottom_time", "dive_count"].includes(key)) continue;
      if (str(value)) diveSection.items.push([labelOf(key), str(value)!]);
    }
  }

  const strengthSection = section("Strength");
  if (strength) {
    put(strengthSection, "Reps", strength.total_reps, (n) => fmt(n, 0));
    put(strengthSection, "Sets", strength.total_sets, (n) => fmt(n, 0));
  }

  const details = section("Details");
  // A swim's or a dive's top speed says little.
  if (!swim && !dive) put(details, "Max speed", data.max_speed, (n) => `${fmt(n)} ${speed}`);
  if (!running && !cycling) put(details, "Avg cadence", data.avg_cadence, (n) => `${fmt(n, 0)} rpm`);
  put(details, "Descent", data.descent, (n) => `${fmt(n, 0)} ${elev}`);
  put(details, "Max altitude", data.max_altitude, (n) => `${fmt(n, 0)} ${elev}`);
  put(details, "Min altitude", data.min_altitude, (n) => `${fmt(n, 0)} ${elev}`);
  put(details, "Steps", data.steps, (n) => fmt(n, 0));
  if (power) {
    put(details, "Avg power", power.average_power, (n) => `${fmt(n, 0)} W`);
    put(details, "Max power", power.max_power, (n) => `${fmt(n, 0)} W`);
    put(details, "Normalized power", power.normalized_power, (n) => `${fmt(n, 0)} W`);
    put(details, "Functional threshold", power.functional_threshold_power, (n) => `${fmt(n, 0)} W`);
  }

  const effort = section("Effort");
  put(effort, "Training effect", data.training_effect, (n) => fmt(n));
  // 1 (easiest) to 5 (hardest).
  put(effort, "Perceived effort", data.perceived_effort, (n) => (Number.isInteger(n) && n >= 1 && n <= 5 ? `${n} of 5` : undefined));
  put(effort, "VO2max", data.vo2max, (n) => fmt(n));
  if (stress) {
    put(effort, "Avg stress", stress.avg, (n) => fmt(n, 0));
    put(effort, "Max stress", stress.max, (n) => fmt(n, 0));
  }
  if (battery) {
    if (num(battery.start) !== undefined && num(battery.end) !== undefined)
      effort.items.push(["Body battery", `${fmt(num(battery.start)!, 0)} to ${fmt(num(battery.end)!, 0)} %`]);
    put(effort, "Battery change", battery.change, (n) => `${n >= 0 ? "+" : ""}${fmt(n, 0)} %`);
  }

  const conditions = section("Conditions");
  if (num(data.min_temperature) !== undefined && num(data.max_temperature) !== undefined)
    conditions.items.push(["Temperature", `${fmt(num(data.min_temperature)!)} to ${fmt(num(data.max_temperature)!)} ${temp}`]);
  put(conditions, "Avg SpO2", data.avg_spo2_pct, (n) => `${fmt(n, 0)} %`);
  put(conditions, "Min SpO2", data.min_spo2_pct, (n) => `${fmt(n, 0)} %`);

  return [runningSection, cyclingSection, swimSection, diveSection, strengthSection, details, effort, conditions].filter((s) => s.items.length > 0);
}

/** The label of a diveInfo extra field ("sacSize" as "Sac size"). */
function labelOf(key: string): string {
  const words = key.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim().toLowerCase();
  return words
    .split(" ")
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(" ");
}

/** A workout's splits as table rows, with only the columns some split has; undefined under two. */
export function lapTable(data: Obj): { head: string[]; rows: string[][] } | undefined {
  const splits = Array.isArray(data.splits) ? data.splits.filter(isObject) : [];
  if (splits.length < 2) return undefined;
  const u = isObject(data.units) ? data.units : {};
  const dist = str(u.distance) ?? "km";
  const elev = str(u.elevation) ?? "m";
  const pace = str(u.pace) ?? "min/km";
  const speed = str(u.speed) ?? "km/h";
  const n = (v: unknown, show: (x: number) => string) => (num(v) === undefined ? undefined : show(num(v)!));
  const columns: Array<[string, (s: Obj) => string | undefined]> = [
    ["Split", (s) => n(s.split, (x) => String(x))],
    ["Time", (s) => n(s.duration_s, clock)],
    ["Distance", (s) => n(s.distance, (x) => `${fmt(x, 2)} ${dist}`)],
    // Swims give their pace with its own unit ("1:58 /100 m").
    ["Pace", (s) => (str(s.avg_pace) ? (str(s.avg_pace)!.includes("/") ? str(s.avg_pace) : `${str(s.avg_pace)} ${pace}`) : undefined)],
    ["Speed", (s) => n(s.avg_speed, (x) => `${fmt(x)} ${speed}`)],
    ["Avg HR", (s) => n(s.avg_hr, (x) => fmt(x, 0))],
    ["Max HR", (s) => n(s.max_hr, (x) => fmt(x, 0))],
    ["Ascent", (s) => n(s.ascent, (x) => `${fmt(x, 0)} ${elev}`)],
    ["Calories", (s) => n(s.calories, (x) => fmt(x, 0))],
  ];
  const cells = splits.map((s) => columns.map(([, cell]) => cell(s)));
  let keep = columns.map((_, c) => cells.some((row) => row[c] !== undefined));
  // Pace and speed say the same: speed only when no split has a pace.
  const paceAt = columns.findIndex(([h]) => h === "Pace");
  if (keep[paceAt]) keep = keep.map((k, c) => k && columns[c]![0] !== "Speed");
  return {
    head: columns.filter((_, c) => keep[c]).map(([h]) => h),
    rows: cells.map((row) => row.filter((_, c) => keep[c]).map((v) => v ?? "–")),
  };
}
