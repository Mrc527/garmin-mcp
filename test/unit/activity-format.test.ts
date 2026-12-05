import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  activityDurationS,
  activityStartMs,
  activityTypeOf,
  categoryOf,
  convertFields,
  epochMs,
  garminTimeMs,
  isObject,
  snakeCase,
  sportOf,
  timeIn,
  toAccountInfo,
  toActivity,
  toActivitySummary,
  toBodyBatteryDay,
  toDaySummary,
  toFitnessAge,
  toHeartRateDay,
  toHrvDay,
  toSleepNight,
  toStressDay,
  toVo2MaxDay,
  toWeightDay,
} from "../../src/activity/format.js";
import type {
  WireActivity,
  WireActivityDetail,
  WireBodyBattery,
  WireDailySummary,
  WireFitnessAge,
  WireHeartRate,
  WireHrvSummary,
  WireSettings,
  WireSleep,
  WireStress,
  WireVo2Max,
  WireWeight,
} from "../../src/activity/types.js";

const TZ = "Europe/Zurich";

// A full running activity as it comes back from /activitylist-service.
const RUN: WireActivity = {
  activityId: 123,
  activityName: "Morning run",
  startTimeLocal: "2026-05-01T07:30:00+02:00",
  startTimeGMT: "2026-05-01T05:30:00Z",
  endTimeGMT: "2026-05-01T06:30:00Z",
  activityType: { typeId: 1, typeKey: "Running" },
  distance: 10_000,
  duration: 3600,
  averageSpeed: 2.78,
  maxSpeed: 4.5,
  elevationGain: 88.75,
  elevationLoss: 120,
  calories: 640,
  averageHR: 152.4,
  maxHR: 178,
  steps: 11_500,
  aerobicTrainingEffect: 3.4,
  vO2MaxValue: 49.83,
};

// The same day of the detail endpoint (/activity-service/activity/{id}).
const RUN_DETAIL: WireActivityDetail = {
  activityId: 123,
  activityName: "Morning run",
  description: "Felt strong.",
  activityTypeDTO: { typeId: 1, typeKey: "Running" },
  summaryDTO: {
    startTimeLocal: "2026-05-01T07:30:00+02:00",
    startTimeGMT: "2026-05-01T05:30:00Z",
    distance: 10_000,
    duration: 3600,
    movingDuration: 3500,
    averageSpeed: 2.78,
    maxSpeed: 4.5,
    elevationGain: 88.75,
    elevationLoss: 120,
    minElevation: 400,
    maxElevation: 520,
    averageHR: 152,
    maxHR: 178,
    minHR: 120,
    calories: 640,
    steps: 11_500,
    averageRunCadence: 175,
    maxRunCadence: 195,
    groundContactTime: 245,
    strideLength: 1.15,
    verticalOscillation: 8.6,
    verticalRatio: 6.7,
    averagePower: 250,
    maxPower: 900,
    normalizedPower: 260,
    functionalThresholdPower: 240,
    totalWork: 888_000,
    startLatitude: 47.3769,
    startLongitude: 8.5417,
    endLatitude: 47.38,
    endLongitude: 8.55,
    minTemperature: 3.5,
    maxTemperature: 18.2,
    avgSpo2: 96.5,
    minSpo2: 91,
    avgStress: 25,
    maxStress: 55,
    beginPotentialStamina: 60,
    endPotentialStamina: 35,
    differenceBodyBattery: -25,
    perceivedWorkoutEffort: 6,
  },
  metadataDTO: {
    sensors: [
      { manufacturer: "Garmin", productName: "Fenix 8", batteryLevel: 80, softwareVersion: "1.2" },
    ],
  },
  splitSummaries: [
    { distance: 1000, duration: 300, averageSpeed: 3.33, averageHR: 150, maxHR: 165, startTimeLocal: "2026-05-01T07:30:00+02:00" },
    { distance: 1000, duration: 330, averageSpeed: 3.03, averageHR: 155, startTimeLocal: "2026-05-01T07:35:00+02:00" },
  ],
};

describe("small helpers", () => {
  it("isObject is true only for plain objects", () => {
    expect(isObject({})).toBe(true);
    expect(isObject([])).toBe(false);
    expect(isObject("x")).toBe(false);
    expect(isObject(null)).toBe(false);
    expect(isObject(undefined)).toBe(false);
  });

  it("epochMs reads epoch seconds and milliseconds, nothing else", () => {
    expect(epochMs(1777613400)).toBe(1777613400000);
    expect(epochMs(1777613400000)).toBe(1777613400000);
    expect(epochMs("1777613400")).toBe(1777613400000);
    expect(epochMs(0)).toBeUndefined();
    expect(epochMs(-5)).toBeUndefined();
    expect(epochMs("nope")).toBeUndefined();
    expect(epochMs(null)).toBeUndefined();
  });

  it("snakeCase writes keys in snake_case, one step per letter case", () => {
    expect(snakeCase("avgTemperature")).toBe("avg_temperature");
    expect(snakeCase("HRExt")).toBe("hr_ext");
    expect(snakeCase("vo2Max")).toBe("vo2_max");
    expect(snakeCase("already_snake")).toBe("already_snake");
  });

  it("categoryOf maps field names to a unit category", () => {
    expect(categoryOf("avg_temp")).toBe("temperature");
    expect(categoryOf("max_speed")).toBe("speed");
    expect(categoryOf("bottom_time")).toBe("time");
    expect(categoryOf("avg_cadence")).toBe("cadence");
    expect(categoryOf("avg_power")).toBe("power");
    expect(categoryOf("hr_bpm")).toBe("heart_rate");
    expect(categoryOf("max_depth")).toBe("depth");
    expect(categoryOf("altitude")).toBe("elevation");
    expect(categoryOf("distance")).toBe("distance");
    expect(categoryOf("pack_weight")).toBe("weight");
    expect(categoryOf("water_ml")).toBe("volume");
    expect(categoryOf("cadence_seconds")).toBe("time"); // time is checked before cadence
    expect(categoryOf("some_other_thing")).toBeUndefined();
  });

  it("timeIn keeps an instant's written offset, and writes offset-less instants in the user's zone", () => {
    // A written offset is kept as written (Z normalizes to +00:00).
    expect(timeIn("2026-05-01T05:30:00Z", TZ)).toBe("2026-05-01T05:30:00+00:00");
    expect(timeIn("2026-05-01T07:30:00+02:00", TZ)).toBe("2026-05-01T07:30:00+02:00");
    // A value without a written offset (an epoch) is written in the given zone (May: CEST, +02:00).
    expect(timeIn(1777613400, TZ)).toBe("2026-05-01T07:30:00+02:00");
    expect(timeIn("junk", TZ)).toBeUndefined();
  });

  it("garminTimeMs reads ISO strings and epoch values, undefined otherwise", () => {
    expect(garminTimeMs("2026-05-01T05:30:00Z")).toBe(1777613400000);
    expect(garminTimeMs(1777613400)).toBe(1777613400000);
    expect(garminTimeMs(1777613400000)).toBe(1777613400000);
    expect(garminTimeMs("junk")).toBeUndefined();
    expect(garminTimeMs(0)).toBeUndefined();
  });

  it("sportOf and activityTypeOf read the type key of either wire shape", () => {
    expect(sportOf(RUN)).toBe("Running");
    expect(sportOf(RUN_DETAIL)).toBe("Running");
    expect(activityTypeOf(RUN_DETAIL)).toBe("Running");
    expect(activityTypeOf({} as WireActivity)).toBeUndefined();
    expect(sportOf({} as WireActivity)).toBe("Unknown activity");
  });

  it("activityStartMs prefers the local time, falls back to GMT", () => {
    expect(activityStartMs(RUN)).toBe(Date.parse("2026-05-01T05:30:00Z"));
    expect(activityStartMs({ startTimeGMT: "2026-05-01T05:30:00Z" } as WireActivity)).toBe(1777613400000);
    expect(activityStartMs({} as WireActivity)).toBeUndefined();
  });

  it("activityDurationS takes duration, then elapsed, then moving; 0 and absurd values read as none", () => {
    expect(activityDurationS(RUN)).toBe(3600);
    expect(activityDurationS({ elapsedDuration: 200 } as WireActivity)).toBe(200);
    expect(activityDurationS({ movingDuration: 150 } as WireActivity)).toBe(150);
    expect(activityDurationS({ duration: 0 } as WireActivity)).toBeUndefined();
    expect(activityDurationS({ duration: 1e6 } as WireActivity)).toBeUndefined(); // a day is the most
  });
});

describe("toActivitySummary", () => {
  it("converts a full activity in metric units", () => {
    expect(toActivitySummary(RUN, "metric", TZ)).toEqual({
      activity_id: 123,
      sport: "Running",
      name: "Morning run",
      start: "2026-05-01T07:30:00+02:00",
      end: "2026-05-01T08:30:00+02:00", // the ...GMT end is written in the user's zone, not UTC
      duration: "1:00:00",
      duration_s: 3600,
      distance: 10,
      ascent: 89,
      descent: 120,
      avg_speed: 10,
      max_speed: 16.2,
      avg_pace: "6:00",
      avg_hr: 152,
      max_hr: 178,
      energy_kcal: 640,
      steps: 11_500,
      training_effect: 3.4,
      vo2max: 49.8,
    });
  });

  it("converts the same activity in imperial units", () => {
    const s = toActivitySummary(RUN, "imperial", TZ);
    expect(s.distance).toBe(6.21);
    expect(s.ascent).toBe(291);
    expect(s.descent).toBe(394);
    expect(s.avg_speed).toBe(6.2);
    expect(s.max_speed).toBe(10.1);
    expect(s.avg_pace).toBe("9:39"); // 2.78 m/s = 9:39 per mi
    expect(s.energy_kcal).toBe(640); // kcal in both systems
    expect(s.start).toBe("2026-05-01T07:30:00+02:00"); // times are not unit-bearing
  });

  it("drops missing fields, and names a sportless activity 'Unknown activity'", () => {
    expect(toActivitySummary({ activityId: 5, startTimeLocal: "2026-05-01T07:30:00+02:00", duration: 1800 }, "metric", TZ)).toEqual({
      activity_id: 5,
      sport: "Unknown activity",
      start: "2026-05-01T07:30:00+02:00",
      end: "2026-05-01T08:00:00+02:00", // derived: the start plus the duration
      duration: "0:30:00",
      duration_s: 1800,
    });
  });

  it("gives a pace only where pace makes sense: on foot, per 100 for swimming", () => {
    const asSport = (typeKey: string, averageSpeed: number): WireActivity => ({ ...RUN, activityType: { typeKey }, averageSpeed });
    expect(toActivitySummary(asSport("Running", 2.78), "metric", TZ).avg_pace).toBe("6:00");
    expect(toActivitySummary(asSport("Hiking", 1.4), "metric", TZ).avg_pace).toBe("11:54"); // 1.4 m/s = 11:54/km
    expect(toActivitySummary(asSport("Cycling", 8), "metric", TZ).avg_pace).toBeUndefined();
    expect(toActivitySummary(asSport("Swimming", 100 / 115), "metric", TZ).avg_pace).toBe("1:55 /100 m");
    expect(toActivitySummary(asSport("Swimming", 100 / 115), "imperial", TZ).avg_pace).toBe("1:45 /100 yd");
    expect(toActivitySummary(asSport("Swimming", 0.005), "metric", TZ).avg_pace).toBeUndefined(); // drifting
    expect(toActivitySummary(asSport("Yoga", 0.5), "metric", TZ).avg_pace).toBeUndefined();
  });

  it("omits a training effect above the 5-point scale (with tolerance)", () => {
    const a = toActivitySummary({ ...RUN, aerobicTrainingEffect: 5.5 }, "metric", TZ);
    expect(a.training_effect).toBe(5.5);
    expect(toActivitySummary({ ...RUN, aerobicTrainingEffect: 12 }, "metric", TZ).training_effect).toBeUndefined();
    expect(toActivitySummary({ ...RUN, aerobicTrainingEffect: 0 }, "metric", TZ).training_effect).toBeUndefined();
  });

  it("renders the end it derived from the duration when Garmin sent no end time", () => {
    const s = toActivitySummary({ ...RUN, endTimeGMT: null }, "metric", TZ);
    expect(s.end).toBe("2026-05-01T08:30:00+02:00");
  });

  it("has no end when no end can be derived (no start, no duration)", () => {
    const s = toActivitySummary({ activityId: 6 }, "metric", TZ);
    expect(s.end).toBeUndefined();
  });

  it("drops a zeroed vo2max (a Garmin sentinel for no value, not a measurement)", () => {
    expect(toActivitySummary({ ...RUN, vO2MaxValue: 0 }, "metric", TZ).vo2max).toBeUndefined();
  });
});

describe("toActivity", () => {
  it("converts a full detail with grouped extras, in the answer's units", () => {
    const a = toActivity(RUN_DETAIL, "imperial", TZ);
    expect(a).toMatchObject({
      activity_id: 123,
      sport: "Running",
      start: "2026-05-01T07:30:00+02:00",
      end: "2026-05-01T08:30:00+02:00",
      duration: "1:00:00",
      duration_s: 3600,
      utc_offset: "+02:00",
      name: "Morning run",
      description: "Felt strong.",
      distance: 6.21,
      ascent: 291,
      descent: 394,
      avg_speed: 6.2,
      avg_pace: "9:39",
      min_altitude: 1312, // 400 m
      max_altitude: 1706, // 520 m
      avg_cadence: 175,
      max_cadence: 195,
      min_temperature: 38.3, // 3.5 °C
      max_temperature: 64.8, // 18.2 °C
      avg_spo2_pct: 97,
      perceived_effort: 6,
    });
    expect(a.units).toEqual({ distance: "mi", elevation: "ft", speed: "mph", pace: "min/mi", temperature: "°F", energy: "kcal", heart_rate: "bpm", volume: "fl oz", weight: "lb" });
    expect(a.start_position).toEqual({ latitude: 47.3769, longitude: 8.5417 });
    expect(a.end_position).toEqual({ latitude: 47.38, longitude: 8.55 });
    expect(a.power).toEqual({ average_power: 250, max_power: 900, normalized_power: 260, functional_threshold_power: 240, total_work: 888_000 });
    expect(a.running_dynamics).toEqual({
      avg_cadence: 175,
      max_cadence: 195,
      ground_contact_time_ms: 245,
      stride_length_m: 1.15,
      vertical_oscillation_cm: 860,
      vertical_ratio: 6.7,
    });
    expect(a.stress).toEqual({ avg: 25, max: 55 });
    expect(a.body_battery).toEqual({ start: 60, end: 35, change: -25 });
    expect(a.sensors).toEqual([{ manufacturer: "Garmin", product_name: "Fenix 8", battery_level: 80, software_version: "1.2" }]);
  });

  it("keeps a negative offset exactly as written", () => {
    const a = toActivity({ ...RUN_DETAIL, summaryDTO: { ...RUN_DETAIL.summaryDTO!, startTimeLocal: "2026-01-15T07:30:00-05:00" } } as WireActivityDetail, "metric", TZ);
    expect(a.utc_offset).toBe("-05:00");
    expect(a.start).toBe("2026-01-15T07:30:00-05:00");
  });

  it("numbers the splits and puts their times relative to the start", () => {
    const a = toActivity(RUN_DETAIL, "metric", TZ);
    expect(a.splits).toEqual([
      { split: 1, start_s: 0, duration: "0:05:00", duration_s: 300, distance: 1, avg_hr: 150, max_hr: 165, avg_speed: 12, avg_pace: "5:00" },
      { split: 2, start_s: 300, duration: "0:05:30", duration_s: 330, distance: 1, avg_hr: 155, avg_speed: 10.9, avg_pace: "5:30" },
    ]);
  });

  it("drops groups the watch did not record, and (0,0) positions", () => {
    const a = toActivity(
      { activityId: 7, activityName: "Yoga session", activityTypeDTO: { typeKey: "Yoga" }, summaryDTO: { duration: 1800, startLatitude: 0, startLongitude: 0 } } as WireActivityDetail,
      "metric",
      TZ,
    );
    expect(a.power).toBeUndefined();
    expect(a.cycling).toBeUndefined();
    expect(a.running_dynamics).toBeUndefined();
    expect(a.swim).toBeUndefined();
    expect(a.start_position).toBeUndefined();
    expect(a.duration).toBe("0:30:00");
  });

  it("reads the fields from the top level when there is no summaryDTO", () => {
    const a = toActivity(
      { activityId: 9, activityTypeDTO: { typeKey: "Cycling" }, distance: 60_000, duration: 5400, averageSpeed: 11.1 } as unknown as WireActivityDetail,
      "metric",
      TZ,
    );
    expect(a.distance).toBe(60);
    expect(a.avg_speed).toBe(40); // 11.1 m/s
    expect(a.avg_pace).toBeUndefined(); // no pace for cycling
  });
});

describe("toDaySummary", () => {
  const DAY: WireDailySummary = {
    calendarDate: "2026-05-01",
    movement: { steps: { goal: 10_000, value: 12_345, distanceInMeters: 9100 } },
    calories: { burnedResting: 1500, burnedActive: 300, burnedTotal: 1800, consumedGoal: 2400, consumedValue: 1800 },
    heartRate: { minValue: 45, maxValue: 170, restingValue: 58 },
    intensityMinutes: { moderate: 20, vigorous: 10 },
    stress: { avgLevel: 22, maxLevel: 65, restProportion: 0.35 },
    bodyBattery: { minValue: 10, maxValue: 90, chargedValue: 40, drainedValue: 30 },
    hydration: { goalInMl: 3000, consumedInFractionalMl: 2450.5 },
    respiration: { avgValue: 13.5 },
    pulseOx: { avgValue: 95.5 },
  };

  it("converts a full day in metric and imperial", () => {
    expect(toDaySummary(DAY, "metric", TZ, undefined)).toEqual({
      date: "2026-05-01",
      steps: 12_345,
      steps_goal: 10_000,
      distance: 9.1,
      energy_kcal: 1800,
      active_kcal: 300,
      resting_kcal: 1500,
      consumed_kcal: 1800,
      moderate_intensity_minutes: 20,
      vigorous_intensity_minutes: 10,
      resting_hr: 58,
      min_hr: 45,
      max_hr: 170,
      stress_avg: 22,
      stress_max: 65,
      body_battery_min: 10,
      body_battery_max: 90,
      body_battery_charged: 40,
      body_battery_drained: 30,
      water_ml: 2451,
      respiration_avg: 14,
      spo2_avg: 96,
      vo2max: null,
    });
    const imperial = toDaySummary(DAY, "imperial", TZ, undefined);
    expect(imperial.distance).toBe(5.65);
    expect(imperial.water_ml).toBe(83); // fl oz
  });

  it("marks a day that has only its step goal as empty (the goal is a setting, not data)", () => {
    const d = toDaySummary({ calendarDate: "2026-05-03", movement: { steps: { goal: 10_000 } } }, "metric", TZ, undefined);
    expect(d.empty).toBe(true);
    expect(d.steps_goal).toBe(10_000);
    expect(d.steps).toBeNull();
  });

  it("reads a zero as null, and joins the VO2max of the day when given", () => {
    const vo2 = { generic: { calendarDate: "2026-05-01", vo2MaxPreciseValue: 48.23 } } as WireVo2Max;
    const d = toDaySummary({ ...DAY, movement: { steps: { value: 0 } } }, "metric", TZ, vo2);
    expect(d.steps).toBeNull();
    expect(d.vo2max).toBe(48.2);
  });

  it("answers null for every quantity of a day with nothing in", () => {
    expect(toDaySummary({ calendarDate: "2026-05-02" }, "metric", TZ, undefined)).toEqual({
      date: "2026-05-02",
      empty: true, // a day with nothing but the date
      steps: null,
      distance: null,
      energy_kcal: null,
      active_kcal: null,
      resting_kcal: null,
      consumed_kcal: null,
      moderate_intensity_minutes: null,
      vigorous_intensity_minutes: null,
      resting_hr: null,
      min_hr: null,
      max_hr: null,
      stress_avg: null,
      stress_max: null,
      body_battery_min: null,
      body_battery_max: null,
      body_battery_charged: null,
      body_battery_drained: null,
      water_ml: null,
      respiration_avg: null,
      spo2_avg: null,
      vo2max: null,
    });
  });
});

describe("toSleepNight", () => {
  const SLEEP: WireSleep = {
    id: 7,
    calendarDate: "2026-05-01",
    sleepTimeSeconds: 27_000,
    sleepStartTimestampLocal: "2026-04-30T22:50:00+02:00",
    sleepEndTimestampLocal: "2026-05-01T06:50:00+02:00",
    deepSleepSeconds: 5000,
    lightSleepSeconds: 12_000,
    remSleepSeconds: 6000,
    awakeSleepSeconds: 4000,
    averageHeartRate: 55,
    avgSleepStress: 12,
    averageSpO2Value: 95,
    lowestSpO2Value: 88,
    averageRespirationValue: 12.5,
    sleepScoreFeedback: "Great sleep",
    userNote: "Good night",
  };

  it("converts stages to h:mm plus seconds, in the local times", () => {
    expect(toSleepNight(SLEEP, "metric", TZ)).toEqual({
      date: "2026-05-01",
      is_nap: false,
      start: "2026-04-30T22:50:00+02:00",
      end: "2026-05-01T06:50:00+02:00",
      duration: "7:30",
      duration_s: 27_000,
      deep: "1:23",
      deep_s: 5000,
      light: "3:20",
      light_s: 12_000,
      rem: "1:40",
      rem_s: 6000,
      awake: "1:07",
      awake_s: 4000,
      hr_avg: 55,
      stress_avg: 12,
      spo2_avg_pct: 95,
      spo2_min_pct: 88,
      respiration_avg: 12.5,
      score_feedback: "Great sleep",
      note: "Good night",
    });
  });

  it("flags naps (a long nap time, or naps from dailyNapDTOS)", () => {
    const nap = toSleepNight({ ...SLEEP, napTimeSeconds: 1800, sleepTimeSeconds: 60 }, "metric", TZ);
    expect(nap.is_nap).toBe(true);
    const viaList = toSleepNight(
      { ...SLEEP, sleepTimeSeconds: 900, napTimeSeconds: undefined, dailyNapDTOS: [{ calendarDate: "2026-05-01", napTimeSec: 900 }, { calendarDate: "2026-05-01", napTimeSec: 900 }] },
      "metric",
      TZ,
    );
    expect(viaList.is_nap).toBe(true); // 1800 s of naps covers the 900 s "sleep"
  });

  it("falls back to the GMT times, and derives the date from the start", () => {
    const gmt = toSleepNight(
      { ...SLEEP, calendarDate: null, sleepStartTimestampLocal: null, sleepEndTimestampLocal: null, sleepStartTimestampGMT: "2026-04-30T20:50:00Z", sleepEndTimestampGMT: "2026-05-01T04:50:00Z" },
      "metric",
      TZ,
    );
    expect(gmt.date).toBe("2026-04-30"); // the UTC date of the start
    expect(gmt.start).toBe("2026-04-30T22:50:00+02:00"); // the ...GMT instant, written in the user's zone
  });
});

describe("toStressDay", () => {
  it("reads the stress chart shape (values.avg/max and proportions)", () => {
    expect(toStressDay({ calendarDate: "2026-05-01", values: { avg: 20, max: 80 } } as WireStress, "metric", TZ)).toEqual({
      date: "2026-05-01",
      avg: 20,
      max: 80,
      rest_pct: null,
      activity_pct: null,
      uncategorized_pct: null,
      low_pct: null,
      medium_pct: null,
      high_pct: null,
    });
  });

  it("reads the demo stress shape (values.avgStress/maxStress)", () => {
    const s = toStressDay({ calendarDate: "2026-05-01", values: { avgStress: 23, maxStress: 64, minStress: 5 } } as WireStress, "metric", TZ);
    expect(s).toMatchObject({ date: "2026-05-01", avg: 23, max: 64 });
  });

  it("answers null for a 0 (a day without the watch, not a measurement)", () => {
    const s = toStressDay({ calendarDate: "2026-05-01", values: { avgStress: 0, maxStress: 0 } } as WireStress, "metric", TZ);
    expect(s).toMatchObject({ date: "2026-05-01", avg: null, max: null });
  });

  it("reads the daily summary shape (stress block with *Proportion fractions)", () => {
    const s = toStressDay(
      { calendarDate: "2026-05-01", stress: { avgLevel: 22, maxLevel: 65, restProportion: 0.35, lowStressProportion: 0.4, qualifier: "low" } } as WireDailySummary,
      "metric",
      TZ,
    );
    expect(s).toMatchObject({ date: "2026-05-01", avg: 22, max: 65, rest_pct: 35, low_pct: 40, qualifier: "low" });
    expect(s.medium_pct).toBeNull();
  });
});

describe("toBodyBatteryDay", () => {
  it("reads the body battery reports shape (charged/drain, end-of-day feedback)", () => {
    const bb = {
      date: "2026-05-01",
      charged: 40,
      drained: 30,
      endOfDayBodyBatteryDynamicFeedbackEvent: { eventTimestampGmt: "2026-05-01T21:00:00Z", feedbackShortType: "recovery" },
      bodyBatteryActivityEvent: [
        { eventType: "activity", eventStartTimeGmt: "2026-05-01T08:00:00Z", bodyBatteryImpact: -25, shortFeedback: "running", activityName: "Morning run", activityId: 123, durationInMillis: 3_600_000 },
      ],
    } as unknown as WireBodyBattery;
    const out = toBodyBatteryDay(bb, "metric", TZ);
    expect(out).toMatchObject({
      date: "2026-05-01",
      min: null,
      max: null,
      charged: 40,
      drained: 30,
      latest: null,
      end_of_day: null,
      feedback: "recovery",
    });
    // The reports shape carries the events as bodyBatteryActivityEvent (the daily summary
    // block calls them activityEvents): both are read, the start in the user's zone.
    expect(out.events).toEqual([
      { type: "activity", start: "2026-05-01T10:00:00+02:00", impact: -25, feedback: "running", activity: "Morning run", activity_id: 123, duration: "1:00:00" },
    ]);
  });

  it("reads the daily summary shape (min/max/latest/end of day, with the battery events)", () => {
    const bb = {
      calendarDate: "2026-05-01",
      bodyBattery: {
        minValue: 10,
        maxValue: 90,
        chargedValue: 40,
        drainedValue: 30,
        latestValue: 55,
        endOfDayValue: 60,
        activityEvents: [
          { eventType: "sleep", eventStartTimeGmt: "2026-05-01T06:50:00Z", bodyBatteryImpact: 45, shortFeedback: "Recovering" },
          { eventType: "activity", eventStartTimeGmt: "2026-05-01T08:00:00Z", bodyBatteryImpact: -25, shortFeedback: "running", activityName: "Morning run", activityId: 123, durationInMillis: 3_600_000 },
        ],
      },
    } as WireDailySummary;
    const out = toBodyBatteryDay(bb, "metric", TZ);
    expect(out).toMatchObject({ date: "2026-05-01", min: 10, max: 90, charged: 40, drained: 30, latest: 55, end_of_day: 60 });
    expect(out.events).toEqual([
      { type: "sleep", start: "2026-05-01T08:50:00+02:00", impact: 45, feedback: "Recovering" },
      { type: "activity", start: "2026-05-01T10:00:00+02:00", impact: -25, feedback: "running", activity: "Morning run", activity_id: 123, duration: "1:00:00" },
    ]);
  });
});

describe("toHeartRateDay", () => {
  it("converts the dedicated endpoint shape, counting abnormal minutes from the values chart", () => {
    // The values array is the in-day chart: 4 points per minute.
    expect(toHeartRateDay({ calendarDate: { date: "2026-05-01" }, minHeartRate: 44, maxHeartRate: 180, restingHeartRate: 58, lastSevenDaysAvgRestingHeartRate: 60.4, abnormalHRValuesArray: [1, 1, 1, 1, 1, 1, 1, 1] } as WireHeartRate, "metric", TZ)).toEqual({
      date: "2026-05-01",
      min: 44,
      max: 180,
      resting: 58,
      resting_avg_7d: 60,
      abnormal_minutes: 2,
    });
  });

  it("answers null for a 0 in the 7-day resting average (a day without the watch)", () => {
    const out = toHeartRateDay({ calendarDate: { date: "2026-05-01" }, minHeartRate: 0, maxHeartRate: 0, restingHeartRate: 0, lastSevenDaysAvgRestingHeartRate: 0 } as WireHeartRate, "metric", TZ);
    expect(out).toEqual({ date: "2026-05-01", min: null, max: null, resting: null, resting_avg_7d: null });
  });

  it("reads a plain string date, and zeroes as null", () => {
    const out = toHeartRateDay({ calendarDate: "2026-05-01T00:00:00Z", minHeartRate: 0, maxHeartRate: 180, restingHeartRate: 58 } as WireHeartRate, "metric", TZ);
    expect(out).toEqual({ date: "2026-05-01", min: null, max: 180, resting: 58, resting_avg_7d: null });
  });
});

describe("toHrvDay", () => {
  it("averages the baseline band, and rounds to milliseconds", () => {
    expect(toHrvDay({ calendarDate: "2026-05-01", lastNightAvg: 52.4, weeklyAvg: 60, baseline: { balancedLow: 36, balancedUpper: 110 }, status: "Balanced", feedbackPhrase: "Ready" } as WireHrvSummary, "metric", TZ)).toEqual({
      date: "2026-05-01",
      last_night_avg: 52,
      weekly_avg: 60,
      baseline: 73, // (36 + 110) / 2
      status: "Balanced",
      feedback: "Ready",
    });
  });
});

describe("toWeightDay", () => {
  it("converts weight and delta in metric and imperial, keeping the delta's sign", () => {
    const w: WireWeight = { calendarDate: "2026-05-01", weight: 76.234, bmi: 23.4, bodyFat: 15.2, bodyWater: 55.1, weightDelta: -0.12 };
    expect(toWeightDay(w, "metric", TZ)).toEqual({ date: "2026-05-01", weight: 76.2, bmi: 23.4, body_fat_pct: 15.2, body_water_pct: 55.1, delta: -0.1 });
    expect(toWeightDay(w, "imperial", TZ)).toEqual({ date: "2026-05-01", weight: 168.1, bmi: 23.4, body_fat_pct: 15.2, body_water_pct: 55.1, delta: -0.3 });
  });
});

describe("toFitnessAge", () => {
  it("rounds the ages and picks the most-weighed non-stale component", () => {
    const fa: WireFitnessAge = {
      chronologicalAge: 38,
      fitnessAge: 34.6,
      achievableFitnessAge: 31.2,
      previousFitnessAge: 36,
      components: {
        vo2max: { value: 48, priority: 1, stale: false },
        lthr: { value: 168, priority: 2, stale: false },
        rest: { value: 55, priority: 3, stale: true },
      },
    };
    expect(toFitnessAge(fa, "metric", TZ, "2026-05-02")).toEqual({
      date: "2026-05-02", // the date the service asked Garmin for
      chronological_age: 38,
      fitness_age: 34.6,
      achievable_fitness_age: 31.2,
      previous_fitness_age: 36,
      priority_component: "lthr", // the highest priority among the non-stale components
    });
  });

  it("reports the invalid reason, and drops a zeroed chronological age", () => {
    const fa: WireFitnessAge = { chronologicalAge: 0, invalidReason: "too_little_training", components: { rest: { value: 55, priority: 1, stale: true } } };
    expect(toFitnessAge(fa, "metric", TZ, "2026-05-02")).toEqual({ date: "2026-05-02", chronological_age: null, fitness_age: null, achievable_fitness_age: null, previous_fitness_age: null, invalid_reason: "too_little_training" });
  });

  it("answers null for zeroed ages (a Garmin sentinel, not an age)", () => {
    const fa: WireFitnessAge = { chronologicalAge: 38, fitnessAge: 0, achievableFitnessAge: 0, previousFitnessAge: 0, components: {} };
    expect(toFitnessAge(fa, "metric", TZ, "2026-05-02")).toEqual({ date: "2026-05-02", chronological_age: 38, fitness_age: null, achievable_fitness_age: null, previous_fitness_age: null });
  });
});

describe("toVo2MaxDay", () => {
  it("converts the three sports, null where absent", () => {
    expect(toVo2MaxDay({ generic: { calendarDate: "2026-05-01", vo2MaxPreciseValue: 48.23 }, cycling: { calendarDate: "2026-05-01", vo2MaxPreciseValue: 51.96 } } as WireVo2Max, "metric", TZ)).toEqual({
      date: "2026-05-01",
      generic: 48.2,
      cycling: 52,
      rowing: null,
    });
  });

  it("answers null for a 0 (Garmin's sentinel for not recorded, not a measurement)", () => {
    const out = toVo2MaxDay({ generic: { calendarDate: "2026-05-01", vo2MaxPreciseValue: 0 }, cycling: { vo2MaxPreciseValue: 0 }, rowing: { vo2MaxPreciseValue: 0 } } as WireVo2Max, "metric", TZ);
    expect(out).toEqual({ date: "2026-05-01", generic: null, cycling: null, rowing: null });
  });
});

describe("toAccountInfo", () => {
  it("trims the name, lowercases the measurement system, and renders the token expiry", () => {
    expect(toAccountInfo({ displayName: " Marco ", preferredLocale: "en", measurementSystem: "US_CUSTOMARY", timeZone: "Europe/Rome" } as WireSettings, { expiresAt: Date.parse("2026-05-02T09:00:00Z") })).toEqual({
      display_name: "Marco",
      locale: "en",
      measurement_system: "us customary",
      time_zone: "Europe/Rome",
      token_expires_at: "2026-05-02T09:00:00.000Z",
    });
  });

  it("falls back to 'Garmin' for an empty profile", () => {
    expect(toAccountInfo({}, {})).toEqual({ display_name: "Garmin" });
  });
});

describe("convertFields", () => {
  it("converts known units, passes through the rest, and drops nulls and the type keys", () => {
    const out = convertFields(
      {
        type: "X",
        typeKey: "Running",
        cadence: { avg: 1.4, max: 90 },
        gear: { name: "Garmin Race", softwareVersion: 2.1 },
        pauseDuration: 65,
        startTime: 1777613400000,
        avgTemperature: 293.15,
        maxDepth: 30.25,
        waterMl: 250,
        weightKg: 76.5,
        distance: 3900,
        speed: 2.5,
        hrBpm: 145.6,
        someValue: 1.23456,
        ok: true,
        str: "hi",
        nothing: null,
      } as never,
      "metric",
    );
    expect(out).toEqual({
      cadence: { avg: 84, max: 90 }, // 1.4 Hz -> 84; 90 is already per minute
      gear: { name: "Garmin Race", software_version: 2.1 },
      pause_duration: "0:01:05",
      pause_duration_s: 65,
      start_time: "2026-05-01T05:30:00.000Z",
      avg_temperature: 20, // kelvin
      max_depth: 30.3,
      water_ml: 250,
      weight_kg: 76.5,
      distance: 3.9,
      speed: 9,
      hr_bpm: 146,
      some_value: 1.235,
      ok: true,
      str: "hi",
    });
  });

  it("converts numbers in arrays with the parent's category, and caps long arrays", () => {
    const out = convertFields({ cadence: [1.2, 150], heart_rate: [1.2, 150, "junk"] } as never, "metric");
    expect(out.cadence).toEqual([72, 150]); // below the Hz threshold: multiplied, above it: kept
    expect(out.heart_rate).toEqual([1, 150, "junk"]); // heart rates are only rounded, strings as is
    const long = convertFields({ samples: Array.from({ length: 150 }, (_, i) => i) } as never, "metric");
    expect((long.samples as number[]).length).toBe(100);
  });

  it("converts nested objects with the inherited category, up to the depth limit", () => {
    const out = convertFields({ dive: { maxDepth: 12.4, stages: [{ depth: 8.2 }] } } as never, "imperial");
    expect(out.dive).toEqual({ max_depth: 40.7, stages: [{ depth: 26.9 }] }); // ft, 1 decimal
  });
});
