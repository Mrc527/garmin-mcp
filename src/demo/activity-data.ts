/**
 * Invented sample data of a demo account (docs/DESIGN.md section 10): everything the
 * ActivityBackend can answer for "Alex Demo", built deterministically. The shapes are the
 * Personal API's wire shapes (src/activity/types.ts), in the units Garmin sends (meters,
 * seconds, kg, ml, degrees), so the demo answers go through the same conversion as real data.
 *
 * The data of a day depends only on the day: the sample of 2026-05-01 is the same for every
 * demo account and every reset. Only the span of days (DATA_DAYS) and "today" move.
 */

import { DAY_MS, addDays, daysBetween, formatInZone, startOfDay, toWallTime } from "../util/dates.js";
import type {
  WireActivity,
  WireActivityDetail,
  WireActivitySummary,
  WireActivityType,
  WireBodyBattery,
  WireDailySummary,
  WireFitnessAge,
  WireHeartRate,
  WireHrvSummary,
  WireSettings,
  WireSleep,
  WireStress,
  WireSteps,
  WireVo2Max,
  WireWeight,
} from "../activity/types.js";

// ---------------------------------------------------------------------------------------------
// The demo person
// ---------------------------------------------------------------------------------------------

export const DEMO_NAME = "Alex Demo";
export const DEMO_USERNAME = "alexdemo";
/** The profile display name the demo's settings answer with. */
export const DEMO_ADDRESS = DEMO_NAME;
export const DEMO_TIME_ZONE = "Europe/Zurich";

/** The most recent days with sample data (including today). */
export const DATA_DAYS = 92;

// ---------------------------------------------------------------------------------------------
// Deterministic randomness
// ---------------------------------------------------------------------------------------------

/** A 32-bit hash of a string (FNV-1a), as an unsigned number. */
function seedOf(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** A pseudo-random number generator (mulberry32) seeded from a string: same seed, same stream. */
export function rngOf(seed: string): () => number {
  let a = seedOf(seed);
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A number in [min, max] (whole numbers when `whole`). */
function range(r: () => number, min: number, max: number, whole = false): number {
  const v = min + r() * (max - min);
  return whole ? Math.round(v) : v;
}

/** One element of the list, weighted when weights are given. */
function pick<T>(r: () => number, items: readonly T[], weights?: readonly number[]): T {
  if (!weights) return items[Math.floor(r() * items.length)]!;
  const total = weights.reduce((a, b) => a + b, 0);
  let x = r() * total;
  for (let i = 0; i < items.length; i++) {
    x -= weights[i]!;
    if (x <= 0) return items[i]!;
  }
  return items[items.length - 1]!;
}

/** True with probability p. */
function chance(r: () => number, p: number): boolean {
  return r() < p;
}

const round1 = (x: number) => Math.round(x * 10) / 10;
const round2 = (x: number) => Math.round(x * 100) / 100;

// ---------------------------------------------------------------------------------------------
// Activities
// ---------------------------------------------------------------------------------------------

/** The sports the demo trains, with the type keys of the Personal API. */
interface SportSpec {
  /** The type key (Garmin's typeKey of the sport). */
  key: string;
  /** How often one of these happens per day of the week (0 to 1, as a share of days). */
  share: number;
  /** Names the activity is given. */
  names: readonly string[];
  make(r: () => number, startMs: number, tz: string): DemoActivityData;
}

export interface DemoActivityData {
  wire: WireActivity;
  detail: WireActivityDetail;
}

/** An ISO 8601 string with the zone's offset, from an instant. */
function isoLocal(ms: number, tz: string): string {
  return formatInZone(new Date(ms), tz);
}

/** An ISO 8601 string in UTC ("...Z"), from an instant. */
function isoUtc(ms: number): string {
  return new Date(ms).toISOString().replace(".000Z", "Z");
}

const TYPE_IDS: Record<string, number> = {
  Running: 1,
  "Trail running": 1,
  Cycling: 2,
  "Mountain biking": 2,
  Hiking: 4,
  "Open water swimming": 6,
  "Strength training": 11,
  Yoga: 15,
};

const PARENT_IDS: Record<string, number> = { Running: 1, "Trail running": 1, Cycling: 2, "Mountain biking": 2, Hiking: 4, "Open water swimming": 6, "Strength training": 11, Yoga: 15 };

function activityType(key: string): WireActivityType {
  return { typeId: TYPE_IDS[key]!, typeKey: key, parentTypeId: PARENT_IDS[key]! };
}

/** The base fields every demo activity has, then the sport-specific ones. */
function base(wire: WireActivity, detail: WireActivityDetail): void {
  const s = detail.summaryDTO;
  wire.activityName = detail.activityName;
  wire.startTimeLocal = s?.startTimeLocal ?? null;
  wire.startTimeGMT = s?.startTimeGMT ?? null;
  if (typeof s?.duration === "number") wire.endTimeGMT = s.startTimeGMT ? isoUtc(Date.parse(s.startTimeGMT) + s.duration * 1000) : null;
  wire.activityType = detail.activityTypeDTO ?? undefined;
  wire.distance = detail.summaryDTO?.distance ?? null;
  wire.duration = detail.summaryDTO?.duration ?? null;
  wire.elapsedDuration = detail.summaryDTO?.duration ?? null;
  wire.elevationGain = detail.summaryDTO?.elevationGain ?? null;
  wire.elevationLoss = detail.summaryDTO?.elevationLoss ?? null;
  wire.averageSpeed = detail.summaryDTO?.averageSpeed ?? null;
  wire.maxSpeed = detail.summaryDTO?.maxSpeed ?? null;
  wire.startLatitude = detail.summaryDTO?.startLatitude ?? null;
  wire.startLongitude = detail.summaryDTO?.startLongitude ?? null;
  wire.endLatitude = detail.summaryDTO?.endLatitude ?? null;
  wire.endLongitude = detail.summaryDTO?.endLongitude ?? null;
  wire.calories = detail.summaryDTO?.calories ?? null;
  wire.averageHR = detail.summaryDTO?.averageHR ?? null;
  wire.maxHR = detail.summaryDTO?.maxHR ?? null;
  wire.steps = detail.summaryDTO?.steps ?? null;
  wire.minTemperature = detail.summaryDTO?.minTemperature ?? null;
  wire.maxTemperature = detail.summaryDTO?.maxTemperature ?? null;
  wire.aerobicTrainingEffect = null;
  wire.anaerobicTrainingEffect = detail.summaryDTO?.anaerobicTrainingEffect ?? null;
  wire.trainingStressScore = detail.summaryDTO?.trainingStressScore ?? null;
  // The search row also carries the aerobic training effect and VO2max; the detail's summary
  // does not, so the sports() branches set them on the summary object and they are read back here.
  const extra = detail.summaryDTO as (WireActivitySummary & { aerobicTrainingEffect?: number | null; vO2MaxValue?: number | null }) | null | undefined;
  if (extra) {
    if (typeof extra.aerobicTrainingEffect === "number") wire.aerobicTrainingEffect = extra.aerobicTrainingEffect;
    if (typeof extra.vO2MaxValue === "number") wire.vO2MaxValue = extra.vO2MaxValue;
  }
}

function sports(key: string, r: () => number, startMs: number, tz: string): DemoActivityData {
  const detail: WireActivityDetail = { activityName: pick(r, namesOf(key)) };
  const wire: WireActivity = {};
  detail.activityTypeDTO = activityType(key);
  detail.summaryDTO = { startTimeLocal: isoLocal(startMs, tz), startTimeGMT: isoUtc(startMs) };
  switch (key) {
    case "Running":
    case "Trail running": {
      const paceS = range(r, 250, 350); // seconds per km
      const durationS = range(r, 20, 60) * 60;
      const distance = durationS / paceS;
      Object.assign(detail.summaryDTO!, {
        duration: durationS,
        movingDuration: Math.round(durationS * 0.97),
        distance,
        averageSpeed: 3600 / paceS,
        maxSpeed: (3600 / paceS) * range(r, 1.3, 1.8),
        elevationGain: Math.round(range(r, 10, key === "Trail running" ? 400 : 120)),
        elevationLoss: Math.round(range(r, 10, key === "Trail running" ? 380 : 110)),
        minElevation: range(r, 380, 520),
        maxElevation: range(r, 380, 520) + 40,
        averageHR: Math.round(range(r, 138, 172)),
        minHR: Math.round(range(r, 88, 100)),
        maxHR: Math.round(range(r, 165, 188)),
        calories: Math.round(durationS * 0.02 + distance * 1.0),
        steps: Math.round(distance / 0.74),
        averageRunCadence: Math.round(range(r, 162, 188)),
        maxRunCadence: Math.round(range(r, 190, 215)),
        minTemperature: round1(range(r, 2, 14)),
        maxTemperature: round1(range(r, 8, 22)),
        aerobicTrainingEffect: round1(range(r, 2.4, 4.2)),
        anaerobicTrainingEffect: chance(r, 0.3) ? round1(range(r, 1, 2.4)) : undefined,
        trainingStressScore: Math.round(range(r, 4, 14)),
        vO2MaxValue: round1(range(r, 44, 55)),
        perceivedWorkoutEffort: Math.round(range(r, 2, 5)),
      });
      detail.endTimeGMT = isoUtc(startMs + durationS * 1000);
      break;
    }
    case "Cycling":
    case "Mountain biking": {
      const speed = range(r, 20, 34); // km/h
      const durationS = range(r, 45, 110) * 60;
      const distance = (speed / 3.6) * durationS;
      Object.assign(detail.summaryDTO!, {
        duration: durationS,
        movingDuration: Math.round(durationS * 0.93),
        distance,
        averageSpeed: speed,
        averageMovingSpeed: speed / 0.93,
        maxSpeed: speed * range(r, 1.2, 1.6),
        elevationGain: Math.round(range(r, 80, key === "Mountain biking" ? 900 : 400)),
        elevationLoss: Math.round(range(r, 80, key === "Mountain biking" ? 880 : 380)),
        minElevation: range(r, 380, 520),
        maxElevation: range(r, 380, 520) + 150,
        averageHR: Math.round(range(r, 125, 158)),
        minHR: Math.round(range(r, 85, 95)),
        maxHR: Math.round(range(r, 160, 185)),
        calories: Math.round(durationS * 0.02 + distance * 0.09),
        averageBikeCadence: Math.round(range(r, 82, 95)),
        maxBikeCadence: Math.round(range(r, 100, 118)),
        averagePower: Math.round(range(r, 170, 300)),
        maxPower: Math.round(range(r, 700, 1100)),
        normalizedPower: Math.round(range(r, 180, 310)),
        minTemperature: round1(range(r, 4, 16)),
        maxTemperature: round1(range(r, 12, 26)),
        aerobicTrainingEffect: round1(range(r, 2.8, 4.6)),
        trainingStressScore: Math.round(range(r, 6, 18)),
        vO2MaxValue: round1(range(r, 42, 54)),
      });
      detail.endTimeGMT = isoUtc(startMs + durationS * 1000);
      break;
    }
    case "Hiking": {
      const speed = range(r, 3.4, 5.2); // km/h
      const durationS = range(r, 60, 160) * 60;
      const distance = (speed / 3.6) * durationS;
      Object.assign(detail.summaryDTO!, {
        duration: durationS,
        movingDuration: Math.round(durationS * 0.9),
        distance,
        averageSpeed: speed,
        maxSpeed: speed * range(r, 1.1, 1.4),
        elevationGain: Math.round(range(r, 300, 1000)),
        elevationLoss: Math.round(range(r, 280, 980)),
        minElevation: range(r, 400, 700),
        maxElevation: range(r, 400, 700) + 500,
        averageHR: Math.round(range(r, 105, 138)),
        minHR: Math.round(range(r, 62, 72)),
        maxHR: Math.round(range(r, 140, 168)),
        calories: Math.round(durationS * 0.016 + distance * 0.35),
        steps: Math.round(durationS / 3.1),
        minTemperature: round1(range(r, 0, 10)),
        maxTemperature: round1(range(r, 8, 20)),
        perceivedWorkoutEffort: Math.round(range(r, 1, 4)),
      });
      detail.endTimeGMT = isoUtc(startMs + durationS * 1000);
      break;
    }
    case "Open water swimming": {
      const speed = range(r, 0.65, 1.05); // m/s
      const durationS = range(r, 30, 65) * 60;
      const distance = speed * durationS;
      Object.assign(detail.summaryDTO!, {
        duration: durationS,
        movingDuration: Math.round(durationS * 0.95),
        distance,
        averageSpeed: speed * 3.6,
        maxSpeed: speed * 3.6 * range(r, 1.2, 1.5),
        averageHR: Math.round(range(r, 128, 152)),
        minHR: Math.round(range(r, 80, 90)),
        maxHR: Math.round(range(r, 158, 180)),
        calories: Math.round(durationS * 0.02 + distance * 0.2),
        averageSwimCadence: Math.round(range(r, 38, 52)),
        maxSwimCadence: Math.round(range(r, 55, 70)),
        averageSWOLF: Math.round(range(r, 68, 92)),
        totalNumberOfStrokes: Math.round(distance / range(r, 1.6, 2.4)),
        numberOfActiveLengths: Math.round(distance / 200),
        poolLength: 0,
        unitOfPoolLength: "meters",
        minTemperature: round1(range(r, 14, 21)),
        maxTemperature: round1(range(r, 17, 24)),
        aerobicTrainingEffect: round1(range(r, 2.6, 4)),
      });
      detail.endTimeGMT = isoUtc(startMs + durationS * 1000);
      break;
    }
    default: {
      // Strength training and yoga: no distance or speed.
      const durationS = range(r, 30, 55) * 60;
      Object.assign(detail.summaryDTO!, {
        duration: durationS,
        movingDuration: Math.round(durationS * 0.8),
        averageHR: Math.round(range(r, 95, 132)),
        minHR: Math.round(range(r, 58, 68)),
        maxHR: Math.round(range(r, 135, 162)),
        calories: Math.round(range(r, 140, 380)),
        perceivedWorkoutEffort: Math.round(range(r, 2, 5)),
      });
      detail.endTimeGMT = isoUtc(startMs + durationS * 1000);
      break;
    }
  }
  // A few activities have a short note from the user.
  if (chance(r, 0.25)) detail.description = pick(r, ["Felt strong today.", "Sore legs afterwards.", "Good session.", "A bit windy out."]);
  // GPS for the outdoor sports.
  const outdoor = !["Strength training", "Yoga"].includes(key);
  if (outdoor) {
    detail.summaryDTO!.startLatitude = 47.3769 + range(r, -0.08, 0.08);
    detail.summaryDTO!.startLongitude = 8.5417 + range(r, -0.08, 0.08);
    detail.summaryDTO!.endLatitude = detail.summaryDTO!.startLatitude! + range(r, -0.03, 0.03);
    detail.summaryDTO!.endLongitude = detail.summaryDTO!.startLongitude! + range(r, -0.03, 0.03);
    (detail as { hasPolyline?: unknown }).hasPolyline = true;
  }
  base(wire, detail);
  return { wire, detail };
}

const SPORT_NAMES: Record<string, readonly string[]> = {
  Running: ["Morning run", "Evening run", "Tempo run", "Long run", "Easy run"],
  "Trail running": ["Trail run", "Forest loop"],
  Cycling: ["Road ride", "Evening ride", "Long ride"],
  "Mountain biking": ["Mountain bike", "Trail ride"],
  Hiking: ["Hike", "Lake loop", "Sunday hike"],
  "Open water swimming": ["Lake swim", "Open water"],
  "Strength training": ["Strength session", "Leg day", "Upper body"],
  Yoga: ["Yoga", "Morning yoga"],
};

function namesOf(key: string): readonly string[] {
  return SPORT_NAMES[key] ?? ["Workout"];
}

/**
 * The demo's activities, oldest first: a few times a week, the outdoor sports on the
 * weekend more often. Deterministic per day and hour; a session that has not started by
 * `nowMs` yet is not in (it has not happened).
 */
export function planActivities(firstDate: string, today: string, tz: string, nowMs: number): DemoActivityData[] {
  const out: DemoActivityData[] = [];
  let id = 1000000;
  for (let date = firstDate; date <= today; date = addDays(date, 1)) {
    const dayStart = startOfDay(date, tz).getTime();
    const w = toWallTime(new Date(dayStart), tz);
    const dow = new Date(Date.UTC(w.year, w.month - 1, w.day)).getUTCDay(); // 0 = Sunday
    const weekend = dow === 0 || dow === 6;
    const sportR = rngOf(`sport:${date}`);
    // A morning session most days, an evening one about half of the days.
    const sessions = [
      { hour: 7 + Math.floor(sportR() * 2), minute: Math.floor(sportR() * 50), p: 0.6 },
      { hour: 18 + Math.floor(sportR() * 2), minute: Math.floor(sportR() * 50), p: 0.45 },
    ];
    for (const s of sessions) {
      if (!chance(sportR, s.p)) continue;
      const key = pick(sportR, ["Running", "Running", "Cycling", "Open water swimming", "Hiking", "Strength training"]) as string;
      const chosen = weekend && sportR() < 0.4 ? pick(sportR, ["Trail running", "Mountain biking", "Hiking"]) : key;
      const startMs = dayStart + s.hour * 3_600_000 + s.minute * 60_000;
      if (startMs > nowMs) continue; // not done yet
      const a = sports(chosen, rngOf(`data:${date}:${id}`), startMs, tz);
      a.wire.activityId = ++id;
      a.detail.activityId = id;
      a.wire.activityUUID = a.detail.activityUUID = `demo-${id}`;
      a.wire.locationName = a.detail.locationName = "Zürich";
      out.push(a);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Daily wellness data, one row per calendar day
// ---------------------------------------------------------------------------------------------

export interface DemoDay {
  summary: WireDailySummary;
  sleep: WireSleep;
  stress: WireStress;
  heartRate: WireHeartRate;
  bodyBattery: WireBodyBattery;
  hrv: WireHrvSummary;
  weight: WireWeight | null;
  vo2max: WireVo2Max | null;
  steps: WireSteps;
}

export const DEMO_SETTINGS: WireSettings = {
  displayName: DEMO_ADDRESS,
  preferredLocale: "en",
  measurementSystem: "METRIC",
  timeZone: DEMO_TIME_ZONE,
};

/**
 * The wellness data of one day. The day has data while the watch was on (about 5% of days it
 * was off: then the summary is nearly empty, like a day Garmin answers with nothing).
 */
export function makeDay(date: string, tz: string, weightKg: number): DemoDay {
  const r = rngOf(`day:${date}`);
  const dayStart = startOfDay(date, tz).getTime();
  const watchOn = chance(r, 0.95);

  const steps = watchOn ? Math.round(range(r, 2200, 14500)) : 0;
  const summary: WireDailySummary = {
    uuid: `demo-day-${date}`,
    calendarDate: date,
    source: "Watch",
    includesWellnessData: watchOn,
    includesActivityData: watchOn,
    movement: watchOn ? { steps: { goal: 10000, value: steps, distanceInMeters: Math.round((steps / 1350) * 10) / 10 } } : { steps: { goal: 10000, value: 0, distanceInMeters: 0 } },
    calories: watchOn
      ? {
          burnedResting: Math.round(range(r, 1350, 1650)),
          burnedActive: Math.round(range(r, 150, 650)),
          burnedTotal: 0,
          consumedGoal: 2400,
          consumedValue: chance(r, 0.7) ? Math.round(range(r, 1200, 2600)) : 0,
        }
      : { burnedResting: 0, burnedActive: 0, burnedTotal: 0 },
    heartRate: watchOn ? { minValue: Math.round(range(r, 42, 52)), maxValue: Math.round(range(r, 140, 175)), restingValue: Math.round(range(r, 52, 66)) } : undefined,
    intensityMinutes: watchOn ? { goal: 30, moderate: Math.round(range(r, 0, 40)), vigorous: Math.round(range(r, 0, 25)) } : undefined,
    stress: watchOn
      ? {
          avgLevel: Math.round(range(r, 18, 48)),
          maxLevel: Math.round(range(r, 55, 92)),
          restProportion: round1(range(r, 0.2, 0.45)),
          activityProportion: round1(range(r, 0.1, 0.3)),
          uncategorizedProportion: round1(range(r, 0.1, 0.3)),
          qualifier: "moderate",
        }
      : undefined,
    bodyBattery: watchOn
      ? { minValue: Math.round(range(r, 5, 35)), maxValue: Math.round(range(r, 75, 100)), chargedValue: Math.round(range(r, 10, 60)), drainedValue: Math.round(range(r, 5, 45)), latestValue: Math.round(range(r, 20, 80)), endOfDayValue: Math.round(range(r, 15, 70)) }
      : undefined,
    hydration: watchOn && chance(r, 0.8) ? { goalInMl: 3000, consumedInFractionalMl: Math.round(range(r, 800, 3200) * 10) / 10 } : undefined,
    respiration: watchOn ? { avgValue: Math.round(range(r, 11, 16)), maxValue: Math.round(range(r, 18, 28)), minValue: Math.round(range(r, 9, 12)) } : undefined,
    pulseOx: watchOn && chance(r, 0.9) ? { avgValue: Math.round(range(r, 94, 99)), minValue: Math.round(range(r, 88, 95)), latestValue: Math.round(range(r, 94, 99)) } : undefined,
  };
  if (summary.calories) summary.calories.burnedTotal = (summary.calories.burnedResting ?? 0) + (summary.calories.burnedActive ?? 0);

  // Sleep: one night belonging to `date` (it starts on the evening before), sometimes a nap.
  const prev = addDays(date, -1);
  const startMs = startOfDay(prev, tz).getTime() + (22 * 60 + Math.floor(range(r, 0, 50))) * 60_000;
  const endMs = startOfDay(date, tz).getTime() + (6 * 60 + Math.floor(range(r, 0, 60))) * 60_000;
  const totalS = Math.max(0, Math.round((endMs - startMs) / 1000));
  const deepS = Math.round(totalS * range(r, 0.12, 0.22));
  const remS = Math.round(totalS * range(r, 0.18, 0.28));
  const lightS = Math.round(totalS * range(r, 0.4, 0.55));
  const sleep: WireSleep = {
    id: seedOf(date) % 1_000_000,
    calendarDate: date,
    sleepTimeSeconds: totalS,
    sleepWindowConfirmed: true,
    sleepStartTimestampGMT: isoUtc(startMs),
    sleepEndTimestampGMT: isoUtc(endMs),
    sleepStartTimestampLocal: isoLocal(startMs, tz),
    sleepEndTimestampLocal: isoLocal(endMs, tz),
    deepSleepSeconds: deepS,
    lightSleepSeconds: lightS,
    remSleepSeconds: remS,
    awakeSleepSeconds: totalS - deepS - remS - lightS,
    averageHeartRate: Math.round(range(r, 48, 62)),
    avgSleepStress: Math.round(range(r, 8, 30)),
    averageSpO2Value: Math.round(range(r, 93, 98)),
    lowestSpO2Value: Math.round(range(r, 86, 93)),
    averageRespirationValue: Math.round(range(r, 10, 15)),
    awakeCount: Math.round(range(r, 0, 8)),
    sleepScoreFeedback: pick(r, ["Great sleep", "Good sleep", "Fair sleep", "Below average sleep"]),
  };
  if (chance(r, 0.18)) {
    const napS = Math.round(range(r, 15, 55) * 60);
    const napStart = startOfDay(date, tz).getTime() + (13 * 60 + Math.floor(r() * 60)) * 60_000;
    sleep.napTimeSeconds = napS;
    sleep.dailyNapDTOS = [
      {
        calendarDate: date,
        napTimeSec: napS,
        napStartTimestampGMT: isoUtc(napStart),
        napEndTimestampGMT: isoUtc(napStart + napS * 1000),
        napFeedback: "Restorative nap",
      },
    ];
  }

  const stress: WireStress = {
    calendarDate: date,
    values: {
      avgStress: summary.stress?.avgLevel ?? 0,
      maxStress: summary.stress?.maxLevel ?? 0,
      minStress: watchOn ? Math.round(range(r, 5, 20)) : 0,
    },
  };

  const resting = summary.heartRate?.restingValue ?? 0;
  const heartRate: WireHeartRate = {
    calendarDate: { date, localDate: date },
    startTimestampGMT: isoUtc(dayStart),
    endTimestampGMT: isoUtc(dayStart + DAY_MS),
    maxHeartRate: summary.heartRate?.maxValue ?? 0,
    minHeartRate: summary.heartRate?.minValue ?? 0,
    restingHeartRate: resting,
    lastSevenDaysAvgRestingHeartRate: resting ? Math.round(resting + range(r, -4, 4)) : 0,
    abnormalHrThresholdValue: 180,
  };

  const bbEnd = isoLocal(dayStart + DAY_MS - 60_000, tz);
  const bodyBattery: WireBodyBattery = {
    date,
    charged: summary.bodyBattery?.chargedValue ?? 0,
    drained: summary.bodyBattery?.drainedValue ?? 0,
    startTimestampGMT: isoUtc(dayStart),
    endTimestampGMT: isoUtc(dayStart + DAY_MS),
    bodyBatteryDynamicFeedbackEvent: {
      eventTimestampGmt: isoUtc(startOfDay(date, tz).getTime() + 7 * 3_600_000),
      bodyBatteryLevel: "High",
      feedbackShortType: "Good start",
    },
    endOfDayBodyBatteryDynamicFeedbackEvent: {
      eventTimestampGmt: bbEnd,
      bodyBatteryLevel: summary.bodyBattery && summary.bodyBattery.endOfDayValue! > 50 ? "High" : "Low",
      feedbackShortType: summary.bodyBattery && summary.bodyBattery.endOfDayValue! > 50 ? "A good day" : "A tiring day",
    },
    bodyBatteryActivityEvent: [
      { eventType: "Sleep", eventStartTimeGmt: isoUtc(startMs), bodyBatteryImpact: Math.round(range(r, 20, 55)), shortFeedback: "Recovering" },
    ],
  };

  const lastNight = Math.round(range(r, 38, 95));
  const hrv: WireHrvSummary = {
    calendarDate: date,
    lastNightAvg: lastNight,
    weeklyAvg: Math.round(lastNight + range(r, -12, 12)),
    lastNight5MinHigh: Math.round(lastNight + range(r, 10, 35)),
    baseline: { lowUpper: 35, balancedLow: 36, balancedUpper: 110, markerValue: 0 },
    status: lastNight < 50 ? "Below average" : "Balanced",
    feedbackPhrase: lastNight < 50 ? "Recover a bit more today" : "Ready for training",
  };

  // Weight: a slow downward trend with daily noise, measured most days.
  const weight = chance(r, 0.85)
    ? {
        date: seedOf(`w:${date}`) % 1_000_000,
        calendarDate: date,
        weight: round2(weightKg),
        bmi: round1(weightKg / 0.74),
        bodyFat: round1(range(r, 12, 22)),
        bodyWater: round1(range(r, 48, 58)),
        timestampGMT: Math.round(startOfDay(date, tz).getTime() / 1000),
        weightDelta: round2(range(r, -1.2, 1.2)),
      }
    : null;

  const vo2max = watchOn && chance(r, 0.6) ? { generic: { calendarDate: date, vo2MaxPreciseValue: round1(range(r, 44, 55)), vo2MaxValue: round1(range(r, 44, 55)) } } : null;

  const stepsRow: WireSteps = {
    calendarDate: date,
    totalSteps: steps,
    totalDistance: Math.round((steps / 1350) * 100) / 100,
    stepGoal: 10000,
  };

  return { summary, sleep, stress, heartRate, bodyBattery, hrv, weight, vo2max, steps: stepsRow };
}

/** The fitness age of the latest day with data. */
export function makeFitnessAge(date: string): WireFitnessAge {
  const chronological = 38;
  return {
    chronologicalAge: chronological,
    fitnessAge: chronological - 3,
    achievableFitnessAge: chronological - 6,
    previousFitnessAge: chronological - 2,
    lastUpdated: isoLocal(startOfDay(date, DEMO_TIME_ZONE).getTime() + 8 * 3_600_000, DEMO_TIME_ZONE),
    components: {
      vo2Max: { value: 48, targetValue: 52, potentialAge: 3, priority: 1, stale: false },
      lthr: { value: 168, targetValue: 172, potentialAge: 2, priority: 2, stale: false },
    },
  };
}

/**
 * All the demo data from `firstDate` to `today` (both inclusive): the activities and one
 * wellness row per day. The weight trend is computed across the span, so a reset does not
 * jump.
 */
export interface DemoData {
  /** The first date with data (YYYY-MM-DD). */
  firstDate: string;
  /** The last date with data (today, YYYY-MM-DD). */
  lastDate: string;
  /** The profile settings (fixed). */
  settings: WireSettings;
  /** All activities, oldest first. */
  activities: DemoActivityData[];
  /** The wellness row of every day with data, keyed by calendar date. */
  days: Map<string, DemoDay>;
  /** The fitness age, and the date it was last updated. */
  fitnessAge: WireFitnessAge;
  fitnessAgeDate: string;
}

export function makeDemoData(firstDate: string, lastDate: string, tz: string, nowMs: number): DemoData {
  const n = daysBetween(firstDate, lastDate) + 1;
  const weightStart = 78.5;
  const weightEnd = 75.2;
  const days = new Map<string, DemoDay>();
  for (let date = firstDate; date <= lastDate; date = addDays(date, 1)) {
    const i = Math.min(n - 1, daysBetween(firstDate, date));
    const kg = weightStart + (weightEnd - weightStart) * (i / Math.max(1, n - 1)) + (rngOf(`wn:${date}`)() - 0.5) * 0.6;
    days.set(date, makeDay(date, tz, Math.round(kg * 100) / 100));
  }
  let lastWithData = lastDate;
  for (let date = lastDate; date >= firstDate; date = addDays(date, -1)) {
    if (days.get(date)!.weight !== null) {
      lastWithData = date;
      break;
    }
  }
  return {
    firstDate,
    lastDate,
    settings: { ...DEMO_SETTINGS },
    activities: planActivities(firstDate, lastDate, tz, nowMs),
    days,
    fitnessAge: makeFitnessAge(lastWithData),
    fitnessAgeDate: lastWithData,
  };
}

/** A small FIT-like file (a header and a few bytes), wrapped in the ZIP Garmin's download serves. */
export function zipWithFit(activityId: number, data: Uint8Array): Buffer {
  return zipOf([{ name: `activity-${activityId}.fit`, data }]);
}

/** A minimal (uncompressed, "store") ZIP archive with one or more files. */
export function zipOf(files: { name: string; data: Uint8Array }[]): Buffer {
  const crcTable = new Uint32Array(256).map((_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c;
  });
  const crc32 = (d: Uint8Array): number => {
    let c = 0xffffffff;
    for (const b of d) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const enc = new TextEncoder();
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const dosTime = 0;
    const dosDate = 0x5a2b; // a fixed date; the archive is a mock
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version
    local.writeUInt16LE(0, 6); // flags
    local.writeUInt16LE(0, 8); // method: store
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(f.data.length, 18);
    local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, Buffer.from(name), Buffer.from(f.data));
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(0, 8);
    head.writeUInt16LE(0, 10);
    head.writeUInt16LE(dosTime, 12);
    head.writeUInt16LE(dosDate, 14);
    head.writeUInt32LE(crc, 16);
    head.writeUInt32LE(f.data.length, 20);
    head.writeUInt32LE(f.data.length, 24);
    head.writeUInt16LE(name.length, 28);
    head.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([head, Buffer.from(name)]));
    offset += 30 + name.length + f.data.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, eocd]);
}

/** A small FIT-like file: the signature and a couple of fake records. */
export function fitLike(activityId: number): Uint8Array {
  const data = new Uint8Array(32);
  const v = new DataView(data.buffer);
  data[0] = 17; // data size (18)
  data.set([0xff, 0xff, 0xff, 0xff, 0x46, 0x49, 0x54, 0x20], 1); // ".FIT" signature
  v.setUint32(9, 0x08081234, true); // crc placeholder
  v.setUint16(13, 0x1000, true); // protocol version
  v.setUint16(15, 0x0100, true); // profile version
  v.setUint32(17, 0x00010000, true); // data type
  v.setUint16(21, 0x0808, true); // manufacturer (invented)
  v.setUint32(23, activityId, true); // a stable, invented product number
  return data;
}
