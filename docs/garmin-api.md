# The Garmin Connect Personal API

Facts this project is built on. Everything in this document was checked against the code that calls the API ([src/garmin/](../src/garmin/)) on 2026-12-04, or against the public information of the API as of that date. Where a fact comes from the public documentation of the Personal API rather than from this codebase, it is marked **documented**. This server uses the Personal API only; the other Garmin APIs (the Cloud / Developer API with its OAuth app, and the partner integrations) are separate products, named here for orientation only. This project does not call them.

Contents:

- [The API and its tiers](#the-api-and-its-tiers)
- [The hosts](#the-hosts)
- [The personal API key](#the-personal-api-key)
- [The token](#the-token)
- [The data endpoints](#the-data-endpoints)
- [Rate limits, errors and retries](#rate-limits-errors-and-retries)
- [What the API cannot do](#what-the-api-cannot-do)
- [The shape of the data](#the-shape-of-the-data)
- [Date windows the endpoints enforce](#date-windows-the-endpoints-enforce)

## The API and its tiers

Garmin runs the Garmin Connect data under several different API products. They differ in authentication, what they can do, and who may use them. This server uses the first one:

| Tier | Authentication | Can do | Who may use it |
| --- | --- | --- | --- |
| **Personal API** (this project) | A personal API key, exchanged for a 24-hour token. | Read your own data. | Free, on your own connect.garmin.com account. For personal use: one key serves one person. |
| Cloud / Developer API | OAuth 2.0 with an app registered in the Garmin API Zone, plus a production subscription for scale. | Read and write, for the user who signed in. | Developers of apps and services, with an approved app. |
| Partner / production integrations | Partner agreement and credentials issued by Garmin. | As agreed. | Garmin's commercial partners. |

The Personal API page: <https://developer.garmin.com/gc-developer-program/personal/personal-api> (**documented**). It is the same data the Garmin App and the personal sites serve, delivered read-only. There is no application, no approval and no partner program for it: the key is created by the account holder on connect.garmin.com.

## The hosts

All of the Personal API lives on one host:

- `https://personal.connectapi.garmin.com`: the token service and every data endpoint.
- `https://personal.connectapi.garmin.cn`: the same service for accounts registered in China (**documented**).

The token exchange and the data calls go to the same host; there is no separate OAuth host, no callback URL and no second service. [src/garmin/endpoints.ts](../src/garmin/endpoints.ts) makes the host one setting (`GARMIN_API_URL`), so tests can point the whole client at a local mock. The setting accepts only `https` addresses, or `http` on a loopback address.

## The personal API key

The key is created by the user on their own account, on [connect.garmin.com](https://connect.garmin.com): **Settings → Personal API token** (**documented**).

- It is **shown once** when created; after the page closes, Garmin no longer shows it.
- It **expires after 30, 90, 180 or 365 days** (the user chooses the lifetime when creating it).
- It can be **revoked** at any time, on the same page.
- It is a long string. This server accepts 8 to 500 characters with no whitespace (a check in [src/garmin/token.ts](../src/garmin/token.ts)).
- The user's **Garmin password never leaves Garmin**: the key is the only credential this server sees.

The key is a credential like a password: whoever holds it can read the account's data for as long as the key lives. This server keeps it encrypted ([../src/web/store.ts](../src/web/store.ts), AES-256-GCM) and never shows it, not masked in full, not in logs, not to administrators.

## The token

The key is not sent with data requests. It is exchanged for a short-lived bearer token:

```
POST {host}/personalapitoken-service/personal-api/personal-api-key/token
Authorization: ApiKey {key}
```

The answer is a **plain JWT, valid for about 24 hours** (**documented**). There is **no OAuth flow, no client id or client secret, no authorization page, and no refresh token**: one POST, a token, done. This is what makes the whole product work without a partner app and without the Garmin API Zone.

How [src/garmin/token.ts](../src/garmin/token.ts) handles it:

- The token is a JWT with an expiry. The server exchanges the key when the stored token is from another key, has less than an hour left, or is absent: at most about one exchange per user per day.
- A stored token is used only when it was issued for the **current key**: the stored pair carries a SHA-256 fingerprint of the key, and a file that another process wrote is re-read before an exchange, so a running server and a second process that share the token file (`GARMIN_TOKEN_CACHE`) never keep using a token the other one already replaced.
- When a data request is answered **401**, the server exchanges the key once and retries. A second 401, or a refused key on the exchange itself (HTTP 401 or 403 from the token service), means the key is dead: expired or revoked.
- A refused key starts a **10-minute cooldown**: within it, every call gets the "key is no longer valid" message at once, without asking Garmin (Garmin has refused valid keys by mistake during outages); the first call after the cooldown tries the key again.
- The exchange request times out after 20 seconds and is retried at most 3 times only when it was never sent; an answer of HTTP 429 or 503 from the token service is "busy", not a refused key.
- The token and the key are never written to a log, a tool result or a page (both are redacted).

## The data endpoints

All data endpoints live under the same host and take the token as `Authorization: Bearer {token}`. Every one is a **read**: the Personal API has no write endpoint ([What the API cannot do](#what-the-api-cannot-do)). [src/garmin/api.ts](../src/garmin/api.ts) is the map; each entry is an endpoint of the running API.

| What | Endpoint | Dates / parameters | Answer |
| --- | --- | --- | --- |
| List activities | `GET /activitylist-service/activities/search/activities` | `start` (offset, 0-based), `limit` (1–100), `startDate`, `endDate`, `activityType`, `search`, `sortOrder`, `sortBy`, `favorite` | A JSON array of activity summaries (id, sport, name, times, distance, …). |
| One activity | `GET /activity-service/activity/{id}` | the activity id | The full detail: every value the watch recorded, splits, cadence, altitude, temperature, SpO2, power, swim, dive, strength and the rest. |
| An activity's workouts | `GET /activity-service/activity/{id}/workouts` | the activity id | The workouts attached to the activity (training plan steps), when it has any. |
| The activity file | `GET /download-service/files/activity/{id}` | the activity id | The file Garmin serves: a **ZIP archive containing the activity file**, with every value Garmin has. |
| Daily summaries | `GET /usersummary-service/v2/dailysummaries?startDate=&endDate=` | a date range | Steps, distance, energy, intensity minutes, heart rate, respiration, SpO2, … per day. |
| Sleep | `GET /sleep-service/sleep/dailySleepSummariesByDate?startDate=&endDate=` | a date range | One entry per sleep and nap: stages, heart rate, respiration, score, the user's note. |
| Steps | `GET /usersummary-service/stats/steps/daily/{startDate}/{endDate}` | dates in the path | Steps and goal per day. |
| Stress | `GET /usersummary-service/stats/stress/daily/{startDate}/{endDate}` | dates in the path | Average and maximum stress per day, the shares of rest, activity and low/medium/high. |
| Heart rate (one day) | `GET /wellness-service/wellness/dailyHeartRate?date=` | a single date | Minimum, maximum, resting heart rate, the 7-day average of the resting rate and the abnormal minutes, for that day. |
| Body Battery | `GET /wellness-service/wellness/bodyBattery/reports/daily?startDate=&endDate=` | a date range | Minimum, maximum, latest, end of day, charged, drained, and the day's events with their battery impact. |
| HRV | `GET /hrv-service/hrv/daily/{startDate}/{endDate}` | dates in the path | Last night's average, weekly average and baseline, status and words. |
| Weight | `GET /weight-service/weight/all/{startDate}/{endDate}` | dates in the path | Weight, BMI, body fat and body water, and the change against the previous measurement. |
| VO2max | `GET /metrics-service/metrics/maxmet/daily/{startDate}/{endDate}` | dates in the path | The daily VO2max. |
| Fitness age | `GET /fitnessage-service/fitnessage/v2/{date}` | a single date | Chronological age, fitness age, achievable and previous fitness age, the dominating component, or the reason when there is no data. |
| Profile settings | `GET /userprofile-service/userprofile/settings` | none | The profile: display name, measurement system (metric / imperial), time zone, and the account's settings this server applies when a call names none. |

Dates are calendar dates (`YYYY-MM-DD`) in the user's time zone. Some endpoints take the range as `startDate`/`endDate` query parameters (daily summaries, sleep, body battery) or a single `date` (the one-day heart rate endpoint); the rest take the dates in the path (`…/daily/{startDate}/{endDate}`). [src/garmin/api.ts](../src/garmin/api.ts) builds the requests; [src/activity/service.ts](../src/activity/service.ts) supplies the dates.

## Rate limits, errors and retries

**The Personal API does not publish its rate limits** (**documented**). What the code knows from experience:

- [src/garmin/http.ts](../src/garmin/http.ts) treats **HTTP 429**, and **HTTP 403 with a rate-limit text or a `Retry-After` header**, as a rate limit: it stops every request of that key for the wait Garmin names (60 seconds when none is named) and answers the call with the wait; requests of other keys go on, because the limits count the key. In the web service the stops are kept in the database, so a restart does not end them.
- A read is retried at most 3 times in all, and only when Garmin did not handle it: HTTP 429, 502, 503, 504 and a broken connection (also while the answer is read), with the backoff Garmin asks for (`Retry-After`, up to 30 seconds). HTTP 500 is never retried.
- The activity file download is sent once (one try of 60 seconds, at most 20 MB), since a retried download would spend another call.
- Answers have a size limit: 30 MB for JSON, 20 MB for binary, 5 MB for text.
- The server keeps its **own** counts on top of that, because the API's limits count the key and the server must not let one user's key run out for everyone: a per-process per-minute limit, a per-user per-day and a per-user per-week limit ([src/garmin/limiter.ts](../src/garmin/limiter.ts), configured with `GARMIN_CALLS_PER_MINUTE`, `GARMIN_CALLS_PER_USER_PER_DAY`, `GARMIN_CALLS_PER_USER_PER_WEEK`; see the [README](../README.md), Call limits). The key exchange does not count against them, and demo accounts never do.

Because the limits count the **key**, the design rule is: one user's key is spent only for that user. That is why the web service asks every user for their own key instead of holding one shared credential, and why a hosted public deployment at a larger scale would need one of the commercial tiers (a partner or production API): the Personal API's terms are for personal use.

## What the API cannot do

The Personal API is **read-only**. There is no endpoint in it to:

- add, change or delete anything in the Garmin account: no workouts, no goals, no training plans;
- upload or import files (no GPX import, no route import);
- write routes, points of interest, or any other kind of data.

So this server cannot offer what the older Cloud API based servers offered: adding routes or POIs to the account, or syncing them to the watch. The activity **file export** is the only "file" the API gives: Garmin serves the activity's own file as a ZIP.

Nothing in this server pretends otherwise: every MCP tool is a read, and the instruction text told to the AI apps says the Personal API is read-only and that data is managed in the Garmin App.

## The shape of the data

What the endpoints answer, as this server uses it (full types: [src/activity/types.ts](../src/activity/types.ts)):

- **Activity summaries** (the list endpoint): the activity id (a number), sport type and sport family, name, start and end, duration, distance, ascent, speed, pace, heart rate values, energy, steps, training effect, VO2max, favorite, and the fields the watch recorded.
- **Activity detail**: everything the summary has, plus altitude, cadence, start and end position, temperature, SpO2, and the sport-specific groups only when the watch recorded them (power, cycling, running dynamics, swim, dive, strength, stress, body battery, perceived effort, sensors), splits per km or per interval, and the attached workouts.
- **Daily summaries, sleep, steps, stress, heart rate, body battery, HRV, weight, VO2max, fitness age**: one row per day (or per sleep), in the user's time zone; values the watch has not recorded are absent, and the answer marks them as `null` rather than guessing.
- Units on the wire: the Personal API sends SI values (seconds, metres, m/s, Celsius, kcal, bpm, ml, kg; temperatures may come in kelvin and rates in hertz, and the code normalizes both). [src/activity/units.ts](../src/activity/units.ts) converts every answer to metric or imperial per call; the account's own `measurementSystem` setting picks the default when a call names none.

Freshness: the watch sends its data to the Garmin App, and the Garmin App to these servers. A workout or a night of sleep is here only after the watch synced.

## Date windows the endpoints enforce

Each daily endpoint accepts only a range up to a certain length in one request. [src/garmin/api.ts](../src/garmin/api.ts) knows each window and splits a longer range into windows of that length, in order. When the split would need more than 400 requests, it refuses early ("The date range is too large.") instead of sending dozens of requests that would all fail:

| Endpoint | One request covers at most |
| --- | --- |
| Daily summaries | 366 days |
| Sleep | 31 days |
| Steps | 28 days |
| Stress | 28 days |
| Body Battery | 31 days |
| HRV | 31 days |
| Weight | 364 days |
| VO2max | 31 days |

So a tool that asks for a whole year sends a handful of requests, one per window. The per-tool caps (365 days for daily activity, 92 for sleep, stress, body battery and HRV, 365 for weight and heart rate) sit on top of these.

The activity search endpoint has no published window of its own: [src/activity/service.ts](../src/activity/service.ts) caps its scans at the newest 2000 activities and 40 search requests (each request reads 100), so a "list everything" question stays bounded no matter how much the account holds.
