import { describe, expect, it } from "vitest";
import { ACTIVITY_TYPES, SPORT_EXAMPLES, activityTypeKeyFor, familyOf, lookupKey, type SportFamily } from "../../src/garmin/activities.js";

const FAMILIES: SportFamily[] = ["running", "cycling", "swimming", "hiking", "walking", "skiing", "diving", "gym", "rowing", "paddling", "multisport", "other"];

describe("activity type list", () => {
  it("holds the common Garmin type keys, each with a family", () => {
    expect(ACTIVITY_TYPES).toHaveLength(85);
    const keys = new Set(ACTIVITY_TYPES.map((t) => t.key));
    expect(keys.size).toBe(ACTIVITY_TYPES.length); // unique keys
    expect(new Set(ACTIVITY_TYPES.map((t) => lookupKey(t.key))).size).toBe(ACTIVITY_TYPES.length); // unique even ignoring case and punctuation
    for (const t of ACTIVITY_TYPES) {
      expect(t.key, t.key).toBeTruthy();
      expect(FAMILIES, t.key).toContain(t.family);
    }
  });

  it("familyOf and the list agree for every listed type", () => {
    for (const t of ACTIVITY_TYPES) expect(familyOf(t.key), t.key).toBe(t.family);
  });
});

describe("lookupKey", () => {
  it("ignores case, spaces, punctuation and diacritics", () => {
    expect(lookupKey("Cross-country skiing")).toBe("crosscountryskiing");
    expect(lookupKey("CrossCountrySkiing")).toBe(lookupKey("Cross-country skiing"));
    expect(lookupKey("E-bike")).toBe("ebike");
    expect(lookupKey("open-water")).toBe(lookupKey("open water")); // "openwater"
  });
});

describe("activityTypeKeyFor", () => {
  it("resolves exact type names, ignoring case", () => {
    expect(activityTypeKeyFor("Running")).toBe("Running");
    expect(activityTypeKeyFor("running")).toBe("Running");
    expect(activityTypeKeyFor("RUNNING")).toBe("Running");
    expect(activityTypeKeyFor("Trail running")).toBe("Trail running");
    expect(activityTypeKeyFor("  trail  running  ")).toBe("Trail running");
    expect(activityTypeKeyFor("CrossCountrySkiing")).toBe("Cross-country skiing");
  });

  it("resolves single-word shortcuts to one unambiguous type", () => {
    expect(activityTypeKeyFor("trail")).toBe("Trail running");
    expect(activityTypeKeyFor("treadmill")).toBe("Treadmill");
    expect(activityTypeKeyFor("track")).toBe("Track running");
    expect(activityTypeKeyFor("pool")).toBe("Swimming");
    expect(activityTypeKeyFor("open water")).toBe("Open water swimming");
    expect(activityTypeKeyFor("OWS")).toBe("Open water swimming");
    expect(activityTypeKeyFor("mtb")).toBe("Mountain biking");
    expect(activityTypeKeyFor("gravel")).toBe("Gravel cycling");
    expect(activityTypeKeyFor("ebike")).toBe("E-bike");
    expect(activityTypeKeyFor("indoor bike")).toBe("Indoor cycling");
    expect(activityTypeKeyFor("scuba")).toBe("Scuba diving");
    expect(activityTypeKeyFor("snowboard")).toBe("Snowboarding");
    expect(activityTypeKeyFor("cross country")).toBe("Cross-country skiing");
    expect(activityTypeKeyFor("xc")).toBe("Cross-country skiing");
  });

  it("resolves family words to the first type of the family", () => {
    expect(activityTypeKeyFor("run")).toBe("Running");
    expect(activityTypeKeyFor("bike")).toBe("Cycling");
    expect(activityTypeKeyFor("ride")).toBe("Cycling");
    expect(activityTypeKeyFor("swim")).toBe("Swimming");
    expect(activityTypeKeyFor("hike")).toBe("Hiking");
    expect(activityTypeKeyFor("walk")).toBe("Indoor walk");
    expect(activityTypeKeyFor("ski")).toBe("Ski mountaineering");
    expect(activityTypeKeyFor("dive")).toBe("Scuba diving");
    expect(activityTypeKeyFor("gym")).toBe("Pilates");
    expect(activityTypeKeyFor("row")).toBe("Rowing");
    expect(activityTypeKeyFor("paddle")).toBe("Kayaking");
    expect(activityTypeKeyFor("multisport")).toBe("Multi-sport");
    // "triathlon" is itself a type key, so the exact-name branch wins over the family word.
    expect(activityTypeKeyFor("triathlon")).toBe("Triathlon");
  });

  it("passes unknown non-empty text through as a type key (Garmin's own names for rarer types)", () => {
    expect(activityTypeKeyFor("quidditch")).toBe("quidditch");
    expect(activityTypeKeyFor("  Quidditch  ")).toBe("Quidditch");
    expect(activityTypeKeyFor("")).toBeUndefined();
    expect(activityTypeKeyFor("   ")).toBeUndefined();
  });
});

describe("familyOf", () => {
  it("reads the family from a type key, case-insensitively", () => {
    expect(familyOf("Running")).toBe("running");
    expect(familyOf("running")).toBe("running");
    expect(familyOf(" Trail running ")).toBe("running");
    expect(familyOf("Cycling")).toBe("cycling");
    expect(familyOf("Open water swimming")).toBe("swimming");
    expect(familyOf("Scuba diving")).toBe("diving");
    expect(familyOf("Yoga")).toBe("gym");
    expect(familyOf("Multi-sport")).toBe("multisport");
  });

  it("answers 'other' for keys not in the list, and for no key at all", () => {
    expect(familyOf("Quidditch")).toBe("other");
    expect(familyOf("")).toBe("other");
    expect(familyOf(null)).toBe("other");
    expect(familyOf(undefined)).toBe("other");
  });
});

describe("sport examples (help texts)", () => {
  it("names real types, so every example resolves to itself", () => {
    expect(SPORT_EXAMPLES).toHaveLength(11);
    for (const name of SPORT_EXAMPLES) {
      expect(activityTypeKeyFor(name), name).toBe(name);
    }
  });
});
