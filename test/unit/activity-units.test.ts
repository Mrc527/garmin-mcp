import { describe, expect, it } from "vitest";
import * as U from "../../src/activity/units.js";

describe("unit labels", () => {
  it("names every quantity in metric and imperial", () => {
    expect(U.METRIC_LABELS).toEqual(U.unitLabels("metric"));
    expect(U.METRIC_LABELS).toEqual({
      distance: "km",
      elevation: "m",
      speed: "km/h",
      pace: "min/km",
      temperature: "°C",
      energy: "kcal",
      heart_rate: "bpm",
      volume: "ml",
      weight: "kg",
    });
    expect(U.IMPERIAL_LABELS).toEqual(U.unitLabels("imperial"));
    expect(U.IMPERIAL_LABELS).toEqual({
      distance: "mi",
      elevation: "ft",
      speed: "mph",
      pace: "min/mi",
      temperature: "°F",
      energy: "kcal",
      heart_rate: "bpm",
      volume: "fl oz",
      weight: "lb",
    });
  });
});

describe("round and num", () => {
  it("rounds to the given decimals without float noise", () => {
    expect(U.round(3.999)).toBe(4);
    expect(U.round(1.23456, 3)).toBe(1.235);
    expect(U.round(2.6)).toBe(3);
    expect(U.round(1.005, 2)).toBe(1.01); // the EPSILON nudge reads 1.005 as 1.005, not 1.00499...
    expect(U.round(-0.0001, 1)).toBe(0); // no "-0"
    expect(Object.is(U.round(-0.0001, 1), -0)).toBe(false);
  });

  it("num accepts finite numbers and numeric strings, nothing else", () => {
    expect(U.num(1.5)).toBe(1.5);
    expect(U.num(" 12 ")).toBe(12);
    expect(U.num("-3")).toBe(-3);
    expect(U.num("NaN")).toBeUndefined();
    expect(U.num("")).toBeUndefined();
    expect(U.num("  ")).toBeUndefined();
    expect(U.num(Infinity)).toBeUndefined();
    expect(U.num(null)).toBeUndefined();
    expect(U.num({})).toBeUndefined();
    expect(U.num(true)).toBeUndefined();
  });
});

describe("distance and elevation", () => {
  it("metres as km (metric) and mi (imperial), 2 decimals", () => {
    expect(U.distance(3900, "metric")).toBe(3.9);
    expect(U.distance(3900, "imperial")).toBe(2.42);
    expect(U.distance(1609.344, "imperial")).toBe(1);
    expect(U.distance(1000, "metric")).toBe(1);
    expect(U.M_PER_KM).toBe(1000);
    expect(U.M_PER_MI).toBe(1609.344);
  });

  it("metres as m and ft (whole numbers by default)", () => {
    expect(U.elevation(88.75, "metric")).toBe(89);
    expect(U.elevation(88.75, "imperial")).toBe(291);
    expect(U.elevation(30.48, "imperial")).toBe(100);
    expect(U.elevation(1.234, "metric", 1)).toBe(1.2);
    expect(U.M_PER_FT).toBe(0.3048);
  });

  it("depths keep 1 decimal, and m/ft convert back to metres", () => {
    expect(U.depth(30.25, "metric")).toBe(30.3);
    expect(U.depth(30.48, "imperial")).toBe(100);
    expect(U.elevationToMetres(100, "imperial")).toBe(30.48);
    expect(U.elevationToMetres(10, "metric")).toBe(10);
  });
});

describe("speed and pace", () => {
  it("m/s as km/h (metric) and mph (imperial), 1 decimal", () => {
    expect(U.speed(1.45, "metric")).toBe(5.2);
    expect(U.speed(1.45, "imperial")).toBe(3.2);
    expect(U.speed(1000 / 330, "metric")).toBe(10.9); // 3.03 m/s = 10.9 km/h
  });

  it("pace seconds from speed: undefined when standing still", () => {
    expect(U.paceSecondsFromSpeed(1000 / 330, "metric")).toBe(330);
    expect(U.paceSecondsFromSpeed(1, "imperial")).toBe(1609.344); // 1 m/s = 1 s per m
    expect(U.paceSecondsFromSpeed(0.05, "metric")).toBeUndefined(); // at the 0.05 m/s threshold
    expect(U.paceSecondsFromSpeed(0, "metric")).toBeUndefined();
  });

  it("swim pace per 100 m or 100 yd, with the unit in the text", () => {
    expect(U.swimPaceFromSpeed(100 / 115, "metric")).toBe("1:55 /100 m");
    expect(U.swimPaceFromSpeed(91.44 / 100, "imperial")).toBe("1:40 /100 yd");
    expect(U.swimPaceFromSpeed(0, "metric")).toBeUndefined();
    expect(U.swimPaceFromSpeed(100 / 4000, "metric")).toBeUndefined(); // over 1 hour per 100 m
    expect(U.M_PER_YD).toBe(0.9144);
  });

  it("formatPace writes m:ss", () => {
    expect(U.formatPace(330)).toBe("5:30");
    expect(U.formatPace(59)).toBe("0:59");
    expect(U.formatPace(3661)).toBe("61:01");
    expect(U.formatPace(-5)).toBe("0:00");
  });

  it("paceFromSpeed is m:ss per km or mi, undefined for absurd paces", () => {
    expect(U.paceFromSpeed(1000 / 330, "metric")).toBe("5:30");
    expect(U.paceFromSpeed(1000 / 330, "imperial")).toBe("8:51");
    expect(U.paceFromSpeed(0.1, "metric")).toBeUndefined(); // 2:47:00 per km: over 100 min
    expect(U.paceFromSpeed(0.05, "metric")).toBeUndefined();
  });

  it("paceFromMinPerKm reads Garmin's decimal minutes per km", () => {
    expect(U.paceFromMinPerKm(11.48, "metric")).toBe("11:29");
    expect(U.paceFromMinPerKm(11.48, "imperial")).toBe("18:29"); // 11.48 min/km = 18.48 min/mi
    expect(U.paceFromMinPerKm(5.5, "imperial")).toBe("8:51");
    expect(U.paceFromMinPerKm(0, "metric")).toBeUndefined();
    expect(U.paceFromMinPerKm(-1, "metric")).toBeUndefined();
    expect(U.paceFromMinPerKm(101, "metric")).toBeUndefined(); // over 100 min
  });

  it("paceMinutesFromSpeed is decimal minutes (for streams)", () => {
    expect(U.paceMinutesFromSpeed(1000 / 330, "metric")).toBe(5.5); // 5:30 per km
    expect(U.paceMinutesFromSpeed(1000 / 330, "imperial")).toBe(8.85);
    expect(U.paceMinutesFromSpeed(0, "metric")).toBeUndefined();
  });
});

describe("temperature, weight, volume", () => {
  it("Celsius, with values above the threshold read as kelvin", () => {
    expect(U.temperatureFromCelsius(21.5, "metric")).toBe(21.5);
    expect(U.temperatureFromCelsius(21.5, "imperial")).toBe(70.7);
    expect(U.temperatureFromCelsius(150, "metric")).toBe(150); // at the threshold: still Celsius
    expect(U.temperatureFromCelsius(300, "metric")).toBe(26.9); // above the threshold: kelvin
    expect(U.temperatureFromCelsius(302.44998, "imperial")).toBe(84.7);
    expect(U.temperatureFromCelsius(-40, "imperial")).toBe(-40);
    expect(U.KELVIN_THRESHOLD).toBe(150);
  });

  it("kilograms as kg or lb", () => {
    expect(U.weight(76.2, "metric")).toBe(76.2);
    expect(U.weight(76.2, "imperial")).toBe(168);
    expect(U.weight(0.45359237, "imperial")).toBe(1);
    expect(U.weight(76.2, "metric", 0)).toBe(76);
    expect(U.KG_PER_LB).toBe(0.45359237);
  });

  it("millilitres as ml or fl oz", () => {
    expect(U.volume(3000, "metric")).toBe(3000);
    expect(U.volume(3000, "imperial")).toBe(101);
    expect(U.volume(29.5735, "imperial")).toBe(1);
    expect(U.volume(3000.6, "metric", 1)).toBe(3000.6);
    expect(U.ML_PER_OZ).toBe(29.5735);
  });
});

describe("cadence, heart rate, percentages", () => {
  it("perMinuteFromHz multiplies by 60", () => {
    expect(U.perMinuteFromHz(1.4)).toBe(84);
    expect(U.perMinuteFromHz(0.5)).toBe(30);
  });

  it("perMinute takes values below the threshold as Hz", () => {
    expect(U.perMinute(1.4)).toBe(84);
    expect(U.perMinute(3.99)).toBe(239);
    expect(U.perMinute(4)).toBe(4); // at the threshold: already per minute
    expect(U.perMinute(145.6)).toBe(146);
    expect(U.HZ_THRESHOLD).toBe(4);
  });

  it("percent reads fractions 0..1, values above 1 as percentages", () => {
    expect(U.percent(0.35)).toBe(35);
    expect(U.percent(1)).toBe(100);
    expect(U.percent(35)).toBe(35);
    expect(U.percent(0.345, 1)).toBe(34.5);
  });
});

describe("durations", () => {
  it("formatDuration writes h:mm:ss", () => {
    expect(U.formatDuration(3600)).toBe("1:00:00");
    expect(U.formatDuration(3725)).toBe("1:02:05");
    expect(U.formatDuration(59)).toBe("0:00:59");
    expect(U.formatDuration(-3)).toBe("0:00:00");
  });

  it("formatHoursMinutes writes h:mm", () => {
    expect(U.formatHoursMinutes(27000)).toBe("7:30");
    expect(U.formatHoursMinutes(5000)).toBe("1:23");
    expect(U.formatHoursMinutes(4000)).toBe("1:07");
    expect(U.formatHoursMinutes(0)).toBe("0:00");
  });
});
