/**
 * Wire -> domain: turns what Garmin (or the demo) returns into the answers of the tools, in the
 * answer's units (docs/DESIGN.md section 6, src/activity/types.ts).
 *
 * Garmin's Personal API documents its DTOs (docs/garmin-api.md), but it still leaves fields out
 * for activities and days without data, so every reader here is defensive: every field is
 * optional, numbers may come as strings, and nothing throws on a strange shape. Units on the
 * wire: seconds, metres, m/s, kcal, bpm, ml, kg (docs/garmin-api.md section 1.5).
 */

import { familyOf } from "../garmin/activities.js";
import {
  formatInZone,
  formatOffset,
  formatWithOffset,
  parseUtcTimestamp,
  tzOffsetMinutes,
  writtenOffsetMinutes,
} from "../util/dates.js";
import type {
  Activity,
  ActivitySplit,
  ActivitySummary,
  AccountInfo,
  BodyBatteryDay,
  DaySummary,
  FitnessAgeInfo,
  GarminAccount,
  HeartRateDay,
  HrvDay,
  Position,
  SleepNight,
  StressDay,
  UnitChoice,
  UnitLabels,
  Vo2MaxDay,
  WeightDay,
  WireActivity,
  WireActivityDetail,
  WireActivitySummary,
  WireBodyBattery,
  WireDailySummary,
  WireFitnessAge,
  WireHeartRate,
  WireHrvSummary,
  WireSettings,
  WireSleep,
  WireSplitSummary,
  WireStress,
  WireVo2Max,
  WireWeight,
} from "./types.js";
import * as U from "./units.js";

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------

type Obj = Record<string, unknown>;

export function isObject(value: unknown): value is Obj {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** A number that is above zero, or undefined (Garmin sends 0 for "no value" in many fields). */
function positive(value: unknown): number | undefined {
  const n = U.num(value);
  return n !== undefined && n > 0 ? n : undefined;
}

/** A number that is at or above zero, or undefined (Garmin sends -1 or 0 for "no value"). */
function nonNegative(value: unknown): number | undefined {
  const n = U.num(value);
  return n !== undefined && n >= 0 ? n : undefined;
}

/** The first argument that is a number above zero. */
function firstPositive(...values: unknown[]): number | undefined {
  for (const v of values) {
    const n = positive(v);
    if (n !== undefined) return n;
  }
  return undefined;
}

/** An epoch time in milliseconds, for the fields that are numbers (some weights' `date`). */
export function epochMs(value: unknown): number | undefined {
  const n = U.num(value);
  if (n === undefined || n <= 0) return undefined;
  return n < 1e11 ? n * 1000 : n;
}

/** "avgTemperature" -> "avg_temperature". Every step is linear in the key. */
export function snakeCase(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z])(?=[A-Z][a-z])/g, "$1_")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
}

function trimmed(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** Keep only the keys whose value is not undefined (compact JSON answers). */
function compact<T extends object>(value: T): T {
  for (const key of Object.keys(value) as Array<keyof T>) {
    if (value[key] === undefined) delete value[key];
  }
  return value;
}

// ---------------------------------------------------------------------------------------------
// Times
// ---------------------------------------------------------------------------------------------

/**
 * Parse an instant Garmin wrote: an ISO 8601 string with or without an offset, or epoch
 * seconds/milliseconds. Undefined when the value is not a time.
 */
export function garminTimeMs(value: unknown): number | undefined {
  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return undefined;
    const at = Date.parse(text);
    if (Number.isFinite(at)) return at;
  }
  return epochMs(value);
}

/**
 * An instant, ISO 8601 with an offset. A string Garmin wrote with its own offset is kept as
 * written (that is the user's local time); an instant without an offset is written in the
 * user's time zone. For ...GMT values, which Garmin writes in UTC, use zoneIn.
 */
export function timeIn(value: unknown, tz: string): string | undefined {
  const ms = garminTimeMs(value);
  if (ms === undefined) return undefined;
  if (typeof value === "string" && writtenOffsetMinutes(value) !== undefined) {
    return formatWithOffset(ms, writtenOffsetMinutes(value)!);
  }
  return formatInZone(new Date(ms), tz);
}

/**
 * An instant written in the user's time zone, whatever offset the value carried. This is what
 * ...GMT values (always UTC on the wire) must be written with: timeIn would keep their
 * written +00:00 and show a UTC wall time.
 */
export function zoneIn(value: unknown, tz: string): string | undefined {
  const ms = garminTimeMs(value);
  return ms === undefined ? undefined : formatInZone(new Date(ms), tz);
}

// ---------------------------------------------------------------------------------------------
// Generic conversion of unknown fields
// ---------------------------------------------------------------------------------------------

type Category = "temperature" | "speed" | "time" | "cadence" | "power" | "heart_rate" | "depth" | "elevation" | "distance" | "weight" | "volume";

/** The kind of quantity a field name stands for (snake_case names). */
export function categoryOf(name: string): Category | undefined {
  if (/temp/.test(name)) return "temperature";
  if (/speed|velocity|per_second/.test(name)) return "speed";
  if (/(^|_)(time|duration|seconds)($|_)/.test(name)) return "time";
  if (/cadence/.test(name)) return "cadence";
  if (/power|watts/.test(name)) return "power";
  if (/heart_?rate|(^|_)hr($|_)|bpm/.test(name)) return "heart_rate";
  if (/depth|pool_?length/.test(name)) return "depth";
  if (/altitude|ascent|descent|elevation/.test(name)) return "elevation";
  if (/distance/.test(name)) return "distance";
  if (/weight|kilogram|kilos/.test(name)) return "weight";
  if (/(^|_)(water|hydration|fluid|intake)($|_)|_ml$|in_ml/.test(name)) return "volume";
  return undefined;
}

/** One numeric field in the answer's units: [name, value] pairs (a duration gives two). */
function convertNumber(name: string, value: number, category: Category | undefined, units: UnitChoice): Array<[string, unknown]> {
  switch (category) {
    case "temperature":
      return [[name, U.temperatureFromCelsius(value, units)]];
    case "speed":
      return [[name, U.speed(value, units)]];
    case "time": {
      // An epoch time, not a duration.
      if (value > 1e9) return [[name, new Date(epochMs(value) ?? 0).toISOString()]];
      const base = name.replace(/_(seconds|s|in_millis)($|_)/, "") || name;
      const seconds = name.includes("millis") || name.includes("InMillis") ? value / 1000 : value;
      return [
        [base, U.formatDuration(seconds)],
        [`${base}_s`, U.round(seconds, 1)],
      ];
    }
    case "cadence":
      return [[name, U.perMinute(value)]];
    case "power":
      return [[name, U.round(value)]];
    case "heart_rate":
      return [[name, U.round(value)]];
    case "depth":
      return [[name, U.depth(value, units)]];
    case "elevation":
      return [[name, U.elevation(value, units)]];
    case "distance":
      return [[name, U.distance(value, units)]];
    case "weight":
      return [[name, U.weight(value, units, 1)]];
    case "volume":
      return [[name, U.volume(value, units, 0)]];
    default:
      return [[name, Number.isInteger(value) ? value : U.round(value, 3)]];
  }
}

const MAX_ARRAY = 100;
const MAX_DEPTH = 5;

/**
 * An object with snake_case keys and its known units converted: Celsius to °C or °F, m/s to
 * km/h or mph, seconds to h:mm:ss plus _s, kg to lb, ml to fl oz, metres to km/mi or m/ft.
 * A field without a known unit is passed through. Null fields are left out.
 */
export function convertFields(obj: Obj, units: UnitChoice, parent?: Category, depth = 0): Obj {
  const out: Obj = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value === null || value === undefined) continue;
    if (depth === 0 && (key === "type" || key === "typeKey")) continue;
    const name = snakeCase(key) || key;
    const category = categoryOf(name) ?? parent;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) continue;
      for (const [k, v] of convertNumber(name, value, category, units)) out[k] = v;
    } else if (Array.isArray(value)) {
      out[name] = value.slice(0, MAX_ARRAY).map((item) => {
        if (typeof item === "number" && category && category !== "time") return convertNumber(name, item, category, units)[0]?.[1];
        if (isObject(item) && depth < MAX_DEPTH) return convertFields(item, units, category, depth + 1);
        return item;
      });
    } else if (isObject(value)) {
      if (depth < MAX_DEPTH) {
        const inner = convertFields(value, units, category, depth + 1);
        if (Object.keys(inner).length) out[name] = inner;
      }
    } else if (typeof value === "string") {
      out[name] = value;
    } else if (typeof value === "boolean") {
      out[name] = value;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Activities
// ---------------------------------------------------------------------------------------------

/** Sports where a pace per km or mi is how people think (on foot). */
const ON_FOOT: ReadonlySet<string> = new Set([
  "Running",
  "Trail running",
  "Treadmill",
  "Track running",
  "Vertical running",
  "Virtual run",
  "Walking",
  "Indoor walk",
  "Virtual walk",
  "Nordic walking",
  "Snow shoeing",
  "Hiking",
  "Trekking",
  "Mountaineering",
  "Frisbee golf",
  "Ski mountaineering",
]);
/** Sports with a pace per 100 m or 100 yd. */
const SWIM: ReadonlySet<string> = new Set(["Swimming", "Open water swimming"]);

/** The type key of an activity, or undefined. */
export function activityTypeOf(w: WireActivity | WireActivityDetail): string | undefined {
  const both = w as Partial<WireActivity> & Partial<WireActivityDetail>;
  const t = both.activityTypeDTO ?? both.activityType;
  const key = trimmed(t?.typeKey);
  return key ?? undefined;
}

/** The sport name of an activity: its type key, or "Unknown activity". */
export function sportOf(w: WireActivity | WireActivityDetail): string {
  return activityTypeOf(w) ?? "Unknown activity";
}

/**
 * The start of an activity in epoch milliseconds. Activities have ...Local (with an offset) and
 * ...GMT (UTC) start times; the local one is preferred (it is the user's own clock).
 */
export function activityStartMs(w: WireActivity | WireActivityDetail): number | undefined {
  const summary = isObject(w.summaryDTO) ? w.summaryDTO : w;
  return garminTimeMs(summary.startTimeLocal) ?? garminTimeMs(w.startTimeLocal) ?? garminTimeMs(summary.startTimeGMT) ?? garminTimeMs(w.startTimeGMT);
}

/** The activity's offset from UTC in minutes: from the time as written, else the user's zone. */
function offsetOf(w: WireActivity | WireActivityDetail, tz: string): number {
  const summary = isObject(w.summaryDTO) ? w.summaryDTO : w;
  for (const value of [summary.startTimeLocal, w.startTimeLocal]) {
    const offset = typeof value === "string" ? writtenOffsetMinutes(value) : undefined;
    if (offset !== undefined && Math.abs(offset) <= 18 * 60) return offset;
  }
  const start = activityStartMs(w);
  return start === undefined ? 0 : tzOffsetMinutes(new Date(start), tz);
}

/** Duration in seconds: duration, else elapsedDuration, else movingDuration. */
export function activityDurationS(w: WireActivity | WireActivityDetail): number | undefined {
  const summary = isObject(w.summaryDTO) ? w.summaryDTO : w;
  const d = positive(summary.duration) ?? positive(summary.elapsedDuration) ?? positive(summary.movingDuration);
  return d !== undefined && d < 1e6 ? d : undefined;
}

/** Average speed in m/s: averageSpeed, else distance / time. */
function avgSpeedOf(w: WireActivity | WireActivityDetail): number | undefined {
  const summary = isObject(w.summaryDTO) ? w.summaryDTO : w;
  const given = positive(summary.averageSpeed) ?? positive(summary.averageMovingSpeed);
  if (given !== undefined) return given;
  const d = positive(summary.distance);
  const t = positive(activityDurationS(w));
  return d !== undefined && t !== undefined ? d / t : undefined;
}

/** Pace text for the sport: per km or mi on foot, per 100 m or yd for swimming, else none. */
function paceFor(sport: string, w: WireActivity | WireActivityDetail, speedMs: number | undefined, units: UnitChoice): string | undefined {
  if (SWIM.has(sport)) return speedMs === undefined ? undefined : U.swimPaceFromSpeed(speedMs, units);
  if (!ON_FOOT.has(sport)) return undefined;
  const summary = isObject(w.summaryDTO) ? w.summaryDTO : w;
  const avgSpeed = speedMs ?? positive(summary.averageSpeed);
  if (avgSpeed === undefined) return undefined;
  return U.paceFromSpeed(avgSpeed, units);
}

/** A position from latitude and longitude ((0, 0) means "no position"). */
function latLon(lat: number | undefined, lon: number | undefined, alt: number | undefined, units: UnitChoice): Position | undefined {
  if (lat === undefined || lon === undefined) return undefined;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return undefined;
  const out: Position = { latitude: U.round(lat, 6), longitude: U.round(lon, 6) };
  if (alt !== undefined && Math.abs(alt) < 20_000) out.altitude = U.elevation(alt, units);
  return out;
}

export function toActivitySummary(w: WireActivity, units: UnitChoice, tz: string): ActivitySummary {
  const summary = w as WireActivity & WireActivitySummary;
  const sport = sportOf(w);
  const startMs = activityStartMs(w);
  const start = timeIn(w.startTimeLocal, tz) ?? zoneIn(w.startTimeGMT, tz);
  const durationS = activityDurationS(w) ?? 0;
  const endMs = garminTimeMs(w.endTimeGMT) ?? (startMs !== undefined && durationS > 0 ? startMs + durationS * 1000 : undefined);
  const speedMs = avgSpeedOf(w);
  const distance = positive(w.distance);
  const ascent = positive(w.elevationGain);
  const descent = positive(w.elevationLoss);
  const maxSpeed = positive(w.maxSpeed);
  const avgHr = firstPositive(w.averageHR);
  const maxHr = firstPositive(w.maxHR);
  const energy = positive(w.calories);
  const steps = positive(w.steps);
  const trainingEffect = U.round(firstPositive(w.aerobicTrainingEffect) ?? 0, 1) || undefined;
  const vo2 = positive(w.vO2MaxValue);
  return compact<ActivitySummary>({
    activity_id: U.num(w.activityId) ?? 0,
    sport,
    name: trimmed(w.activityName),
    start: start ?? "unknown",
    end: endMs === undefined ? undefined : zoneIn(endMs, tz),
    duration: U.formatDuration(durationS),
    duration_s: U.round(durationS),
    distance: distance === undefined ? undefined : U.distance(distance, units),
    ascent: ascent === undefined ? undefined : U.elevation(ascent, units),
    descent: descent === undefined ? undefined : U.elevation(descent, units),
    avg_speed: speedMs === undefined ? undefined : U.speed(speedMs, units),
    max_speed: maxSpeed === undefined ? undefined : U.speed(maxSpeed, units),
    avg_pace: paceFor(sport, summary, speedMs, units),
    avg_hr: avgHr === undefined ? undefined : U.round(avgHr),
    max_hr: maxHr === undefined ? undefined : U.round(maxHr),
    energy_kcal: energy === undefined ? undefined : U.round(energy),
    steps: steps === undefined ? undefined : U.round(steps),
    ...(trainingEffect !== undefined && trainingEffect <= 9.5 ? { training_effect: trainingEffect } : {}),
    vo2max: vo2 === undefined ? undefined : U.round(vo2, 1),
  });
}

/** One split of an activity (a Garmin splitSummary). */
export function toSplit(split: WireSplitSummary, w: WireActivityDetail, units: UnitChoice, tz: string): ActivitySplit {
  const startMs = activityStartMs(w);
  const splitStart = garminTimeMs(split.startTimeLocal) ?? garminTimeMs(split.startTimeGMT);
  const start_s = startMs !== undefined && splitStart !== undefined && splitStart >= startMs ? U.round((splitStart - startMs) / 1000, 1) : undefined;
  const durationS = positive(split.duration) ?? positive(split.elapsedDuration);
  const speedMs = positive(split.averageSpeed) ?? positive(split.averageMovingSpeed);
  const distance = positive(split.distance);
  const avgHr = firstPositive(split.averageHR);
  const maxHr = firstPositive(split.maxHR);
  const cadence = firstPositive(split.averageRunCadence, split.averageBikeCadence, split.averageSwimCadence);
  const sport = sportOf(w);
  return compact<ActivitySplit>({
    split: 0,
    start_s,
    duration: durationS === undefined ? undefined : U.formatDuration(durationS),
    duration_s: durationS === undefined ? undefined : U.round(durationS, 1),
    distance: distance === undefined ? undefined : U.distance(distance, units),
    avg_hr: avgHr === undefined ? undefined : U.round(avgHr),
    max_hr: maxHr === undefined ? undefined : U.round(maxHr),
    avg_speed: speedMs === undefined ? undefined : U.speed(speedMs, units),
    avg_pace: paceFor(sport, split as unknown as WireActivity, speedMs, units),
    ascent: positive(split.elevationGain) === undefined ? undefined : U.elevation(positive(split.elevationGain)!, units),
    descent: positive(split.elevationLoss) === undefined ? undefined : U.elevation(positive(split.elevationLoss)!, units),
    calories: positive(split.calories) === undefined ? undefined : U.round(positive(split.calories)!),
    ...(cadence !== undefined ? { avg_cadence: U.perMinute(cadence) } : {}),
  });
}

/** A full activity: its summary fields plus the detail's extras, in the answer's units. */
export function toActivity(w: WireActivityDetail, units: UnitChoice, tz: string): Activity {
  const sport = sportOf(w);
  const summary = isObject(w.summaryDTO) ? (w.summaryDTO as WireActivitySummary) : (w as unknown as WireActivitySummary);
  const startMs = activityStartMs(w);
  const start = timeIn(w.summaryDTO?.startTimeLocal, tz) ?? timeIn(w.startTimeLocal, tz) ?? zoneIn(w.summaryDTO?.startTimeGMT, tz) ?? zoneIn(w.startTimeGMT, tz);
  const offset = offsetOf(w, tz);
  const durationS = activityDurationS(w) ?? 0;
  const endMs = (startMs !== undefined ? startMs + durationS * 1000 : undefined);
  const speedMs = avgSpeedOf(w);
  const out: Activity = {
    activity_id: U.num(w.activityId) ?? 0,
    sport,
    start: start ?? "unknown",
    duration: U.formatDuration(durationS),
    duration_s: U.round(durationS),
    utc_offset: formatOffset(offset),
    units: U.unitLabels(units),
  };
  if (startMs !== undefined && durationS > 0) out.end = timeIn(endMs!, tz);
  const name = trimmed(w.activityName);
  if (name) out.name = name;
  const description = trimmed(w.description);
  if (description) out.description = description;

  const distance = positive(summary.distance);
  if (distance !== undefined) out.distance = U.distance(distance, units);
  if (positive(summary.elevationGain) !== undefined) out.ascent = U.elevation(positive(summary.elevationGain)!, units);
  if (positive(summary.elevationLoss) !== undefined) out.descent = U.elevation(positive(summary.elevationLoss)!, units);
  if (speedMs !== undefined) out.avg_speed = U.speed(speedMs, units);
  if (positive(summary.maxSpeed) !== undefined) out.max_speed = U.speed(positive(summary.maxSpeed)!, units);
  const pace = paceFor(sport, summary as unknown as WireActivity, speedMs, units);
  if (pace) out.avg_pace = pace;
  if (firstPositive(summary.averageHR) !== undefined) out.avg_hr = U.round(firstPositive(summary.averageHR)!);
  if (firstPositive(summary.maxHR) !== undefined) out.max_hr = U.round(firstPositive(summary.maxHR)!);
  if (positive(summary.calories) !== undefined) out.energy_kcal = U.round(positive(summary.calories)!);
  if (positive(summary.steps) !== undefined) out.steps = U.round(positive(summary.steps)!);
  if (positive(summary.trainingEffect) !== undefined) out.training_effect = U.round(positive(summary.trainingEffect)!, 1);
  // A null is "not recorded": absent, not 0.
  const vo2 = positive(summary.vO2MaxValue) ?? positive(isObject(w.metadataDTO) ? w.metadataDTO.vO2MaxValue : undefined);
  if (vo2 !== undefined) out.vo2max = U.round(vo2, 1);

  const minAlt = U.num(summary.minElevation);
  const maxAlt = U.num(summary.maxElevation);
  if (minAlt !== undefined && maxAlt !== undefined && !(minAlt === 0 && maxAlt === 0)) {
    out.min_altitude = U.elevation(minAlt, units);
    out.max_altitude = U.elevation(maxAlt, units);
  }
  const cadence = firstPositive(summary.averageRunCadence, summary.averageBikeCadence, summary.averageSwimCadence);
  if (cadence !== undefined) out.avg_cadence = U.perMinute(cadence);
  const cadenceMax = firstPositive(summary.maxRunCadence, summary.maxBikeCadence, summary.maxSwimCadence, summary.maxLapAvgRunCadence);
  if (cadenceMax !== undefined) out.max_cadence = U.perMinute(cadenceMax);

  const startPos = latLon(U.num(summary.startLatitude), U.num(summary.startLongitude), undefined, units);
  if (startPos) out.start_position = startPos;
  const endPos = latLon(U.num(summary.endLatitude), U.num(summary.endLongitude), undefined, units);
  if (endPos) out.end_position = endPos;
  if (U.num(summary.minTemperature) !== undefined && U.num(summary.maxTemperature) !== undefined) {
    out.min_temperature = U.temperatureFromCelsius(U.num(summary.minTemperature)!, units);
    out.max_temperature = U.temperatureFromCelsius(U.num(summary.maxTemperature)!, units);
  }
  if (firstPositive(summary.avgSpo2) !== undefined) out.avg_spo2_pct = U.round(firstPositive(summary.avgSpo2)!);
  if (firstPositive(summary.minSpo2) !== undefined) out.min_spo2_pct = U.round(firstPositive(summary.minSpo2)!);

  // Grouped extras: only the fields Garmin actually sent for this activity.
  const power: Obj = {};
  for (const key of ["averagePower", "maxPower", "maxPowerTwentyMinutes", "minPower", "normalizedPower", "functionalThresholdPower", "directFunctionalThresholdPower", "totalWork"] as const) {
    if (U.num(summary[key]) !== undefined) power[snakeCase(key)] = convertNumber(snakeCase(key), U.num(summary[key])!, categoryOf(snakeCase(key)), units)[0]?.[1];
  }
  if (Object.keys(power).length) out.power = power;

  const cycling: Obj = {};
  if (U.num(summary.averageBikeCadence) !== undefined) cycling.avg_cadence = U.perMinute(U.num(summary.averageBikeCadence)!);
  if (U.num(summary.maxBikeCadence) !== undefined) cycling.max_cadence = U.perMinute(U.num(summary.maxBikeCadence)!);
  if (U.num(summary.averageSeatedCadence) !== undefined) cycling.avg_seated_cadence = U.perMinute(U.num(summary.averageSeatedCadence)!);
  if (U.num(summary.averageStandingCadence) !== undefined) cycling.avg_standing_cadence = U.perMinute(U.num(summary.averageStandingCadence)!);
  if (U.num(summary.leftBalance) !== undefined && U.num(summary.rightBalance) !== undefined) {
    cycling.left_balance_pct = U.round(U.num(summary.leftBalance)!);
    cycling.right_balance_pct = U.round(U.num(summary.rightBalance)!);
  }
  if (Object.keys(cycling).length) out.cycling = cycling;

  const running: Obj = {};
  if (U.num(summary.averageRunCadence) !== undefined) running.avg_cadence = U.perMinute(U.num(summary.averageRunCadence)!);
  if (U.num(summary.maxRunCadence) !== undefined) running.max_cadence = U.perMinute(U.num(summary.maxRunCadence)!);
  if (U.num(summary.groundContactTime) !== undefined) running.ground_contact_time_ms = U.round(U.num(summary.groundContactTime)!);
  if (U.num(summary.strideLength) !== undefined) running.stride_length_m = U.round(U.num(summary.strideLength)!, 2);
  if (U.num(summary.verticalOscillation) !== undefined) running.vertical_oscillation_cm = U.round(U.num(summary.verticalOscillation)! * 100, 1);
  if (U.num(summary.verticalRatio) !== undefined) running.vertical_ratio = U.round(U.num(summary.verticalRatio)!, 1);
  if (U.num(summary.avgGforce) !== undefined) running.avg_gforce = U.round(U.num(summary.avgGforce)!, 1);
  if (U.num(summary.maxGforce) !== undefined) running.max_gforce = U.round(U.num(summary.maxGforce)!, 1);
  if (Object.keys(running).length) out.running_dynamics = running;

  const swim: Obj = {};
  if (U.num(summary.averageStrokeDistance) !== undefined) swim.avg_stroke_distance_m = U.round(U.num(summary.averageStrokeDistance)!, 2);
  if (U.num(summary.averageStrokeCadence) !== undefined) swim.avg_stroke_cadence = U.perMinute(U.num(summary.averageStrokeCadence)!);
  if (U.num(summary.averageSWOLF) !== undefined) swim.avg_swolf = U.round(U.num(summary.averageSWOLF)!);
  if (U.num(summary.minSWOLF) !== undefined) swim.min_swolf = U.round(U.num(summary.minSWOLF)!);
  if (U.num(summary.totalNumberOfStrokes) !== undefined) swim.total_strokes = U.round(U.num(summary.totalNumberOfStrokes)!);
  if (U.num(summary.poolLength) !== undefined) swim.pool_length_m = U.round(U.num(summary.poolLength)!);
  if (U.num(summary.numberOfActiveLengths) !== undefined) swim.active_lengths = U.round(U.num(summary.numberOfActiveLengths)!);
  if (Object.keys(swim).length) out.swim = swim;

  const dive: Obj = {};
  if (U.num(summary.maxDepth) !== undefined) dive.max_depth = U.depth(U.num(summary.maxDepth)!, units);
  if (U.num(summary.averageDepth) !== undefined) dive.avg_depth = U.depth(U.num(summary.averageDepth)!, units);
  if (positive(summary.bottomTime) !== undefined) dive.bottom_time = U.formatDuration(positive(summary.bottomTime)!);
  if (U.num(summary.diveCount) !== undefined && U.num(summary.diveCount)! > 1) dive.dive_count = U.round(U.num(summary.diveCount)!);
  if (isObject(w.diveInfo)) Object.assign(dive, convertFields(w.diveInfo as Obj, units));
  if (Object.keys(dive).length) out.dive = dive;

  const strength: Obj = {};
  if (U.num(summary.totalReps) !== undefined) strength.total_reps = U.round(U.num(summary.totalReps)!);
  if (U.num(summary.totalSets) !== undefined) strength.total_sets = U.round(U.num(summary.totalSets)!);
  if (U.num(summary.activeSets) !== undefined) strength.active_sets = U.round(U.num(summary.activeSets)!);
  if (Object.keys(strength).length) out.strength = strength;

  const stress: Obj = {};
  if (U.num(summary.avgStress) !== undefined) stress.avg = U.round(U.num(summary.avgStress)!);
  if (U.num(summary.maxStress) !== undefined) stress.max = U.round(U.num(summary.maxStress)!);
  if (U.num(summary.startStress) !== undefined) stress.start = U.round(U.num(summary.startStress)!);
  if (U.num(summary.endStress) !== undefined) stress.end = U.round(U.num(summary.endStress)!);
  if (Object.keys(stress).length) out.stress = stress;

  const battery: Obj = {};
  if (U.num(summary.beginPotentialStamina) !== undefined) battery.start = U.round(U.num(summary.beginPotentialStamina)!);
  if (U.num(summary.endPotentialStamina) !== undefined) battery.end = U.round(U.num(summary.endPotentialStamina)!);
  if (U.num(summary.minAvailableStamina) !== undefined) battery.min = U.round(U.num(summary.minAvailableStamina)!);
  if (U.num(summary.differenceBodyBattery) !== undefined) battery.change = U.round(U.num(summary.differenceBodyBattery)!);
  if (Object.keys(battery).length) out.body_battery = battery;

  if (U.num(summary.perceivedWorkoutEffort) !== undefined) out.perceived_effort = U.round(U.num(summary.perceivedWorkoutEffort)!);

  const sensors = Array.isArray(w.metadataDTO?.sensors) ? (w.metadataDTO!.sensors as unknown[]).filter(isObject).map((s) => convertFields(s as Obj, units)) : [];
  if (sensors.length) out.sensors = sensors;

  const splits = (Array.isArray(w.splitSummaries) ? w.splitSummaries : []).filter((s): s is WireSplitSummary => isObject(s)).slice(0, 200);
  if (splits.length) {
    let n = 0;
    out.splits = splits.map((s) => {
      n += 1;
      return { ...toSplit(s, w, units, tz), split: n };
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Daily wellness
// ---------------------------------------------------------------------------------------------

/** The calendar date of a daily record (the ...calendarDate of the wire, YYYY-MM-DD). */
function calendarDateOf(w: { calendarDate?: unknown; date?: unknown }): string | undefined {
  const value = w.calendarDate ?? w.date;
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) return value.slice(0, 10);
  return undefined;
}

/** One day of the v2 daily summaries. A value of 0 (or none) means "no data for the day": null. */
export function toDaySummary(w: WireDailySummary, units: UnitChoice, tz: string, vo2: WireVo2Max | undefined): DaySummary {
  const steps = w.movement?.steps;
  const stepGoal = U.num(steps?.goal);
  const nz = <T>(v: number | null | undefined, f: (n: number) => T): T | null =>
    v === undefined || v === null || v === 0 ? null : f(v);
  const out = compact<DaySummary>({
    date: calendarDateOf(w) ?? "unknown",
    steps: nz(steps?.value, (n) => U.round(n)),
    ...(stepGoal !== undefined && stepGoal > 0 ? { steps_goal: stepGoal } : {}),
    distance: nz(steps?.distanceInMeters, (n) => U.distance(n, units)),
    energy_kcal: nz(w.calories?.burnedTotal, (n) => U.round(n)),
    active_kcal: nz(w.calories?.burnedActive, (n) => U.round(n)),
    resting_kcal: nz(w.calories?.burnedResting, (n) => U.round(n)),
    consumed_kcal: nz(w.calories?.consumedValue, (n) => U.round(n)),
    moderate_intensity_minutes: nz(w.intensityMinutes?.moderate, (n) => U.round(n)),
    vigorous_intensity_minutes: nz(w.intensityMinutes?.vigorous, (n) => U.round(n)),
    resting_hr: nz(w.heartRate?.restingValue, (n) => U.round(n)),
    min_hr: nz(w.heartRate?.minValue, (n) => U.round(n)),
    max_hr: nz(w.heartRate?.maxValue, (n) => U.round(n)),
    stress_avg: nz(w.stress?.avgLevel, (n) => U.round(n)),
    stress_max: nz(w.stress?.maxLevel, (n) => U.round(n)),
    body_battery_min: nz(w.bodyBattery?.minValue, (n) => U.round(n)),
    body_battery_max: nz(w.bodyBattery?.maxValue, (n) => U.round(n)),
    body_battery_charged: nz(w.bodyBattery?.chargedValue, (n) => U.round(n)),
    body_battery_drained: nz(w.bodyBattery?.drainedValue, (n) => U.round(n)),
    water_ml: nz(w.hydration?.consumedInFractionalMl, (n) => U.volume(n, units, 0)),
    respiration_avg: nz(w.respiration?.avgValue, (n) => U.round(n)),
    spo2_avg: nz(w.pulseOx?.avgValue, (n) => U.round(n)),
    vo2max: nz(vo2?.generic?.vo2MaxPreciseValue, (n) => U.round(n, 1)),
  });
  // A day Garmin answered with nothing in: keep the row, mark it empty. The goal is a setting
  // (Garmin sends it every day), not data.
  const hasData = Object.entries(out).some(([key, v]) => key !== "date" && key !== "steps_goal" && v !== null && v !== undefined);
  if (!hasData) out.empty = true;
  return out;
}

/** One night of sleep. */
export function toSleepNight(w: WireSleep, units: UnitChoice, tz: string): SleepNight {
  const startMs = garminTimeMs(w.sleepStartTimestampLocal) ?? garminTimeMs(w.sleepStartTimestampGMT);
  const endMs = garminTimeMs(w.sleepEndTimestampLocal) ?? garminTimeMs(w.sleepEndTimestampGMT);
  const durationS = nonNegative(w.sleepTimeSeconds);
  const naps = Array.isArray(w.dailyNapDTOS) ? w.dailyNapDTOS : [];
  const napS = nonNegative(w.napTimeSeconds) ?? naps.reduce<number>((sum, n) => sum + (nonNegative(n.napTimeSec) ?? 0), 0);
  const start = timeIn(w.sleepStartTimestampLocal, tz) ?? zoneIn(w.sleepStartTimestampGMT, tz);
  const end = timeIn(w.sleepEndTimestampLocal, tz) ?? zoneIn(w.sleepEndTimestampGMT, tz);
  return compact<SleepNight>({
    date: calendarDateOf(w) ?? (startMs !== undefined ? new Date(startMs).toISOString().slice(0, 10) : "unknown"),
    is_nap: napS !== undefined && napS > 0 && (durationS === undefined || napS >= durationS),
    start,
    end,
    duration: durationS === undefined ? undefined : U.formatHoursMinutes(durationS),
    duration_s: durationS === undefined ? undefined : U.round(durationS),
    deep: nonNegative(w.deepSleepSeconds) === undefined ? undefined : U.formatHoursMinutes(nonNegative(w.deepSleepSeconds)!),
    deep_s: nonNegative(w.deepSleepSeconds) === undefined ? undefined : U.round(nonNegative(w.deepSleepSeconds)!),
    light: nonNegative(w.lightSleepSeconds) === undefined ? undefined : U.formatHoursMinutes(nonNegative(w.lightSleepSeconds)!),
    light_s: nonNegative(w.lightSleepSeconds) === undefined ? undefined : U.round(nonNegative(w.lightSleepSeconds)!),
    rem: nonNegative(w.remSleepSeconds) === undefined ? undefined : U.formatHoursMinutes(nonNegative(w.remSleepSeconds)!),
    rem_s: nonNegative(w.remSleepSeconds) === undefined ? undefined : U.round(nonNegative(w.remSleepSeconds)!),
    awake: nonNegative(w.awakeSleepSeconds) === undefined ? undefined : U.formatHoursMinutes(nonNegative(w.awakeSleepSeconds)!),
    awake_s: nonNegative(w.awakeSleepSeconds) === undefined ? undefined : U.round(nonNegative(w.awakeSleepSeconds)!),
    hr_avg: firstPositive(w.avgHeartRate, w.averageHeartRate) === undefined ? undefined : U.round(firstPositive(w.avgHeartRate, w.averageHeartRate)!),
    stress_avg: nonNegative(w.avgSleepStress) === undefined ? undefined : U.round(nonNegative(w.avgSleepStress)!),
    spo2_avg_pct: firstPositive(w.averageSpO2Value) === undefined ? undefined : U.round(firstPositive(w.averageSpO2Value)!, 1),
    spo2_min_pct: firstPositive(w.lowestSpO2Value) === undefined ? undefined : U.round(firstPositive(w.lowestSpO2Value)!, 1),
    respiration_avg: firstPositive(w.averageRespirationValue) === undefined ? undefined : U.round(firstPositive(w.averageRespirationValue)!, 1),
    score_feedback: trimmed(w.sleepScoreFeedback),
    note: trimmed(w.userNote),
  });
}

/** One day of stress, from the daily summary's stress block or the stress chart endpoint. */
export function toStressDay(w: WireStress | WireDailySummary, units: UnitChoice, tz: string): StressDay {
  const stress = isObject(w) && "stress" in w && isObject((w as WireDailySummary).stress) ? ((w as WireDailySummary).stress as Obj) : (w as WireStress);
  const values = isObject(stress.values) ? (stress.values as Obj) : stress as Obj;
  const avg = U.num(stress.avgLevel) ?? U.num(values.avg) ?? U.num(values.avgStress) ?? U.num(values.average);
  const max = U.num(stress.maxLevel) ?? U.num(values.max) ?? U.num(values.maxStress) ?? U.num(values.maximum);
  const prop = (key: string): number | null => {
    const n = U.num(stress[key]);
    if (n === undefined || n < 0) return null;
    return U.percent(n, 0);
  };
  // A 0 is Garmin's "no data" sentinel (a day without the watch), not a measurement.
  return compact<StressDay>({
    date: calendarDateOf(w as { calendarDate?: unknown }) ?? "unknown",
    avg: avg === undefined || avg <= 0 ? null : U.round(avg),
    max: max === undefined || max <= 0 ? null : U.round(max),
    rest_pct: prop("restProportion"),
    activity_pct: prop("activityProportion"),
    uncategorized_pct: prop("uncategorizedProportion"),
    low_pct: prop("lowStressProportion"),
    medium_pct: prop("mediumStressProportion"),
    high_pct: prop("highStressProportion"),
    qualifier: trimmed(stress.qualifier),
  });
}

/** One day of body battery, from the daily summary or the body battery reports. */
export function toBodyBatteryDay(w: WireBodyBattery | WireDailySummary, units: UnitChoice, tz: string): BodyBatteryDay {
  const battery = isObject(w) && "bodyBattery" in w && isObject((w as WireDailySummary).bodyBattery) ? ((w as WireDailySummary).bodyBattery as Obj) : (w as WireBodyBattery);
  const date = calendarDateOf(w as { calendarDate?: unknown }) ?? calendarDateOf(battery as { date?: unknown });
  const charged = nonNegative(battery.chargedValue) ?? nonNegative(battery.charged);
  const drained = nonNegative(battery.drainedValue) ?? nonNegative(battery.drained);
  // The daily summary block calls them activityEvents, the reports endpoint
  // bodyBatteryActivityEvent; the events themselves have the same fields.
  const rawEvents = Array.isArray(battery.activityEvents) ? battery.activityEvents : battery.bodyBatteryActivityEvent;
  const events = Array.isArray(rawEvents)
    ? (rawEvents as unknown[])
        .filter(isObject)
        .map((e): Obj =>
          compact({
            type: trimmed(e.eventType),
            start: zoneIn(e.eventStartTimeGmt, tz),
            impact: U.num(e.bodyBatteryImpact) === undefined || U.num(e.bodyBatteryImpact) === 0 ? undefined : U.round(U.num(e.bodyBatteryImpact)!),
            feedback: trimmed(e.shortFeedback) ?? trimmed(e.feedbackType),
            activity: trimmed(e.activityName),
            activity_id: U.num(e.activityId) ?? undefined,
            duration: U.num(e.durationInMillis) === undefined ? undefined : U.formatDuration(U.num(e.durationInMillis)! / 1000),
          }),
        )
    : [];
  const feedback = (event: unknown): string | undefined => {
    const e = isObject(event) ? (event as { feedbackShortType?: unknown }) : {};
    return trimmed(e.feedbackShortType);
  };
  const fb = feedback(battery.endOfDayBodyBatteryDynamicFeedbackEvent) ?? feedback(battery.bodyBatteryDynamicFeedbackEvent);
  return compact<BodyBatteryDay>({
    date: date ?? "unknown",
    min: U.num(battery.minValue) === undefined || U.num(battery.minValue) === 0 ? null : U.round(U.num(battery.minValue)!),
    max: U.num(battery.maxValue) === undefined || U.num(battery.maxValue) === 0 ? null : U.round(U.num(battery.maxValue)!),
    charged: charged === undefined ? null : U.round(charged),
    drained: drained === undefined ? null : U.round(drained),
    latest: U.num(battery.latestValue) === undefined || U.num(battery.latestValue) === 0 ? null : U.round(U.num(battery.latestValue)!),
    end_of_day: U.num(battery.endOfDayValue) === undefined || U.num(battery.endOfDayValue) === 0 ? null : U.round(U.num(battery.endOfDayValue)!),
    feedback: fb,
    ...(events.length ? { events } : {}),
  });
}

/** One day of heart rate. */
export function toHeartRateDay(w: WireHeartRate, units: UnitChoice, tz: string): HeartRateDay {
  const date = typeof w.calendarDate === "string" ? w.calendarDate.slice(0, 10) : isObject(w.calendarDate) ? (trimmed(w.calendarDate.date) ?? "unknown") : "unknown";
  // The values array is an in-day chart: its length is the number of measured minutes.
  const abnormalMinutes = Array.isArray(w.abnormalHRValuesArray) ? U.round(w.abnormalHRValuesArray.length / 4, 0) : undefined;
  return compact<HeartRateDay>({
    date,
    // 0 and below are Garmin's "no data" sentinels, as in the daily summary path.
    min: positive(w.minHeartRate) === undefined ? null : U.round(positive(w.minHeartRate)!),
    max: positive(w.maxHeartRate) === undefined ? null : U.round(positive(w.maxHeartRate)!),
    resting: positive(w.restingHeartRate) === undefined ? null : U.round(positive(w.restingHeartRate)!),
    // A 0 is "not recorded" (a day without the watch), not a 0 bpm average.
    resting_avg_7d: positive(w.lastSevenDaysAvgRestingHeartRate) === undefined ? null : U.round(positive(w.lastSevenDaysAvgRestingHeartRate)!),
    ...(abnormalMinutes !== undefined && abnormalMinutes > 0 ? { abnormal_minutes: abnormalMinutes } : {}),
  });
}

/** One day of HRV. */
export function toHrvDay(w: WireHrvSummary, units: UnitChoice, tz: string): HrvDay {
  return compact<HrvDay>({
    date: calendarDateOf(w) ?? "unknown",
    last_night_avg: nonNegative(w.lastNightAvg) === undefined ? null : U.round(nonNegative(w.lastNightAvg)!),
    weekly_avg: nonNegative(w.weeklyAvg) === undefined ? null : U.round(nonNegative(w.weeklyAvg)!),
    baseline: U.num(w.baseline?.balancedLow) !== undefined && U.num(w.baseline?.balancedUpper) !== undefined ? U.round((U.num(w.baseline!.balancedLow)! + U.num(w.baseline!.balancedUpper)!) / 2) : null,
    status: trimmed(w.status),
    feedback: trimmed(w.feedbackPhrase),
  });
}

/** One day of weight. */
export function toWeightDay(w: WireWeight, units: UnitChoice, tz: string): WeightDay {
  return compact<WeightDay>({
    date: calendarDateOf(w) ?? "unknown",
    weight: U.num(w.weight) === undefined || U.num(w.weight) === 0 ? null : U.weight(U.num(w.weight)!, units, 1),
    bmi: U.num(w.bmi) === undefined ? null : U.round(U.num(w.bmi)!, 1),
    body_fat_pct: U.num(w.bodyFat) === undefined || U.num(w.bodyFat) === 0 ? null : U.round(U.num(w.bodyFat)!, 1),
    body_water_pct: U.num(w.bodyWater) === undefined || U.num(w.bodyWater) === 0 ? null : U.round(U.num(w.bodyWater)!, 1),
    delta: U.num(w.weightDelta) === undefined ? null : U.weight(U.num(w.weightDelta)!, units, 1),
  });
}

/** The fitness age as of `date` (the date the service asked Garmin for). */
export function toFitnessAge(w: WireFitnessAge, units: UnitChoice, tz: string, date: string): FitnessAgeInfo {
  const components = isObject(w.components) ? (w.components as Record<string, Obj>) : {};
  const priority = Object.entries(components)
    .map(([name, c]) => ({ name, priority: U.num(c.priority) ?? 0, stale: c.stale === true }))
    .filter((c) => !c.stale)
    .sort((a, b) => b.priority - a.priority)[0]?.name;
  return compact<FitnessAgeInfo>({
    date,
    // A 0 is "not recorded", not an age.
    chronological_age: positive(w.chronologicalAge) === undefined ? null : U.round(positive(w.chronologicalAge)!),
    fitness_age: positive(w.fitnessAge) === undefined ? null : U.round(positive(w.fitnessAge)!, 1),
    achievable_fitness_age: positive(w.achievableFitnessAge) === undefined ? null : U.round(positive(w.achievableFitnessAge)!, 1),
    previous_fitness_age: positive(w.previousFitnessAge) === undefined ? null : U.round(positive(w.previousFitnessAge)!, 1),
    priority_component: priority,
    invalid_reason: trimmed(w.invalidReason),
  });
}

/** One day of VO2max. */
export function toVo2MaxDay(w: WireVo2Max, units: UnitChoice, tz: string): Vo2MaxDay {
  const date = w.generic?.calendarDate ?? w.cycling?.calendarDate ?? w.rowing?.calendarDate;
  return compact<Vo2MaxDay>({
    date: typeof date === "string" ? date.slice(0, 10) : "unknown",
    // A 0 is "not recorded", not a measurement.
    generic: positive(w.generic?.vo2MaxPreciseValue) === undefined ? null : U.round(positive(w.generic?.vo2MaxPreciseValue)!, 1),
    cycling: positive(w.cycling?.vo2MaxPreciseValue) === undefined ? null : U.round(positive(w.cycling?.vo2MaxPreciseValue)!, 1),
    rowing: positive(w.rowing?.vo2MaxPreciseValue) === undefined ? null : U.round(positive(w.rowing?.vo2MaxPreciseValue)!, 1),
  });
}

/** The connected account (garmin_account_info). */
export function toAccountInfo(s: WireSettings, token: { expiresAt?: number }): AccountInfo {
  return compact<AccountInfo>({
    display_name: trimmed(s.displayName) ?? "Garmin",
    locale: trimmed(s.preferredLocale),
    measurement_system: s.measurementSystem ? s.measurementSystem.toLowerCase().replace(/_/g, " ") : undefined,
    time_zone: trimmed(s.timeZone),
    token_expires_at: token.expiresAt === undefined ? undefined : new Date(token.expiresAt).toISOString(),
  });
}
