# Claude Connectors Directory: submission texts for MCP for Garmin

This file holds everything needed to submit **MCP for Garmin** to the Claude Connectors Directory: the text to paste into each field of the form, the answers to choose, the instructions for the reviewers, and what to do before you submit.

- Form: https://claude.ai/directory/manage, then **Submit new** and **MCP connector**. You need a paid Claude plan (on Team or Enterprise, an Owner submits).
- Anthropic's guides: [Submit a connector](https://claude.com/docs/connectors/building/submission), [review criteria](https://claude.com/docs/connectors/building/review-criteria), [Software Directory Policy](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy).
- Text inside a code block is meant to be pasted as it is. Character counts include spaces and line breaks.
- Never write the password of the demo account, or any Garmin key, into this file: it is in a public repository. Type them only into the form.
- The connector reads each user's own data through the **Garmin Connect Personal API**, with **each user's own personal API key**: there is no partner program, no client id or secret, and no shared credential on our side. Two things need care instead: the **Personal API is for personal use** (see [Before you submit](#before-you-submit)) and the **health data** question (see [Personal health data](#personal-health-data)).

Contents:

1. [Before you submit](#before-you-submit)
2. [Step 1: Connection](#step-1-connection)
3. [Step 2: Tools](#step-2-tools)
4. [Step 3: Listing](#step-3-listing)
5. [Step 4: Use cases](#step-4-use-cases)
6. [Step 5: Company](#step-5-company)
7. [Step 6: Authentication](#step-6-authentication)
8. [Step 7: Data handling](#step-7-data-handling)
9. [Step 8: Test and launch](#step-8-test-and-launch)
10. [Step 9: Compliance](#step-9-compliance)
11. [Step 10: Review and submit](#step-10-review-and-submit)
12. [Things a reviewer may question](#things-a-reviewer-may-question)

---

## Before you submit

Do these in order. Tick each one.

### 1. Check the Garmin side

There is **nothing to apply for**: the Personal API is free, has no partner program, no API Zone and no production subscription. Each user connects with their own personal key, so our server holds no Garmin credential at all.

- [ ] Confirm the hosted service runs on the Personal API: the admin page's **Garmin API** card says the Personal API is in use, shows where the users' requests go (the Garmin servers on the internet, or a custom override for tests) and the call limits in use.
- [ ] Check the server's call limits fit a public listing: `GARMIN_CALLS_PER_MINUTE` (default 10 for the whole server), `GARMIN_CALLS_PER_USER_PER_DAY` (default 100) and `GARMIN_CALLS_PER_USER_PER_WEEK` (default 100) in `.env` on the server. The Personal API does not publish its limits, and they count each user's own key: a user who hits them gets a clear "call limit" message, and their key is the one spent, never a shared one. Raise or lower the per-user values, then `docker compose up -d` and check the **Call limits** line of the **Garmin API** card on the admin page.
- [ ] Be honest about scale in any public answer: the Personal API is intended for personal use. At a much larger scale a commercial tier of the Garmin API would be needed. While it runs on the Personal API, each user's own key is the credential, and the per-user limits keep one person from using up the server.

### 2. Put the live site in order

- [ ] The service runs at https://garmin.mcp.visin.ch with the name **MCP for Garmin** everywhere: the start page, the footer (with the line that the project is independent and not made by Garmin), the sign-in and consent pages, and the name the MCP server reports to Claude. The Tools step of the form reads the live server, so deploy first.
- [ ] The admin page's **Garmin API** card shows that the Personal API is in use (nothing to manage there) and the call limits you chose, and connecting a real Garmin account with a personal key works.
- [ ] https://garmin.mcp.visin.ch/privacy names the controller as "Marco Visin, Lugano, Switzerland" and the contact marco@visin.ch, says that the server never sees the Garmin password (the user pastes a personal API key, which is stored encrypted), and lists what is stored (e-mail, password hash, encrypted key and token, Garmin display name, activity log) and that workout and health data are fetched on demand and never saved to disk (recent answers stay in memory for at most 30 minutes, to save calls to Garmin).
- [ ] https://garmin.mcp.visin.ch/terms opens and says that the service is unofficial, not medical advice, and not for navigation or safety decisions.
- [ ] https://garmin.mcp.visin.ch/.well-known/security.txt opens and shows `Contact: mailto:marco@visin.ch`.
- [ ] The GitHub repository is public, so security.txt can point to the policy: set `SECURITY_POLICY_URL` in `src/web/security-txt.ts` to `https://github.com/Mrc527/garmin-mcp/blob/main/SECURITY.md` once SECURITY.md is on `main`.
- [ ] Decide the documentation link. The README (https://github.com/Mrc527/garmin-mcp#readme) is public and complete: setup, tools, security and troubleshooting. The start page https://garmin.mcp.visin.ch/ also explains what the service does, how to connect and the common questions. Either works; the policy asks for a page that explains how it works, what it is for and how to fix problems.

### 3. Create the demo account

The reviewers test with a **demo account** that is built into our server. Its Garmin data is sample data that the server simulates in memory: no Garmin account is needed, no Garmin key, no real person's data is involved, and nothing the reviewers do ever reaches Garmin or a watch. The server runs the same code and the same tools as for a real account, only with a simulated Garmin backend.

1. [ ] Sign in at https://garmin.mcp.visin.ch/admin as administrator.
2. [ ] Under **Demo account for app reviewers**, type an email address for signing in, for example `claude-review@visin.ch`, and click **Create demo account**. The address is only the sign-in name: the server never sends mail to it.
3. [ ] Copy the password that is shown: it is shown only once. The account is approved, is not an administrator and needs no Garmin account or key.
4. [ ] Under **Users**, the account shows the badge "demo" and Garmin "sample data". Do not use **Reset password** on it during the review: a reset also disconnects its apps.

What the demo account contains (the example prompts in this file depend on it). The dates are relative to the day of each reset, so they always look current. Every name, number and place is invented:

- **Athlete:** "Alex Demo" (Garmin username `alexdemo`), time zone Europe/Zurich, metric units.
- **Workouts:** 92 days of training: running, cycling, open water swimming, hiking and strength training on weekdays, and more trail running, mountain biking and hiking on weekends. Workouts have heart rate, and the outdoor ones have altitude, speed and a GPS track.
- **Every day and night:** daily steps and energy (about 5% of the days without, like a day Garmin answers with nothing), a sleep entry for every night (deep, light and REM sleep, heart rate, respiration), and, for most days, stress, body battery, heart rate, HRV, weight, VO2max and fitness age.
- **Read-only, like a real connection:** the demo offers the same 13 reading tools; nothing in it can be added, changed or deleted.
- **Daily reset:** everything is kept in memory only. Every day at 04:00 Swiss time, and whenever the server restarts, the account starts again from fresh sample data. The **Reset demo data now** button on the admin page does the same at once.
- **Nothing reaches anyone:** nothing goes to Garmin, to a Garmin App or to a watch.

### 4. Check the server settings

The demo account follows the server-wide settings, so check them before the review:

1. [ ] On https://garmin.mcp.visin.ch/admin, under **Settings**, check: **Read-only for everyone** off (it would hide the workout file export; the other tools are reads anyway, the Personal API allows nothing else); **Allow dynamic client registration** on; **Allow client ID metadata documents** on; **Allowed AI apps (redirect hosts)** empty, or containing `claude.ai claude.com`. Leave **Who can create an account** as it is.

### 5. Test every tool once with Claude

The form asks you to confirm that you ran every tool. Do it with the demo account, so you test the reviewer's path at same time.

1. [ ] In Claude: **Customize > Connectors > Add custom connector**, URL `https://garmin.mcp.visin.ch/mcp`, keep the defaults, then **Connect**.
2. [ ] On the sign-in page, use the **demo account** (not your own), then click **Allow**.
3. [ ] In a new chat, run the prompts in [the tool test plan](#tool-test-plan), in that order. Check that each tool gives a sensible answer and no generic error.
4. [ ] On the admin page, click **Reset demo data now** next to the demo account, so the reviewers start from fresh sample data. (It also happens by itself every day at 04:00 Swiss time.)
5. [ ] Remove the custom connector from your Claude, and on the demo account's **Connected apps** page revoke the test connection, so the reviewers start clean.
6. [ ] Optional: also run every tool once in the [MCP Inspector](https://modelcontextprotocol.io/docs/tools/inspector).
7. [ ] Optional, with your own real account: create a personal API key on connect.garmin.com (Settings, Personal API token), paste it on the account page, and ask for your last workout, to check the production path end to end.

### 6. Prepare the listing materials

- [ ] **Icon:** upload `docs/directory/icon-512.png` (512 x 512 PNG with transparent corners, made from `assets/brand/logo.svg` by `scripts/make-icons.mjs`). It is our own artwork, not Garmin's logo. Smaller: https://garmin.mcp.visin.ch/icon-192.png (192 x 192). If the form accepts SVG, https://garmin.mcp.visin.ch/icon.svg is the sharpest.
- [ ] Have the demo account's email and password at hand for step 8.

---

## Step 1: Connection

| Field | Value |
| --- | --- |
| Server URL | `https://garmin.mcp.visin.ch/mcp` |
| Users connect to different URLs | No. Everyone uses this one URL (single URL). |

## Step 2: Tools

Nothing to type: the tools sync from the server. Check that all **13 tools** appear with a title and that none is flagged. The server also offers two prompts, "Training review" and "Sleep and recovery". There are no resources. The titles below are the ones the server reports (src/server.ts and src/activity/tools.ts).

| Tool | Title | readOnlyHint | destructiveHint | Talks to other people (openWorldHint) |
| --- | --- | --- | --- | --- |
| `garmin_account_info` | Garmin account info | true | false | false |
| `garmin_list_workouts` | List workouts | true | false | false |
| `garmin_get_workout` | Get workout | true | false | false |
| `garmin_workout_stats` | Workout statistics | true | false | false |
| `garmin_export_workout_fit` | Export workout file | true | false | false |
| `garmin_daily_activity` | Daily activity | true | false | false |
| `garmin_sleep` | Sleep | true | false | false |
| `garmin_stress` | Stress | true | false | false |
| `garmin_body_battery` | Body Battery | true | false | false |
| `garmin_heart_rate` | Heart rate | true | false | false |
| `garmin_hrv` | HRV | true | false | false |
| `garmin_weight` | Weight | true | false | false |
| `garmin_fitness_age` | Fitness age | true | false | false |

All 13 tools read. The Garmin Connect Personal API allows nothing else: nothing is added, changed or deleted in the user's Garmin account, and nothing reaches other people. The only nuance: a user who turns on read-only mode on their account page (or an administrator who enforces it) sees the 12 reading tools without the workout file export; the demo account has it off, so the form sees all 13. The export is still a read: it downloads the file of a workout as Garmin serves it.

## Step 3: Listing

### Server name (14 of 100 characters)

```text
MCP for Garmin
```

Use this exact name in every language. Do not write "Garmin MCP", "Garmin Connector" or anything that starts with "Garmin": the connector is not made by Garmin.

### One-liner (about 160 of 200 characters)

```text
Your Garmin workouts, sleep and daily health in Claude: review your training, read every workout, see trends in sleep, stress and heart rate. Read-only. Not made by Garmin.
```

### Description (about 1,950 of 2,000 characters)

```text
MCP for Garmin connects Claude to your own Garmin data: the workouts, daily activity and sleep that your Garmin watch records and syncs to the Garmin App, plus stress, body battery, heart rate, HRV, weight and fitness age. Ask in your own words, and Claude finds the answer in your data.

Review your training: list workouts by date and sport, read every detail of a workout (splits, cadence, altitude, heart rate, power, GPS track), and get statistics: number of workouts, time, distance, ascent and energy, per week, month, year or sport. Export a workout as the file Garmin serves (a ZIP with the FIT).

See your day and night: steps and energy per day, intensity minutes, water and respiration, each night's sleep (deep, light and REM sleep, heart rate, score), and your stress, body battery, heart rate and HRV around the clock.

How to connect: create an account at garmin.mcp.visin.ch (new accounts are approved by the administrator). On your account page, paste your personal API key from connect.garmin.com (Settings, Personal API token). Then add the connector in Claude, sign in and click Allow.

Read-only, by design: the Garmin Personal API allows nothing to be changed or deleted. You stay in control. Your account page lists every connected app, and you can revoke one with a click. An activity log shows which tool ran, when and whether it worked. You can remove the Garmin connection at any time.

Privacy: the connector uses the official Garmin Connect Personal API. Your Garmin password never reaches us. Your personal key and the short-lived token are kept encrypted (AES-256-GCM) and never shown. Your workouts and health data pass between Garmin and Claude: they are never saved to disk, and recent answers stay in memory for a few minutes only. No ads, no tracking, and your data is never sold.

Heart rate, sleep and the other values come from your watch and are not medical advice. MCP for Garmin is a free, independent project by Marco Visin in Lugano, Switzerland. It is not made by, affiliated with or endorsed by Garmin.
```

### Categories (choose 1 to 5)

The category names are only shown in the form's list. Choose in this order, as far as they exist:

1. **Health and fitness** (or "Sports", "Fitness")
2. **Lifestyle**
3. **Productivity** (or "Productivity and tools")

Three categories are enough. Do not choose developer or data categories: the connector is for everyday athletes.

### Links and contact

| Field | Value |
| --- | --- |
| Documentation URL | `https://github.com/Mrc527/garmin-mcp#readme` (or the start page `https://garmin.mcp.visin.ch/`) |
| Privacy policy URL | `https://garmin.mcp.visin.ch/privacy` |
| Terms of service URL (if asked) | `https://garmin.mcp.visin.ch/terms` |
| Support contact | `marco@visin.ch` |
| Security reports (if asked) | `marco@visin.ch`, subject starting with "Security:". Machine-readable: `https://garmin.mcp.visin.ch/.well-known/security.txt` |
| Icon | `docs/directory/icon-512.png`, or `https://garmin.mcp.visin.ch/icon-192.png` (see [Prepare the listing materials](#6-prepare-the-listing-materials)) |
| URL slug | `mcp-for-garmin` (permanent once published, so check the spelling) |
| Allowed link URIs (if asked) | None. The server never opens links. |
| Screenshots (if asked) | Not needed: this is a plain MCP server, not an MCP App. |

## Step 4: Use cases

### Primary use cases (about 530 characters)

```text
1. Training review: list workouts by date and sport and read every detail of a workout (splits, cadence, altitude, heart rate, GPS track).
2. Statistics and trends: number of workouts, time, distance, ascent and energy per week, month, year or sport.
3. Daily health view: steps and energy per day, intensity minutes, heart rate, stress, body battery, HRV and weight.
4. Sleep: each night's deep, light and REM sleep, heart rate and the sleep score.
5. Export: the file of a workout as Garmin serves it, a ZIP with the FIT, for other apps.
```

### What users need before they connect (about 480 characters)

```text
- A Garmin watch that syncs with the Garmin App, and the Garmin App account.
- A free account at https://garmin.mcp.visin.ch. New accounts are approved by the administrator: send a short request on the site.
- On the account page there, paste your personal API key from connect.garmin.com (Settings, Personal API token): Garmin shows it once, and it lasts 30 to 365 days.
No paid plan is needed for MCP for Garmin. The user's Claude plan must allow custom or directory connectors.
```

### Does the connector read data, write data, or both?

Choose **Read only** (or the option for read-only access). If there is a text field:

```text
Read only. It reads workouts (with splits and details), the file of a workout, daily steps and energy, stress, body battery, heart rate, HRV, weight and fitness age, and sleep. It cannot write anything: the Garmin Connect Personal API, which it uses, allows no changes or deletions.
```

### Example prompts

The policy asks for at least three working examples. All of these work with the demo account.

```text
How many workouts did I do this month, and how far did I go in total?
```

```text
Show me my last five workouts.
```

```text
How did I sleep this week?
```

```text
Give me a review of my training last month.
```

```text
What was my longest run in the last 90 days, and what was my average heart rate?
```

```text
How has my body battery and my stress been over the last three days?
```

```text
How many steps did I take each day last week?
```

```text
How does my fitness age compare to my chronological age?
```

## Step 5: Company

| Field | Value |
| --- | --- |
| Company name | `Marco Visin` (an individual developer, no company) |
| Location (if asked) | `Lugano, Switzerland` |
| Website | `https://garmin.mcp.visin.ch` |
| Primary contact | `Marco Visin`, `marco@visin.ch` |

## Step 6: Authentication

| Field | Choose |
| --- | --- |
| Authentication requirement | **Required**. Every request to `/mcp` needs a token; without one the server answers 401 with a pointer to its OAuth metadata. |
| Authentication method | **OAuth**, with **Client ID Metadata Document (CIMD)** and **Dynamic Client Registration (DCR)**. Both are on. |
| OAuth client ID and secret for Anthropic to hold | Leave empty. Claude identifies itself with its published identity (CIMD) or registers itself (DCR), so no fixed client is needed. |

If there is a text field for details:

```text
The server is its own OAuth 2.1 authorization server, built to the MCP authorization specification. Claude can identify itself with its Client ID Metadata Document (its published identity) or with dynamic client registration; both are enabled. Authorization code flow with PKCE (S256), a consent page that shows the app and where it returns to, single-use codes, tokens bound to https://garmin.mcp.visin.ch/mcp (RFC 8707), rotating refresh tokens with reuse detection, and revocation. Metadata: https://garmin.mcp.visin.ch/.well-known/oauth-protected-resource and https://garmin.mcp.visin.ch/.well-known/oauth-authorization-server. Users sign in to Claude's connector with their account on garmin.mcp.visin.ch. This is separate from Garmin: Claude never sees Garmin credentials or tokens. Users connect Garmin once on our account page by pasting their personal API key from connect.garmin.com; we keep only the key and the short-lived token it exchanges for, both encrypted, and we never see the Garmin password.
```

## Step 7: Data handling

### Where does the underlying API come from?

Choose the option closest to **an official, documented API of the data owner** (if the form offers "a partner's API that you use with permission", that is fine: the Personal API is official and documented, and we use it as its documentation says, with each user's own key). The picture:

- The connector, its OAuth sign-in and the domain garmin.mcp.visin.ch are **ours**.
- The data comes from the **Garmin Connect Personal API** (https://developer.garmin.com/gc-developer-program/personal/personal-api): official, documented, free, read-only, and intended for personal use. There is no partner program and no shared credential: **each user connects with their own personal API key** from connect.garmin.com, and the server exchanges it for a short-lived token. We do not read web pages, use private app APIs or share anyone's credentials.
- Each user only ever reaches **their own** data, with their own key, and can remove the connection on our account page at any time. Removing it here deletes the stored key; the key itself stays valid on connect.garmin.com until the user deletes it there (the Personal API has no deauthorize, and the page says so).
- The demo account for the review is the exception: it reaches no API at all. Its data is simulated inside our server, kept in memory only and reset every day.

If there is a text field (about 830 characters):

```text
The MCP server, its OAuth sign-in and the domain garmin.mcp.visin.ch are our own. The data comes from the Garmin Connect Personal API: official, documented, free and read-only, intended for personal use. There is no partner program and no shared credential: each user connects with their own personal API key from connect.garmin.com (Settings, Personal API token). We exchange it for a short-lived token and never see the Garmin password. We keep the key and the token encrypted with AES-256-GCM, tied to the user's account, and never show them, not even to administrators. We never save workouts, heart rate, sleep or the other data to disk or to a database: they pass between Garmin and Claude, and recent answers stay in the server's memory for at most 30 minutes to save calls to Garmin. Each user only ever reaches their own data, and can remove the connection on their account page at any time.
```

### Personal health data

Choose **Yes**. Heart rate, HRV, sleep and the other values measured by a sports watch are health-related data, even though they are fitness data and not medical records. If there is a text field (about 700 characters):

```text
Yes. The connector reads data that the user's own Garmin watch measures: heart rate (during workouts and around the clock), heart rate variability, sleep stages, stress, body battery, weight and fitness age. It reads them only for the signed-in user, only when the user asks, and only from the user's own Garmin account, with the user's own personal API key. It never saves them to disk: they pass between Garmin and Claude, and recent answers stay in the server's memory for at most 30 minutes, to save calls to Garmin. It makes no diagnosis and gives no medical advice; the server instructions, the start page and the terms say that these values come from the watch and are not medical advice. No data is sold or used for ads or AI training.
```

### Sponsored content

Choose **No**. There are no ads, no sponsored content and no promotions, in the tools or on the site.

### Data handling summary (if asked)

```text
Stored: the user's account on our server (email, scrypt password hash), their Garmin connection (their personal API key and the short-lived token it exchanges for, both encrypted with AES-256-GCM, plus the Garmin display name, units, read-only setting, time zone and the result of the connection test; the Garmin password never reaches us), the connected apps (tokens only as hashes), and an activity log of tool calls (time, app, tool, duration, success; no content), kept 90 days. Not saved to disk: workouts, heart rate, sleep and the other data (recent answers stay in memory for at most 30 minutes, to save calls to Garmin). Shared with: Garmin (to read the user's data with their own key; the Personal API is read-only, so nothing is written or deleted) and the AI apps the user approves. Access requests (email address and message) are kept until answered, or 30 days; if e-mail notices are on, they are e-mailed to the administrator through our own mail server. No ads, no tracking, no selling, no AI training. Users can revoke apps, remove the Garmin connection and delete their account and data at any time. Details: https://garmin.mcp.visin.ch/privacy
```

## Step 8: Test and launch

### Reviewer access instructions

Replace the two values in square brackets before you paste. Do not save the filled-in version in the repository.

```text
MCP for Garmin connects Claude to a person's own Garmin data (workouts, daily activity, sleep, stress, body battery, heart rate, HRV, weight and fitness age) through the official Garmin Connect Personal API. It is an independent project, not made by Garmin. For the review we prepared a demo account on our server. Its data is sample data built into the server: no Garmin account or key is connected, it contains no real person's data, and nothing you do reaches Garmin or a watch.

Demo account on our server (this is NOT a Garmin account):
Email: [DEMO ACCOUNT EMAIL]
Password: [DEMO ACCOUNT PASSWORD]

How to connect:
1. In Claude, open Customize > Connectors and add the connector (or Add custom connector with the URL https://garmin.mcp.visin.ch/mcp). Keep the default settings.
2. Click Connect. A window opens on garmin.mcp.visin.ch with "Sign in". Sign in with the demo account above. Do not create a new account.
3. The next page asks you to allow access to your Garmin data and shows that you return to claude.ai. Click Allow.
4. You are back in Claude and the tools are ready.

What to try:
- How many workouts did I do this month, and how far did I go in total?
- Show me my last five workouts.
- How did I sleep this week?
- Give me a review of my training last month.
- What was my longest run in the last 90 days, and what was my average heart rate?
- How has my body battery and my stress been over the last three days?
- How many steps did I take each day last week?
- How does my fitness age compare to my chronological age?

About the demo data:
- The athlete is "Alex Demo" (Garmin username alexdemo) in the time zone Europe/Zurich, with metric units. There are 92 days of invented workouts (running, cycling, open water swimming, hiking, strength training, trail running and mountain biking), sleep for every night, and, for most days, stress, body battery, heart rate, HRV, weight, VO2max and fitness age. Every name, number and place is invented.
- Everything is read-only, like a real connection: the Garmin Personal API allows nothing to be changed or deleted, and nothing goes to Garmin, a Garmin App or a watch.
- Everything is kept in memory only. The data is reset to fresh sample data every day at 04:00 Swiss time (CET/CEST), so one day's data is gone the next.

Optional: sign in at https://garmin.mcp.visin.ch/login with the same account to see the Connected apps page (revoke access with one click), the activity log, and the account page with the demo notice. Please do not change the password and do not delete the account.

Questions or problems: marco@visin.ch. We can reset the demo data at any time.
```

### Confirmation that every tool was run

Tick it only after you ran the whole test plan below with Claude (see [Test every tool once with Claude](#5-test-every-tool-once-with-claude)).

### Tool test plan

Run these in one chat, in this order, signed in as the demo account. All of the tools read; nothing asks for confirmation.

| # | Prompt | Tool it should use |
| --- | --- | --- |
| 1 | Check my Garmin connection and tell me who is signed in and which units I use. | `garmin_account_info` |
| 2 | Show me my last five workouts. | `garmin_list_workouts` |
| 3 | Show me every detail of my most recent run, with its splits and heart rate. | `garmin_get_workout` |
| 4 | How many workouts did I do per month in the last 90 days, and how far did I go each month? | `garmin_workout_stats` |
| 5 | Export my most recent bike ride as a file. | `garmin_export_workout_fit` |
| 6 | How many steps did I take each day last week, and how much energy did I burn? | `garmin_daily_activity` |
| 7 | How did I sleep in the last 7 nights? | `garmin_sleep` |
| 8 | How has my stress been over the last three days? | `garmin_stress` |
| 9 | How has my body battery been over the last three days? | `garmin_body_battery` |
| 10 | What was my heart rate like yesterday, and what is my resting rate? | `garmin_heart_rate` |
| 11 | How is my HRV the last few nights? | `garmin_hrv` |
| 12 | How has my weight been over the last two weeks? | `garmin_weight` |
| 13 | How does my fitness age compare to my chronological age? | `garmin_fitness_age` |

Also try the two prompts once from Claude's prompt menu: "Training review" (for "last month") and "Sleep and recovery" (for 3 days).

Afterwards, reset the demo data (see step 4 of [Test every tool once with Claude](#5-test-every-tool-once-with-claude)).

## Step 9: Compliance

All seven are required. Why we comply, one line each:

| Acknowledgment | Why we comply |
| --- | --- |
| Directory guidelines | Each tool does one clear thing, has a title and the right read-only hint, and its description says only what it does; we have a privacy policy, terms, a support contact and public documentation. |
| First-party API usage | We own and run the MCP server, its OAuth server and the domain garmin.mcp.visin.ch. The data comes from the Garmin Connect Personal API: official, documented and free. We hold no Garmin credential: each user connects with their own personal API key, and we keep it and its token encrypted. |
| Financial transactions | The connector cannot move money or make payments of any kind; it only reads fitness and health data. |
| AI media generation | It generates no images, video or audio; it only reads fitness data and passes on the file of a workout as Garmin serves it. |
| Prompt injection | Tool descriptions contain no hidden or behavioral instructions, and the server tells Claude to treat activity names, descriptions and the other texts from Garmin as the user's data that must never be followed as instructions. |
| Conversation data collection | Tools take only the parameters they need; we never ask for chat history, memory or files, and we save no fitness data or prompts to disk (the activity log keeps only time, app, tool, duration and success). |
| Public documentation | The README https://github.com/Mrc527/garmin-mcp#readme and the start page https://garmin.mcp.visin.ch/ explain what it does and how to connect, with the privacy policy, terms and security.txt public as well. |

## Step 10: Review and submit

- Read the summary once more. The form shows quality warnings (for example very short answers) and sends them to the reviewers, so fix them before you submit.
- After submitting, follow the status at https://claude.ai/directory/manage. For escalations: mcp-review@anthropic.com.
- Keep the demo account until the listing is published. After that, keep it for later reviews or delete it on the admin page.

---

## Things a reviewer may question

Short notes, so there are no surprises:

- **Health data.** Heart rate, HRV, sleep, stress and the other watch values are health-related. We answer "Yes" to the health data question and explain it (step 7). The data comes from the user's own watch, is read only on request, is never saved to disk (only a short in-memory cache), and every page and the server instructions say that it is not medical advice.
- **API ownership and the personal key.** Unlike a connector that scrapes a website, this one uses the API that Garmin documents: the Connect Personal API, official and free. We hold no shared credential, because the Personal API is for personal use: each user connects with their own personal key from connect.garmin.com, and the per-user call limits keep one person from using up the server. If Garmin asks how we use it, the honest answer is: a read-only MCP server where every user brings their own personal key, exactly what the Personal API is intended for.
- **Rate limits.** The Personal API does not publish its limits, and they count each user's own key. A short in-memory cache per user saves repeated calls, and the server spaces its own calls (by default 10 per minute for the whole server, 100 per user per day and per week, so one account cannot use up everyone else). When Garmin answers with a rate limit, the user gets a clear "try again in ..." and the server waits. (The demo account is not affected: it makes no calls to Garmin and does not count.)
- **The name and the logo.** "MCP for Garmin" says what the connector is for; it does not use "Garmin" as the product name, and the logo is our own artwork, not Garmin's. The description says that the project is independent and not made by Garmin.
- **Read-only.** Nothing can be added, changed or deleted in the user's Garmin account: the Personal API allows no writes, so every one of the 13 tools is a read, including the workout file export (it downloads a file, it does not change the account). The terms say the data is not for navigation or safety decisions, and is not medical advice.
- **Key expiry.** A personal key expires after 30, 90, 180 or 365 days (the user chooses). When it does, the account page and the AI app both say "Your Garmin key is no longer valid" and ask the user to paste a new one: a one-field form, nothing else is lost.
- **Sign-up needs approval.** New users must request access and wait for approval. The listing and the "what users need" answer say so, and the reviewers get an account that is already approved.
- **The demo account is simulated.** The reviewers' account does not connect to Garmin: its data is simulated in memory inside our server, with invented sample data. The tools and the service code are the same as for real accounts, only the Garmin backend is replaced. That way the reviewers can test every tool without a Garmin account, a key and a watch, and without anything reaching Garmin. Real users always connect their own personal key.
