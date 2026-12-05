/**
 * The three views: workouts (list and one workout), training statistics, and sleep. Each renders
 * into a root element from the data of a tool result; calls to other tools go through callTool.
 *
 * Garmin answers without sample streams, so the workout view shows the figures and the splits;
 * there is nothing to chart.
 */

import { el, message, svg, tiles, toggles } from "./dom.js";
import {
  clock,
  duration,
  fmt,
  isObject,
  lapTable,
  localDateTime,
  num,
  type Obj,
  napCount,
  readResult,
  shortKey,
  sleepBars,
  type SleepBar,
  type StatsMetric,
  statsSeries,
  str,
  type ToolResultLike,
  barAt,
  unitChoice,
  workoutFacts,
} from "./model.js";

export type CallTool = (name: string, args: Record<string, unknown>) => Promise<ToolResultLike>;

/** Labels under n bars, every few bars so they fit. */
function axis(keys: readonly string[]): HTMLElement {
  const every = Math.max(1, Math.ceil(keys.length / 8));
  const width = (100 * every) / keys.length;
  return el("div", { class: "axis" }, ...keys.filter((_, i) => i % every === 0).map((k) => el("span", { style: `width:${width.toFixed(3)}%` }, shortKey(k))));
}

/** Calls describe(i) for the bar under the pointer, so gaps between bars do not matter. */
function onBarHover(plot: SVGSVGElement, n: number, describe: (i: number) => void): void {
  plot.addEventListener("pointermove", (e) => {
    const box = plot.getBoundingClientRect();
    if (box.width > 0) describe(barAt((e.clientX - box.left) / box.width, n));
  });
}

function units(data: Obj): Obj {
  return isObject(data.units) ? data.units : {};
}

/** The units of the answer, for the calls the view makes: a workout opens in the list's units. */
function unitsArg(data: Obj): { units?: "metric" | "imperial" } {
  const choice = unitChoice(units(data));
  return choice ? { units: choice } : {};
}

function unitOf(data: Obj, key: string, fallback: string): string {
  return str(units(data)[key]) ?? fallback;
}

// ---------------------------------------------------------------------------------------------
// Workouts
// ---------------------------------------------------------------------------------------------

export function renderWorkouts(root: HTMLElement, data: Obj, callTool: CallTool): void {
  if (Array.isArray(data.activities)) renderWorkoutList(root, data, callTool);
  else renderWorkout(root, data, callTool);
}

function renderWorkoutList(root: HTMLElement, data: Obj, callTool: CallTool): void {
  const workouts = (data.activities as unknown[]).filter(isObject);
  const dist = unitOf(data, "distance", "km");
  const range = str(data.from) && str(data.to) ? `${localDateTime(str(data.from))} – ${localDateTime(str(data.to))}` : undefined;
  root.replaceChildren(el("h2", {}, "Workouts"));
  if (range) root.append(el("p", { class: "sub" }, range));
  if (workouts.length === 0) {
    root.append(message("No workouts in this range."));
    return;
  }
  const list = el("ul", { class: "workout-list" });
  for (const w of workouts) {
    const id = num(w.activity_id);
    const button = el(
      "button",
      { type: "button", class: "workout-row", ...(id !== undefined ? { "data-id": id } : {}) },
      el("span", { class: "when" }, localDateTime(str(w.start))),
      el("span", { class: "what" }, el("strong", {}, str(w.sport) ?? "Workout"), str(w.name) ? ` · ${str(w.name)}` : ""),
      el("span", { class: "figures" }, [num(w.distance) !== undefined ? `${fmt(num(w.distance), 2)} ${dist}` : undefined, duration(num(w.duration_s)), num(w.avg_hr) !== undefined ? `${num(w.avg_hr)} bpm` : undefined].filter(Boolean).join(" · ")),
    );
    if (id === undefined) button.disabled = true;
    button.addEventListener("click", () => {
      if (id === undefined) return;
      root.replaceChildren(message("Loading the workout…"));
      void callTool("garmin_get_workout", { activity_id: id, ...unitsArg(data) })
        .then((result) => {
          const read = readResult(result);
          if (!read.ok) {
            root.replaceChildren(message(read.message, "error"));
            return;
          }
          renderWorkout(root, read.data, callTool, () => renderWorkoutList(root, data, callTool));
        })
        .catch((error: unknown) => root.replaceChildren(message(`Could not load the workout: ${(error as Error).message}`, "error")));
    });
    list.append(el("li", {}, button));
  }
  root.append(list);
  if (num(data.next_offset) !== undefined) root.append(el("p", { class: "sub" }, `${workouts.length} shown; ask for more to see the next page.`));
}

function renderWorkout(root: HTMLElement, data: Obj, callTool: CallTool, onBack?: () => void): void {
  const dist = unitOf(data, "distance", "km");
  const elev = unitOf(data, "elevation", "m");
  const speed = unitOf(data, "speed", "km/h");
  const head: Array<Node | undefined> = [];
  if (onBack) {
    const back = el("button", { type: "button", class: "back" }, "← All workouts");
    back.addEventListener("click", onBack);
    head.push(back);
  }
  head.push(el("h2", {}, str(data.name) ?? str(data.sport) ?? "Workout"), el("p", { class: "sub" }, [str(data.sport), localDateTime(str(data.start))].filter(Boolean).join(" · ")));
  if (str(data.description)) head.push(el("p", { class: "note" }, str(data.description)!));
  const figures: Array<[string, string]> = [];
  if (num(data.distance) !== undefined) figures.push(["Distance", `${fmt(num(data.distance), 2)} ${dist}`]);
  figures.push(["Duration", duration(num(data.duration_s))]);
  // Garmins give the pace already formatted, with its unit ("5:30 /km", "1:58 /100 m").
  if (str(data.avg_pace)) figures.push(["Pace", str(data.avg_pace)!]);
  else if (num(data.avg_speed) !== undefined) figures.push(["Speed", `${fmt(num(data.avg_speed))} ${speed}`]);
  if (num(data.ascent) !== undefined) figures.push(["Ascent", `${fmt(num(data.ascent), 0)} ${elev}`]);
  if (num(data.avg_hr) !== undefined) figures.push(["Avg HR", `${num(data.avg_hr)} bpm`]);
  if (num(data.max_hr) !== undefined) figures.push(["Max HR", `${num(data.max_hr)} bpm`]);
  if (num(data.energy_kcal) !== undefined) figures.push(["Energy", `${fmt(num(data.energy_kcal), 0)} kcal`]);
  root.replaceChildren(...head.filter((n): n is Node => n !== undefined), tiles(figures));
  for (const facts of workoutFacts(data)) root.append(el("section", { class: "facts", "aria-label": facts.title }, el("h3", {}, facts.title), tiles(facts.items)));
  const laps = lapTable(data);
  if (laps) {
    const table = el(
      "table",
      { class: "laps" },
      el("thead", {}, el("tr", {}, ...laps.head.map((h) => el("th", { scope: "col" }, h)))),
      el("tbody", {}, ...laps.rows.map((row) => el("tr", {}, ...row.map((cell) => el("td", {}, cell))))),
    );
    root.append(el("section", { class: "laps-wrap", "aria-label": "Splits" }, el("h3", {}, "Splits"), el("div", { class: "scroll" }, table)));
  }
}

// ---------------------------------------------------------------------------------------------
// Training statistics
// ---------------------------------------------------------------------------------------------

const STATS_METRICS: Array<[StatsMetric, string]> = [
  ["total_distance", "Distance"],
  ["total_duration_s", "Time"],
  ["total_ascent", "Ascent"],
  ["count", "Workouts"],
  ["total_energy_kcal", "Energy"],
];

export function renderTraining(root: HTMLElement, data: Obj): void {
  const dist = unitOf(data, "distance", "km");
  const elev = unitOf(data, "elevation", "m");
  const unitOfMetric = (m: StatsMetric) => (m === "total_distance" ? dist : m === "total_ascent" ? elev : m === "total_energy_kcal" ? "kcal" : "");
  const show = (m: StatsMetric, v: number) => (m === "total_duration_s" ? duration(v) : `${fmt(v, m === "total_distance" ? 1 : 0)} ${unitOfMetric(m)}`.trim());
  root.replaceChildren(
    el("h2", {}, "Training"),
    el("p", { class: "sub" }, [str(data.from), str(data.to)].filter(Boolean).join(" – ")),
    tiles([
      ["Workouts", fmt(num(data.count), 0)],
      ["Time", duration(num(data.total_duration_s))],
      ["Distance", `${fmt(num(data.total_distance))} ${dist}`],
      ["Ascent", `${fmt(num(data.total_ascent), 0)} ${elev}`],
      ["Energy", `${fmt(num(data.total_energy_kcal), 0)} kcal`],
      ...(num(data.avg_hr) !== undefined ? [["Avg HR", `${num(data.avg_hr)} bpm`] as [string, string]] : []),
    ]),
  );
  const highlights: string[] = [];
  if (isObject(data.longest)) highlights.push(`Longest: ${str(data.longest.name) ?? str(data.longest.sport) ?? ""} (${duration(num(data.longest.duration_s))}, ${localDateTime(str(data.longest.start))})`);
  if (isObject(data.farthest)) highlights.push(`Farthest: ${str(data.farthest.name) ?? str(data.farthest.sport) ?? ""} (${fmt(num(data.farthest.distance))} ${dist}, ${localDateTime(str(data.farthest.start))})`);
  for (const h of highlights) root.append(el("p", { class: "note" }, h));
  if (!Array.isArray(data.groups) || data.groups.length === 0) return;

  const chart = el("section", { class: "chart" });
  const detail = el("p", { class: "detail", "aria-live": "polite" }, " ");
  const W = 600;
  const H = 180;
  const draw = (m: StatsMetric) => {
    const series = statsSeries(data, m);
    const max = Math.max(1, ...series.map((s) => s.value));
    const slot = W / series.length;
    const describe = (i: number) => {
      const s = series[i]!;
      detail.textContent = `${s.key}: ${show(m, s.value)} · ${fmt(num(s.group.count), 0)} workouts`;
    };
    const bars = series.map((s, i) => {
      const h = (s.value / max) * (H - 4);
      const bar = svg("rect", { x: (i * slot + slot * 0.15).toFixed(1), y: (H - h).toFixed(1), width: (slot * 0.7).toFixed(1), height: h.toFixed(1), class: "bar", tabindex: 0 }, svg("title", {}, document.createTextNode(`${s.key}: ${show(m, s.value)}`)));
      bar.addEventListener("focus", () => describe(i));
      return bar;
    });
    const plot = svg("svg", { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none", role: "img", "aria-label": "Bar chart" }, ...bars);
    onBarHover(plot, series.length, describe);
    chart.replaceChildren(el("h3", {}, `${STATS_METRICS.find(([k]) => k === m)![1]} per ${str(data.group_by) ?? "period"}`), plot, axis(series.map((s) => s.key)), detail);
    detail.textContent = " ";
  };
  root.append(toggles(STATS_METRICS, "total_distance", draw), chart);
  draw("total_distance");
}

// ---------------------------------------------------------------------------------------------
// Sleep
// ---------------------------------------------------------------------------------------------

/** The readout of a night without all three stages: the total and the stages that are known. */
function partialStages(n: SleepBar): string[] {
  const known = ([["deep", n.night.deep_s], ["light", n.night.light_s], ["REM", n.night.rem_s]] as const)
    .filter(([, v]) => num(v) !== undefined)
    .map(([k, v]) => `${k} ${duration(v as number)}`);
  return known.length === 0 ? [`${duration(n.total)}, no sleep stages`] : [duration(n.total), ...known, "other stages unknown"];
}

export function renderSleep(root: HTMLElement, data: Obj): void {
  const nights = sleepBars(data);
  const avg = isObject(data.averages) ? data.averages : {};
  root.replaceChildren(el("h2", {}, "Sleep"), el("p", { class: "sub" }, [str(data.from), str(data.to)].filter(Boolean).join(" – ")));
  if (nights.length === 0) {
    const naps = napCount(data);
    root.append(message(naps > 0 ? `Only naps in this range: ${naps}.` : "No sleep in this range."));
    return;
  }
  const figures: Array<[string, string]> = [["Nights", String(nights.length)], ["Avg sleep", duration(num(avg.duration_s))]];
  if (num(avg.deep_s) !== undefined) figures.push(["Avg deep", duration(num(avg.deep_s))]);
  if (num(avg.rem_s) !== undefined) figures.push(["Avg REM", duration(num(avg.rem_s))]);
  if (num(avg.hr_avg) !== undefined) figures.push(["Avg HR", `${num(avg.hr_avg)} bpm`]);
  root.append(tiles(figures));

  const W = 600;
  const H = 200;
  const max = Math.max(1, ...nights.map((n) => Math.max(n.total, n.deep + n.light + n.rem + n.awake)));
  const slot = W / nights.length;
  const detail = el("p", { class: "detail", "aria-live": "polite" }, " ");
  const describe = (i: number) => {
    const n = nights[i]!;
    const s = n.night;
    detail.textContent = [
      n.date,
      ...(n.stages ? [`deep ${duration(n.deep)}`, `light ${duration(n.light)}`, `REM ${duration(n.rem)}`, `awake ${duration(n.awake)}`] : partialStages(n)),
      num(s.hr_avg) !== undefined ? `HR ${num(s.hr_avg)} bpm` : undefined,
      num(s.stress_avg) !== undefined ? `stress ${num(s.stress_avg)}` : undefined,
      str(s.score_feedback) ? `“${str(s.score_feedback)}”` : undefined,
    ]
      .filter(Boolean)
      .join(" · ");
  };
  const groups = nights.map((n, i) => {
    let y = H;
    const bar = (seconds: number, cls: string) => {
      const h = (seconds / max) * (H - 4);
      y -= h;
      return svg("rect", { x: (i * slot + slot * 0.15).toFixed(1), y: y.toFixed(1), width: (slot * 0.7).toFixed(1), height: h.toFixed(1), class: `stage ${cls}` });
    };
    const parts = n.stages ? (["deep", "light", "rem", "awake"] as const).map((stage) => bar(n[stage], stage)) : [bar(n.total, "unknown")];
    const g = svg("g", { tabindex: 0, class: "night" }, ...parts, svg("title", {}, document.createTextNode(`${n.date}: ${duration(n.total)}`)));
    g.addEventListener("focus", () => describe(i));
    return g;
  });
  const plot = svg("svg", { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none", role: "img", "aria-label": "Sleep stages per night" }, ...groups);
  onBarHover(plot, nights.length, describe);
  root.append(
    el(
      "section",
      { class: "chart" },
      el("h3", {}, "Sleep stages per night"),
      plot,
      axis(nights.map((n) => n.date)),
      el(
        "p",
        { class: "legend" },
        ...(["deep", "light", "rem", "awake"] as const).map((s) => el("span", { class: `key ${s}` }, s === "rem" ? "REM" : s[0]!.toUpperCase() + s.slice(1))),
        nights.some((n) => !n.stages) ? el("span", { class: "key unknown" }, "No stages") : undefined,
      ),
      detail,
    ),
  );
}

/** Renders the view a resource was opened for, from a tool result. */
export function renderView(view: string, result: ToolResultLike, root: HTMLElement, callTool: CallTool): void {
  const read = readResult(result);
  if (!read.ok) {
    root.replaceChildren(message(read.message, "error"));
    return;
  }
  if (view === "training") renderTraining(root, read.data);
  else if (view === "sleep") renderSleep(root, read.data);
  else renderWorkouts(root, read.data, callTool);
}
