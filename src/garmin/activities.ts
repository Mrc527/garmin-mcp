/**
 * Garmin activity types for the sport filter of the workout tools.
 *
 * The Personal API names an activity by its type key (for example "Running"); the search
 * endpoint filters on it with the `activityType` parameter (a single name), and
 * /activity-service/activity/activityTypes/simple lists the types the account has (docs/
 * garmin-api.md section 3). The names below are the type keys the Garmin App uses for its
 * common activities; they are the accepted values of the sport filter, with a few words that
 * people use for them (run, bike, hike, ...).
 */

export interface ActivityType {
  /** The type key the API uses (what the `activityType` filter parameter takes). */
  key: string;
  /** The family the type belongs to (what the family words run, bike, swim, ... mean). */
  family: SportFamily;
}

/** The sport families of the sport filter. */
export type SportFamily =
  | "running"
  | "cycling"
  | "swimming"
  | "hiking"
  | "walking"
  | "skiing"
  | "diving"
  | "gym"
  | "rowing"
  | "paddling"
  | "multisport"
  | "other";

/** The common Garmin activity type keys (docs/garmin-api.md section 8). */
export const ACTIVITY_TYPES: ReadonlyArray<ActivityType> = Object.freeze([
  { key: "Running", family: "running" },
  { key: "Trail running", family: "running" },
  { key: "Treadmill", family: "running" },
  { key: "Track running", family: "running" },
  { key: "Vertical running", family: "running" },
  { key: "Virtual run", family: "running" },
  { key: "Deep water running", family: "running" },
  { key: "Indoor walk", family: "walking" },
  { key: "Virtual walk", family: "walking" },
  { key: "Walking", family: "walking" },
  { key: "Nordic walking", family: "walking" },
  { key: "Snow shoeing", family: "walking" },
  { key: "Cycling", family: "cycling" },
  { key: "Mountain biking", family: "cycling" },
  { key: "Gravel cycling", family: "cycling" },
  { key: "Gravel bike", family: "cycling" },
  { key: "Indoor cycling", family: "cycling" },
  { key: "E-bike", family: "cycling" },
  { key: "E-mtb", family: "cycling" },
  { key: "Hand cycling", family: "cycling" },
  { key: "Wheelchair sport", family: "other" },
  { key: "Swimming", family: "swimming" },
  { key: "Open water swimming", family: "swimming" },
  { key: "Hiking", family: "hiking" },
  { key: "Trekking", family: "hiking" },
  { key: "Mountaineering", family: "hiking" },
  { key: "Ski mountaineering", family: "skiing" },
  { key: "Skiing", family: "skiing" },
  { key: "Cross-country skiing", family: "skiing" },
  { key: "Downhill skiing", family: "skiing" },
  { key: "Alpine skiing", family: "skiing" },
  { key: "Backcountry skiing", family: "skiing" },
  { key: "Ski touring", family: "skiing" },
  { key: "Telemark skiing", family: "skiing" },
  { key: "Snowboarding", family: "skiing" },
  { key: "Splitboarding", family: "skiing" },
  { key: "Biathlon", family: "skiing" },
  { key: "Scuba diving", family: "diving" },
  { key: "Freediving", family: "diving" },
  { key: "Snorkeling", family: "diving" },
  { key: "Surfing", family: "other" },
  { key: "Windsurfing", family: "other" },
  { key: "Kitesurfing", family: "other" },
  { key: "Sailing", family: "other" },
  { key: "Kayaking", family: "paddling" },
  { key: "Canoeing", family: "paddling" },
  { key: "Standup paddling", family: "paddling" },
  { key: "Rowing", family: "rowing" },
  { key: "Indoor rowing", family: "rowing" },
  { key: "Golf", family: "other" },
  { key: "Fishing", family: "other" },
  { key: "Hunting", family: "other" },
  { key: "Horseback riding", family: "other" },
  { key: "Motorsports", family: "other" },
  { key: "Air sports", family: "other" },
  { key: "Pilates", family: "gym" },
  { key: "Yoga", family: "gym" },
  { key: "Meditation", family: "gym" },
  { key: "Strength training", family: "gym" },
  { key: "Cardio", family: "gym" },
  { key: "Elliptical", family: "gym" },
  { key: "Crosstrainer", family: "gym" },
  { key: "Step", family: "gym" },
  { key: "Stretching", family: "gym" },
  { key: "Interval training", family: "gym" },
  { key: "Circuit training", family: "gym" },
  { key: "Functional training", family: "gym" },
  { key: "Cross training", family: "gym" },
  { key: "Crossfit", family: "gym" },
  { key: "Kettlebell", family: "gym" },
  { key: "Calisthenics", family: "gym" },
  { key: "Jump rope", family: "gym" },
  { key: "Parkour", family: "gym" },
  { key: "Dance", family: "gym" },
  { key: "Dancing", family: "gym" },
  { key: "Climbing", family: "other" },
  { key: "Bouldering", family: "other" },
  { key: "Frisbee golf", family: "other" },
  { key: "Obstacle race", family: "other" },
  { key: "Multi-sport", family: "multisport" },
  { key: "Triathlon", family: "multisport" },
  { key: "Duathlon", family: "multisport" },
  { key: "Aquathlon", family: "multisport" },
  { key: "Ironman", family: "multisport" },
  { key: "Swimrun", family: "multisport" },
]);

const BY_KEY = new Map<string, ActivityType>(ACTIVITY_TYPES.map((t) => [t.key.toLowerCase(), t]));

/**
 * A lookup key that ignores case, spaces and punctuation: "Cross-country skiing",
 * "cross country skiing" and "CrossCountrySkiing" give the same key.
 */
export function lookupKey(text: string): string {
  return text.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "");
}

const BY_LOOKUP_KEY = new Map<string, ActivityType>(ACTIVITY_TYPES.map((t) => [lookupKey(t.key), t]));

/** The words people use for a family (matched with lookupKey). */
const FAMILY_WORDS: ReadonlyArray<[SportFamily, string[]]> = [
  ["running", ["run", "runs", "running", "jog", "jogging", "runner"]],
  ["cycling", ["bike", "bikes", "biking", "cycle", "cycling", "ride", "rides", "riding", "bicycle"]],
  ["swimming", ["swim", "swims", "swimming"]],
  ["hiking", ["hike", "hikes", "hiking"]],
  ["walking", ["walk", "walks", "walking"]],
  ["skiing", ["ski", "skis", "skiing"]],
  ["diving", ["dive", "dives", "diving"]],
  ["gym", ["gym", "workout", "fitness"]],
  ["rowing", ["row", "rowing"]],
  ["paddling", ["paddle", "paddling"]],
  ["multisport", ["multisport", "multi sport", "triathlon"]],
];

const FAMILY_BY_WORD = new Map<string, SportFamily>();
for (const [family, words] of FAMILY_WORDS) {
  for (const word of words) FAMILY_BY_WORD.set(lookupKey(word), family);
}

/**
 * The type key a sport filter means: an exact type name ("Trail running"; case, spaces and
 * punctuation do not matter) or a single word that maps to one unambiguous type ("run" ->
 * Running, "pool" -> Swimming, "open water" -> Open water swimming, "mtb" -> Mountain biking).
 * A family word (ski, dive, ride, ...) means the first type of the family. undefined when the
 * text matches nothing.
 */
export function activityTypeKeyFor(nameOrWord: string): string | undefined {
  const text = nameOrAlias(nameOrWord);
  if (!text) return undefined;
  const exact = BY_LOOKUP_KEY.get(lookupKey(text));
  if (exact) return exact.key;
  // Single-word shortcuts for the most common unambiguous types.
  const key = lookupKey(text);
  const single: ReadonlyMap<string, string> = new Map([
    ["trail", "Trail running"],
    ["treadmill", "Treadmill"],
    ["track", "Track running"],
    ["pool", "Swimming"],
    ["openwater", "Open water swimming"],
    ["ows", "Open water swimming"],
    ["mtb", "Mountain biking"],
    ["gravel", "Gravel cycling"],
    ["ebike", "E-bike"],
    ["indoorbike", "Indoor cycling"],
    ["scuba", "Scuba diving"],
    ["snowboard", "Snowboarding"],
    ["crosscountry", "Cross-country skiing"],
    ["xc", "Cross-country skiing"],
  ]);
  if (single.has(key)) return single.get(key)!;
  // A family word: the first type of the family.
  const family = FAMILY_BY_WORD.get(key);
  if (family) {
    const first = ACTIVITY_TYPES.find((t) => t.family === family);
    if (first) return first.key;
  }
  // Not in the known list: pass the text on as a type key (Garmin's own names for rarer types).
  return text;
}

/**
 * The family a type key belongs to (for the sport field of answers). "other" for a key that is
 * not in the list; the key itself is always what the answer shows.
 */
export function familyOf(typeKey: string | null | undefined): SportFamily {
  if (!typeKey) return "other";
  return BY_KEY.get(typeKey.trim().toLowerCase())?.family ?? "other";
}

/** A trimmed type key, or undefined for empty text. */
function nameOrAlias(text: string): string | undefined {
  const t = text.trim();
  return t ? t : undefined;
}

/** A few type names for help texts and error messages. */
export const SPORT_EXAMPLES: readonly string[] = Object.freeze([
  "Running",
  "Trail running",
  "Cycling",
  "Mountain biking",
  "Open water swimming",
  "Hiking",
  "Walking",
  "Skiing",
  "Scuba diving",
  "Yoga",
  "Strength training",
]);
