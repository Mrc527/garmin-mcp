/**
 * THE CONTRACT of MCP for Garmin (see docs/DESIGN.md section 5).
 *
 * Three levels:
 * - wire types: exactly what the Garmin Connect Personal API returns (docs/garmin-api.md). Every
 *   field is optional or nullable, because Garmin leaves fields out for activities and days
 *   without data;
 * - ActivityBackend: raw operations against Garmin (src/garmin/api.ts) or the demo
 *   (src/demo/activity.ts). No validation, no unit conversion, no windows longer than the API
 *   allows;
 * - domain types: what the tools return (built in src/activity/format.ts, in the user's units).
 *
 * Wire units: seconds for durations, metres for distances and elevations, m/s for speeds,
 * kcal for calories, bpm for heart rates, ml for water. Times are ISO 8601 strings with an
 * explicit offset: the ...GMT variants are UTC, the ...Local variants carry the user's offset.
 */

// ---------------------------------------------------------------------------------------------
// Units
// ---------------------------------------------------------------------------------------------

/** Units of answers and unit-bearing inputs. */
export type UnitChoice = "metric" | "imperial";

/** The unit of every number in an answer, given once per answer as `units`. */
export interface UnitLabels {
  distance: "km" | "mi";
  elevation: "m" | "ft";
  speed: "km/h" | "mph";
  pace: "min/km" | "min/mi";
  temperature: "°C" | "°F";
  energy: "kcal";
  heart_rate: "bpm";
  volume: "ml" | "fl oz";
  weight: "kg" | "lb";
}

// ---------------------------------------------------------------------------------------------
// Wire level: activities (/activitylist-service, /activity-service, /download-service)
// ---------------------------------------------------------------------------------------------

/** The activity type of an activity (typeKey, for example "Running"). */
export interface WireActivityType {
  typeId?: number | null;
  typeKey?: string | null;
  parentTypeId?: number | null;
}

/** One activity of the search answer (/activitylist-service/activities/search/activities). */
export interface WireActivity {
  activityId?: number | null;
  activityUUID?: string | null;
  activityName?: string | null;
  description?: string | null;
  startTimeLocal?: string | null;
  startTimeGMT?: string | null;
  endTimeGMT?: string | null;
  activityType?: WireActivityType | null;
  eventType?: WireActivityType | null;
  distance?: number | null;
  duration?: number | null;
  elapsedDuration?: number | null;
  movingDuration?: number | null;
  elevationGain?: number | null;
  elevationLoss?: number | null;
  averageSpeed?: number | null;
  maxSpeed?: number | null;
  startLatitude?: number | null;
  startLongitude?: number | null;
  endLatitude?: number | null;
  endLongitude?: number | null;
  calories?: number | null;
  averageHR?: number | null;
  maxHR?: number | null;
  steps?: number | null;
  minElevation?: number | null;
  maxElevation?: number | null;
  avgElevation?: number | null;
  minTemperature?: number | null;
  maxTemperature?: number | null;
  averageTemperature?: number | null;
  minSpo2?: number | null;
  avgSpo2?: number | null;
  maxSpo2?: number | null;
  avgPower?: number | null;
  maxPower?: number | null;
  averageRunCadenceInStepsPerMinute?: number | null;
  maxRunningCadenceInStepsPerMinute?: number | null;
  averageBikingCadenceInRevPerMinute?: number | null;
  maxBikingCadenceInRevPerMinute?: number | null;
  averageSwimCadenceInStrokesPerMinute?: number | null;
  maxSwimCadenceInStrokesPerMinute?: number | null;
  averageSWOLF?: number | null;
  minSWOLF?: number | null;
  strokes?: number | null;
  activeLengths?: number | null;
  poolLength?: number | null;
  unitOfPoolLength?: string | null;
  aerobicTrainingEffect?: number | null;
  anaerobicTrainingEffect?: number | null;
  trainingStressScore?: number | null;
  intensityFactor?: number | null;
  normalizedPower?: number | null;
  functionalThresholdPower?: number | null;
  vO2MaxValue?: number | null;
  averageGforce?: number | null;
  maxGforce?: number | null;
  verticalRatio?: number | null;
  verticalOscillation?: number | null;
  strideLength?: number | null;
  groundContactTime?: number | null;
  averageStress?: number | null;
  maxStress?: number | null;
  differenceBodyBattery?: number | null;
  beginPackWeight?: number | null;
  avgPackWeight?: number | null;
  maxPackWeight?: number | null;
  floorsClimbed?: number | null;
  floorsDescended?: number | null;
  avgVerticalSpeed?: number | null;
  maxVerticalSpeed?: number | null;
  maxDepth?: number | null;
  averageDepth?: number | null;
  diveCount?: number | null;
  lapCount?: number | null;
  isFavorite?: boolean | null;
  isPR?: boolean | null;
  isManualActivity?: boolean | null;
  isParent?: boolean | null;
  isDecoDive?: boolean | null;
  parentId?: number | null;
  hasPolyline?: boolean | null;
  locationName?: string | null;
  manufacturer?: string | null;
  [field: string]: unknown;
}

/** The summary of one activity (/activity-service/activity/{id}). */
export interface WireActivitySummary {
  startTimeLocal?: string | null;
  startTimeGMT?: string | null;
  startLatitude?: number | null;
  startLongitude?: number | null;
  endLatitude?: number | null;
  endLongitude?: number | null;
  distance?: number | null;
  duration?: number | null;
  movingDuration?: number | null;
  elapsedDuration?: number | null;
  elevationGain?: number | null;
  elevationLoss?: number | null;
  minElevation?: number | null;
  maxElevation?: number | null;
  avgElevation?: number | null;
  averageSpeed?: number | null;
  averageMovingSpeed?: number | null;
  maxSpeed?: number | null;
  averageGradeAdjustedSpeed?: number | null;
  calories?: number | null;
  bmrCalories?: number | null;
  caloriesEstimated?: number | null;
  caloriesConsumed?: number | null;
  waterEstimated?: number | null;
  waterConsumed?: number | null;
  carbonOffset?: number | null;
  averageHR?: number | null;
  minHR?: number | null;
  maxHR?: number | null;
  recoveryHeartRate?: number | null;
  averageRunCadence?: number | null;
  maxRunCadence?: number | null;
  maxLapAvgRunCadence?: number | null;
  averageBikeCadence?: number | null;
  maxBikeCadence?: number | null;
  averageSwimCadence?: number | null;
  maxSwimCadence?: number | null;
  strokeCadence?: number | null;
  averageStrokeDistance?: number | null;
  averageStrokeCadence?: number | null;
  maxStrokeCadence?: number | null;
  totalNumberOfStrokes?: number | null;
  distancePerStroke?: number | null;
  averageSWOLF?: number | null;
  minSWOLF?: number | null;
  poolLength?: number | null;
  numberOfActiveLengths?: number | null;
  unitOfPoolLength?: string | null;
  averagePower?: number | null;
  maxPower?: number | null;
  maxPowerTwentyMinutes?: number | null;
  minPower?: number | null;
  normalizedPower?: number | null;
  functionalThresholdPower?: number | null;
  directFunctionalThresholdPower?: number | null;
  averageSeatedPower?: number | null;
  maxSeatedPower?: number | null;
  averageStandingPower?: number | null;
  maxStandingPower?: number | null;
  leftBalance?: number | null;
  rightBalance?: number | null;
  totalWork?: number | null;
  leftTorqueEffectiveness?: number | null;
  rightTorqueEffectiveness?: number | null;
  leftPedalSmoothness?: number | null;
  rightPedalSmoothness?: number | null;
  averageTemperature?: number | null;
  maxTemperature?: number | null;
  minTemperature?: number | null;
  avgSpo2?: number | null;
  minSpo2?: number | null;
  maxSpo2?: number | null;
  avgRespirationRate?: number | null;
  minRespirationRate?: number | null;
  maxRespirationRate?: number | null;
  lactateThresholdHeartRate?: number | null;
  lactateThresholdSpeed?: number | null;
  verticalRatio?: number | null;
  verticalOscillation?: number | null;
  strideLength?: number | null;
  groundContactTime?: number | null;
  groundContactBalanceLeft?: number | null;
  avgGroundContactTime?: number | null;
  avgGroundContactBalance?: number | null;
  avgVerticalOscillation?: number | null;
  avgStrideLength?: number | null;
  avgFlow?: number | null;
  avgGrit?: number | null;
  maxFlow?: number | null;
  maxGrit?: number | null;
  jumpCount?: number | null;
  perceivedWorkoutEffort?: number | null;
  directWorkoutFeel?: number | null;
  directWorkoutRpe?: number | null;
  directWorkoutComplianceScore?: number | null;
  trainingEffect?: number | null;
  trainingEffectLabel?: string | null;
  anaerobicTrainingEffect?: number | null;
  aerobicTrainingEffectMessage?: string | null;
  anaerobicTrainingEffectMessage?: string | null;
  trainingStressScore?: number | null;
  intensityFactor?: number | null;
  activityTrainingLoad?: number | null;
  moderateIntensityMinutes?: number | null;
  vigorousIntensityMinutes?: number | null;
  steps?: number | null;
  standingTime?: number | null;
  seatedTime?: number | null;
  avgStress?: number | null;
  maxStress?: number | null;
  startStress?: number | null;
  endStress?: number | null;
  differenceStress?: number | null;
  beginPotentialStamina?: number | null;
  endPotentialStamina?: number | null;
  minAvailableStamina?: number | null;
  differenceBodyBattery?: number | null;
  floorsClimbed?: number | null;
  floorsDescended?: number | null;
  beginPackWeight?: number | null;
  avgPackWeight?: number | null;
  maxPackWeight?: number | null;
  packWeightCalories?: number | null;
  impactLoad?: number | null;
  stepSpeedLoss?: number | null;
  stepSpeedLossPercent?: number | null;
  maxDepth?: number | null;
  averageDepth?: number | null;
  surfaceInterval?: number | null;
  bottomTime?: number | null;
  maxBottomTime?: number | null;
  startCns?: number | null;
  endCns?: number | null;
  startN2?: number | null;
  endN2?: number | null;
  diveAlert?: string | null;
  isDecoDive?: boolean | null;
  diveCount?: number | null;
  maxAcceleration?: number | null;
  maxGradeValue?: unknown;
  [field: string]: unknown;
}

/** The metadata of an activity (/activity-service/activity/{id}). */
export interface WireActivityMetadata {
  isOriginal?: boolean | null;
  fileFormat?: { formatId?: number | null; formatKey?: string | null } | null;
  lastUpdateDate?: string | null;
  uploadedDate?: string | null;
  videoUrl?: string | null;
  manufacturer?: string | null;
  lapCount?: number | null;
  sensors?: Array<{
    manufacturer?: string | null;
    productName?: string | null;
    batteryLevel?: number | null;
    softwareVersion?: number | null;
    [field: string]: unknown;
  }> | null;
  [field: string]: unknown;
}

/** One split of an activity (what the Suunto template called a lap). */
export interface WireSplitSummary {
  startTimeLocal?: string | null;
  startTimeGMT?: string | null;
  startLatitude?: number | null;
  startLongitude?: number | null;
  endLatitude?: number | null;
  endLongitude?: number | null;
  distance?: number | null;
  duration?: number | null;
  movingDuration?: number | null;
  elapsedDuration?: number | null;
  elevationGain?: number | null;
  elevationLoss?: number | null;
  minElevation?: number | null;
  maxElevation?: number | null;
  avgElevation?: number | null;
  averageSpeed?: number | null;
  averageMovingSpeed?: number | null;
  maxSpeed?: number | null;
  calories?: number | null;
  averageHR?: number | null;
  minHR?: number | null;
  maxHR?: number | null;
  averageRunCadence?: number | null;
  maxRunCadence?: number | null;
  averageBikeCadence?: number | null;
  maxBikeCadence?: number | null;
  averageSwimCadence?: number | null;
  maxSwimCadence?: number | null;
  averagePower?: number | null;
  maxPower?: number | null;
  minPower?: number | null;
  normalizedPower?: number | null;
  totalWork?: number | null;
  averageTemperature?: number | null;
  maxTemperature?: number | null;
  minTemperature?: number | null;
  avgSpo2?: number | null;
  minSpo2?: number | null;
  maxSpo2?: number | null;
  avgStress?: number | null;
  maxStress?: number | null;
  messageIndex?: number | null;
  noOfSplits?: number | null;
  splitType?: string | null;
  mode?: string | null;
  numFalls?: number | null;
  maxPackWeight?: number | null;
  [field: string]: unknown;
}

/** A workout (training plan step) attached to an activity. */
export interface WireWorkout {
  index?: number | null;
  workoutName?: string | null;
  timeCreated?: string | null;
  sport?: string | null;
  manufacturer?: string | null;
  multisportSet?: number | null;
  workoutPhrase?: string | null;
  steps?: Array<{
    stepIndex?: number | null;
    name?: string | null;
    intensity?: string | null;
    durationType?: string | null;
    durationValue?: number | null;
    targetType?: string | null;
    targetValue?: number | null;
    targetValueLow?: number | null;
    targetValueHigh?: number | null;
    notes?: string | null;
    exerciseCategory?: string | null;
    exerciseName?: string | null;
    exerciseWeightValue?: number | null;
    weightDisplayUnit?: string | null;
    [field: string]: unknown;
  }> | null;
  [field: string]: unknown;
}

/** The detail of one activity (/activity-service/activity/{id}). */
export interface WireActivityDetail {
  activityId?: number | null;
  activityUUID?: string | null;
  activityName?: string | null;
  description?: string | null;
  parentId?: number | null;
  parentName?: string | null;
  isMultiSportParent?: boolean | null;
  activityTypeDTO?: WireActivityType | null;
  eventTypeDTO?: WireActivityType | null;
  timeZoneUnitDTO?: { unitId?: number | null; unitKey?: string | null; timeZone?: string | null } | null;
  metadataDTO?: WireActivityMetadata | null;
  summaryDTO?: WireActivitySummary | null;
  splitSummaries?: WireSplitSummary[] | null;
  locationName?: string | null;
  diveInfo?: Record<string, unknown> | null;
  videoGameInfo?: Record<string, unknown> | null;
  [field: string]: unknown;
}

/** Query of one page of activities (the search endpoint pages by start and limit). */
export interface ListActivitiesQuery {
  /** Offset in the ordered result (default 0). */
  start: number;
  /** 1 to 100 (default 20). */
  limit: number;
  /** Local calendar dates YYYY-MM-DD, both inclusive. */
  startDate?: string;
  endDate?: string;
  /** A type key, for example "Running". */
  activityType?: string;
  /** Search in names and descriptions. */
  search?: string;
  sortOrder?: "asc" | "desc";
  sortBy?: string;
  favorite?: number;
}

// ---------------------------------------------------------------------------------------------
// Wire level: daily wellness data
// ---------------------------------------------------------------------------------------------

/** One sleep (/sleep-service/sleep/dailySleepSummariesByDate). Durations in seconds, times ISO. */
export interface WireSleep {
  id?: number | null;
  calendarDate?: string | null;
  sleepTimeSeconds?: number | null;
  napTimeSeconds?: number | null;
  sleepWindowConfirmed?: boolean | null;
  sleepStartTimestampGMT?: string | null;
  sleepEndTimestampGMT?: string | null;
  sleepStartTimestampLocal?: string | null;
  sleepEndTimestampLocal?: string | null;
  autoSleepStartTimestampGMT?: string | null;
  autoSleepEndTimestampGMT?: string | null;
  unmeasurableSleepSeconds?: number | null;
  deepSleepSeconds?: number | null;
  lightSleepSeconds?: number | null;
  remSleepSeconds?: number | null;
  awakeSleepSeconds?: number | null;
  averageHeartRate?: number | null;
  avgHeartRate?: number | null;
  avgSleepStress?: number | null;
  averageSpO2Value?: number | null;
  lowestSpO2Value?: number | null;
  highestSpO2Value?: number | null;
  averageRespirationValue?: number | null;
  lowestRespirationValue?: number | null;
  highestRespirationValue?: number | null;
  awakeCount?: number | null;
  sleepScoreFeedback?: string | null;
  sleepScores?: Record<string, unknown> | null;
  breathingDisruptionSeverity?: string | null;
  userNote?: string | null;
  sleepNeed?: {
    baseline?: number | null;
    actual?: number | null;
    feedback?: string | null;
    recommendedBedtimeStartMins?: number | null;
    recommendedBedtimeEndMins?: number | null;
    [field: string]: unknown;
  } | null;
  dailyNapDTOS?: Array<{
    calendarDate?: string | null;
    napTimeSec?: number | null;
    napStartTimestampGMT?: string | null;
    napEndTimestampGMT?: string | null;
    napFeedback?: string | null;
    [field: string]: unknown;
  }> | null;
  [field: string]: unknown;
}

/** One day of the v2 daily summaries (/usersummary-service/v2/dailysummaries). */
export interface WireDailySummary {
  uuid?: string | null;
  calendarDate?: string | null;
  source?: string | null;
  includesWellnessData?: boolean | null;
  includesActivityData?: boolean | null;
  wellnessChronology?: {
    startTimestampGmt?: string | null;
    startTimestampLocal?: string | null;
    endTimestampGmt?: string | null;
    endTimestampLocal?: string | null;
    totalDurationInMillis?: number | null;
  } | null;
  movement?: {
    steps?: { goal?: number | null; value?: number | null; distanceInMeters?: number | null } | null;
    floorsAscended?: { goal?: number | null; value?: number | null } | null;
    floorsDescended?: { goal?: number | null; value?: number | null } | null;
    [field: string]: unknown;
  } | null;
  calories?: {
    burnedResting?: number | null;
    burnedActive?: number | null;
    burnedTotal?: number | null;
    consumedGoal?: number | null;
    consumedValue?: number | null;
    consumedRemaining?: number | null;
  } | null;
  heartRate?: {
    minValue?: number | null;
    maxValue?: number | null;
    restingValue?: number | null;
    alertCount?: number | null;
  } | null;
  intensityMinutes?: {
    goal?: number | null;
    moderate?: number | null;
    vigorous?: number | null;
  } | null;
  stress?: {
    avgLevel?: number | null;
    maxLevel?: number | null;
    restProportion?: number | null;
    activityProportion?: number | null;
    uncategorizedProportion?: number | null;
    lowStressProportion?: number | null;
    mediumStressProportion?: number | null;
    highStressProportion?: number | null;
    qualifier?: string | null;
    totalDurationInMillis?: number | null;
    restDurationInMillis?: number | null;
    activityDurationInMillis?: number | null;
    uncategorizedDurationInMillis?: number | null;
    lowStressDurationInMillis?: number | null;
    mediumStressDurationInMillis?: number | null;
    highStressDurationInMillis?: number | null;
  } | null;
  bodyBattery?: {
    minValue?: number | null;
    maxValue?: number | null;
    chargedValue?: number | null;
    drainedValue?: number | null;
    latestValue?: number | null;
    endOfDayValue?: number | null;
    activityEvents?: Array<{
      eventType?: string | null;
      eventStartTimeGmt?: string | null;
      eventStartTimeLocal?: string | null;
      bodyBatteryImpact?: number | null;
      shortFeedback?: string | null;
      activityName?: string | null;
      activityType?: string | null;
      activityId?: number | null;
      durationInMillis?: number | null;
      [field: string]: unknown;
    }> | null;
  } | null;
  hydration?: {
    goalInMl?: number | null;
    goalInFractionalMl?: number | null;
    consumedInFractionalMl?: number | null;
  } | null;
  respiration?: {
    avgValue?: number | null;
    maxValue?: number | null;
    minValue?: number | null;
    latestValue?: number | null;
    latestTimestampGmt?: string | null;
  } | null;
  pulseOx?: {
    avgValue?: number | null;
    minValue?: number | null;
    latestValue?: number | null;
    avgAltitudeInMeters?: number | null;
  } | null;
  [field: string]: unknown;
}

/** One day of the steps stats (/usersummary-service/stats/steps/daily). */
export interface WireSteps {
  calendarDate?: string | null;
  totalSteps?: number | null;
  totalDistance?: number | null;
  stepGoal?: number | null;
  [field: string]: unknown;
}

/** One day of the stress chart (/usersummary-service/stats/stress/daily). `values` keys vary. */
export interface WireStress {
  calendarDate?: string | null;
  values?: Record<string, unknown> | null;
  [field: string]: unknown;
}

/** One day of heart rate (/wellness-service/wellness/dailyHeartRate). */
export interface WireHeartRate {
  calendarDate?: { date?: string | null; localDate?: string | null } | string | null;
  startTimestampGMT?: string | null;
  endTimestampGMT?: string | null;
  maxHeartRate?: number | null;
  minHeartRate?: number | null;
  restingHeartRate?: number | null;
  lastSevenDaysAvgRestingHeartRate?: number | null;
  abnormalHrThresholdValue?: number | null;
  lowAbnormalHrThresholdValue?: number | null;
  heartRateValues?: unknown[] | null;
  [field: string]: unknown;
}

/** One day of the body battery reports (/wellness-service/wellness/bodyBattery/reports/daily). */
export interface WireBodyBattery {
  date?: string | null;
  charged?: number | null;
  drained?: number | null;
  startTimestampGMT?: string | null;
  endTimestampGMT?: string | null;
  bodyBatteryDynamicFeedbackEvent?: {
    eventTimestampGmt?: string | null;
    bodyBatteryLevel?: string | null;
    feedbackShortType?: string | null;
  } | null;
  endOfDayBodyBatteryDynamicFeedbackEvent?: {
    eventTimestampGmt?: string | null;
    bodyBatteryLevel?: string | null;
    feedbackShortType?: string | null;
  } | null;
  bodyBatteryActivityEvent?: Array<{
    eventType?: string | null;
    eventStartTimeGmt?: string | null;
    bodyBatteryImpact?: number | null;
    feedbackType?: string | null;
    shortFeedback?: string | null;
    [field: string]: unknown;
  }> | null;
  [field: string]: unknown;
}

/** One day of the HRV summaries (/hrv-service/hrv/daily). */
export interface WireHrvSummary {
  calendarDate?: string | null;
  weeklyAvg?: number | null;
  lastNightAvg?: number | null;
  lastNight5MinHigh?: number | null;
  baseline?: { lowUpper?: number | null; balancedLow?: number | null; balancedUpper?: number | null; markerValue?: number | null } | null;
  status?: string | null;
  feedbackPhrase?: string | null;
  [field: string]: unknown;
}

/** One weight entry (/weight-service/weight/all). Weight in kg. */
export interface WireWeight {
  date?: number | null;
  calendarDate?: string | null;
  weight?: number | null;
  bmi?: number | null;
  bodyFat?: number | null;
  bodyWater?: number | null;
  boneMass?: number | null;
  muscleMass?: number | null;
  visceralFat?: number | null;
  metabolicAge?: number | null;
  timestampGMT?: number | null;
  weightDelta?: number | null;
  [field: string]: unknown;
}

/** The fitness age of one day (/fitnessage-service/fitnessage/v2/{date}). */
export interface WireFitnessAge {
  chronologicalAge?: number | null;
  fitnessAge?: number | null;
  achievableFitnessAge?: number | null;
  previousFitnessAge?: number | null;
  lastUpdated?: string | null;
  invalidReason?: string | null;
  components?: Record<string, { value?: number | null; targetValue?: number | null; potentialAge?: number | null; priority?: number | null; stale?: boolean | null; [field: string]: unknown }> | null;
  [field: string]: unknown;
}

/** One day of the VO2max stats (/metrics-service/metrics/maxmet/daily). */
export interface WireVo2Max {
  generic?: { calendarDate?: string | null; vo2MaxPreciseValue?: number | null; vo2MaxValue?: number | null } | null;
  cycling?: { calendarDate?: string | null; vo2MaxPreciseValue?: number | null; vo2MaxValue?: number | null } | null;
  rowing?: { calendarDate?: string | null; vo2MaxPreciseValue?: number | null; vo2MaxValue?: number | null } | null;
  [field: string]: unknown;
}

/** The user's profile settings (/userprofile-service/userprofile/settings). */
export interface WireSettings {
  displayName?: string | null;
  preferredLocale?: string | null;
  /** "METRIC", "US_CUSTOMARY" or "UK_IMPERIAL". */
  measurementSystem?: string | null;
  timeZone?: string | null;
  [field: string]: unknown;
}

/** The connected Garmin account (from the profile settings). */
export interface GarminAccount {
  /** The account's display name (the profile settings' `displayName`). */
  displayName: string;
  /** The account's preferred locale (for example "en"), once known. */
  locale?: string;
  /** The account's measurement system ("metric" or "imperial"), once known. */
  measurementSystem?: UnitChoice;
  /** The account's IANA time zone (for example "Europe/Rome"), once known. */
  timeZone?: string;
  /** When the current bearer token expires (ISO 8601), once known. */
  tokenExpiresAt?: string;
}

// ---------------------------------------------------------------------------------------------
// Backend
// ---------------------------------------------------------------------------------------------

/** Raw operations against Garmin (or the demo). Dates are calendar dates YYYY-MM-DD, both inclusive. */
export interface ActivityBackend {
  readonly kind: "garmin" | "demo";
  // Activities
  listActivities(q: ListActivitiesQuery): Promise<WireActivity[]>;
  getActivity(activityId: number): Promise<WireActivityDetail>;
  getActivityWorkouts(activityId: number): Promise<WireWorkout[]>;
  /** The activity file as Garmin serves it (a ZIP archive with the FIT). */
  downloadActivity(activityId: number): Promise<Buffer>;
  // Daily wellness (the window is split into API-sized chunks by the backend)
  dailySummaries(from: string, to: string): Promise<WireDailySummary[]>;
  sleep(from: string, to: string): Promise<WireSleep[]>;
  steps(from: string, to: string): Promise<WireSteps[]>;
  stress(from: string, to: string): Promise<WireStress[]>;
  /** One day (the endpoint takes a single date). */
  heartRate(date: string): Promise<WireHeartRate | null>;
  bodyBattery(from: string, to: string): Promise<WireBodyBattery[]>;
  hrv(from: string, to: string): Promise<WireHrvSummary[]>;
  weight(from: string, to: string): Promise<WireWeight[]>;
  fitnessAge(date: string): Promise<WireFitnessAge | null>;
  vo2max(from: string, to: string): Promise<WireVo2Max[]>;
  // Account
  settings(): Promise<WireSettings>;
  /** When the current bearer token expires (epoch milliseconds), once known (garmin_account_info). */
  tokenExpiresAt?: number;

  close(): Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// Domain level (what tools return), in the units of the answer
// ---------------------------------------------------------------------------------------------

export interface Position {
  latitude: number;
  longitude: number;
  /** In units.elevation. */
  altitude?: number;
}

/** One activity in a list. */
export interface ActivitySummary {
  activity_id: number;
  /** The activity type key (for example "Running"), or "Unknown activity". */
  sport: string;
  name?: string;
  /** Local start time, ISO 8601 with the activity's own offset (Garmin's ...Local time). */
  start: string;
  end?: string;
  /** h:mm:ss */
  duration: string;
  duration_s: number;
  /** units.distance, 2 decimals. */
  distance?: number;
  /** units.elevation, whole numbers. */
  ascent?: number;
  descent?: number;
  /** units.speed, 1 decimal. */
  avg_speed?: number;
  max_speed?: number;
  /** m:ss per units.pace (only for sports where pace makes sense: on foot, swimming per 100). */
  avg_pace?: string;
  avg_hr?: number;
  max_hr?: number;
  energy_kcal?: number;
  steps?: number;
  /** Training effect (Garmin's 1 to 5 scale, 1 decimal). */
  training_effect?: number;
  /** VO2max during the activity (ml/kg/min, 1 decimal), when the watch has one. */
  vo2max?: number;
}

/** One split of an activity (Garmin's splitSummaries). */
export interface ActivitySplit {
  /** Split number, from 1. */
  split: number;
  /** Seconds from the activity start, when the split has a time. */
  start_s?: number;
  duration?: string;
  duration_s?: number;
  distance?: number;
  avg_hr?: number;
  max_hr?: number;
  avg_speed?: number;
  avg_pace?: string;
  ascent?: number;
  descent?: number;
  calories?: number;
  [field: string]: unknown;
}

/** A full activity. */
export interface Activity extends ActivitySummary {
  description?: string;
  /** The activity's offset from UTC, "+HH:MM". */
  utc_offset: string;
  min_altitude?: number;
  max_altitude?: number;
  avg_cadence?: number;
  max_cadence?: number;
  start_position?: Position;
  end_position?: Position;
  min_temperature?: number;
  max_temperature?: number;
  avg_spo2_pct?: number;
  min_spo2_pct?: number;
  power?: Record<string, unknown>;
  cycling?: Record<string, unknown>;
  running_dynamics?: Record<string, unknown>;
  swim?: Record<string, unknown>;
  dive?: Record<string, unknown>;
  strength?: Record<string, unknown>;
  balance?: Record<string, unknown>;
  perceived_effort?: number;
  stress?: Record<string, unknown>;
  body_battery?: Record<string, unknown>;
  sensors?: Array<Record<string, unknown>>;
  workouts?: Array<Record<string, unknown>>;
  splits?: ActivitySplit[];
  units: UnitLabels;
}

/** One day of daily summaries (steps, energy, ...). */
export interface DaySummary {
  /** Local calendar date, YYYY-MM-DD. */
  date: string;
  steps?: number | null;
  steps_goal?: number | null;
  /** units.distance, 2 decimals. */
  distance?: number | null;
  /** Resting + active calories. */
  energy_kcal?: number | null;
  active_kcal?: number | null;
  resting_kcal?: number | null;
  consumed_kcal?: number | null;
  /** minutes */
  moderate_intensity_minutes?: number | null;
  vigorous_intensity_minutes?: number | null;
  resting_hr?: number | null;
  min_hr?: number | null;
  max_hr?: number | null;
  stress_avg?: number | null;
  stress_max?: number | null;
  body_battery_min?: number | null;
  body_battery_max?: number | null;
  body_battery_charged?: number | null;
  body_battery_drained?: number | null;
  /** ml or fl oz (units.volume), 0 decimals. */
  water_ml?: number | null;
  respiration_avg?: number | null;
  spo2_avg?: number | null;
  vo2max?: number | null;
  /** true when Garmin answered that it has no data for the day. */
  empty?: boolean;
}

/** One night of sleep. */
export interface SleepNight {
  /** Local date of the sleep (the calendar date Garmin assigns to it), YYYY-MM-DD. */
  date: string;
  is_nap: boolean;
  /** Local times, ISO 8601 with offset. */
  start?: string;
  end?: string;
  /** h:mm, and seconds. */
  duration?: string;
  duration_s?: number;
  /** h:mm, and seconds (deep, light, rem, awake). */
  deep?: string;
  deep_s?: number;
  light?: string;
  light_s?: number;
  rem?: string;
  rem_s?: number;
  awake?: string;
  awake_s?: number;
  hr_avg?: number;
  stress_avg?: number;
  spo2_avg_pct?: number;
  spo2_min_pct?: number;
  respiration_avg?: number;
  /** Garmin's sleep score feedback (a short phrase), when the watch has one. */
  score_feedback?: string;
  /** Minutes Garmin says the user needed, when known. */
  need_min?: number;
  note?: string;
}

/** One day of stress. Levels 0 to 100. */
export interface StressDay {
  date: string;
  /** 0 to 100. */
  avg?: number | null;
  max?: number | null;
  /** Shares of the day, 0 to 1, as percentages 0 to 100. */
  rest_pct?: number | null;
  activity_pct?: number | null;
  uncategorized_pct?: number | null;
  low_pct?: number | null;
  medium_pct?: number | null;
  high_pct?: number | null;
  /** Garmin's word for the day ("low", "medium", ...), when it gives one. */
  qualifier?: string;
}

/** One day of body battery. Values 0 to 100. */
export interface BodyBatteryDay {
  date: string;
  min?: number | null;
  max?: number | null;
  /** Net change: charged minus drained. */
  charged?: number | null;
  drained?: number | null;
  latest?: number | null;
  end_of_day?: number | null;
  /** The day's charging/draining feedback (for example "recovery"). */
  feedback?: string;
  /** The activities of the day with their battery impact. */
  events?: Array<{
    type?: string;
    start?: string;
    impact?: number;
    feedback?: string;
    activity?: string;
    activity_id?: number;
    duration?: string;
  }>;
}

/** One day of heart rate. */
export interface HeartRateDay {
  date: string;
  min?: number | null;
  max?: number | null;
  resting?: number | null;
  /** The 7-day average of the resting heart rate, when Garmin has it. */
  resting_avg_7d?: number | null;
  /** How many minutes were above the abnormal threshold, when known. */
  abnormal_minutes?: number | null;
}

/** One day of HRV. Values in ms. */
export interface HrvDay {
  date: string;
  /** The average of the last night, in ms. */
  last_night_avg?: number | null;
  /** The average of the week, in ms. */
  weekly_avg?: number | null;
  /** Garmin's baseline (the middle of the balanced range), in ms. */
  baseline?: number | null;
  /** Garmin's status word, when it has one. */
  status?: string;
  feedback?: string;
}

/** One day of weight. */
export interface WeightDay {
  date: string;
  /** units.weight, 1 decimal. */
  weight?: number | null;
  bmi?: number | null;
  /** Percent, 1 decimal. */
  body_fat_pct?: number | null;
  /** Percent, 1 decimal. */
  body_water_pct?: number | null;
  /** Change against the previous entry, units.weight, 1 decimal (signed). */
  delta?: number | null;
}

/** The fitness age on one date. */
export interface FitnessAgeInfo {
  /** Local date, YYYY-MM-DD. */
  date: string;
  chronological_age: number | null;
  fitness_age?: number | null;
  achievable_fitness_age?: number | null;
  previous_fitness_age?: number | null;
  /** The component Garmin weighs most (for example "resting_heart_rate"). */
  priority_component?: string;
  invalid_reason?: string;
}

/** One day of VO2max. */
export interface Vo2MaxDay {
  date: string;
  /** ml/kg/min, 1 decimal. */
  generic?: number | null;
  cycling?: number | null;
  rowing?: number | null;
}

/** The connected account (what garmin_account_info returns). */
export interface AccountInfo {
  display_name: string;
  locale?: string;
  /** The account's own unit setting ("metric" or "imperial"), when the profile has one. */
  measurement_system?: string;
  time_zone?: string;
  /** When the current bearer token expires (ISO 8601), when known. */
  token_expires_at?: string;
}
