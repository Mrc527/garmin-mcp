/** English texts: home (the start page for people who are not signed in). Keys start with "home.". */
export default {
  // Page
  "home.title": "Your Garmin data in your AI assistant",
  "home.description": "Connect Claude, ChatGPT and other AI apps to your Garmin account. Ask about your activities, sleep, recovery and daily health.",

  // Buttons (hero and the end of the page)
  "home.signIn": "Sign in",
  "home.requestAccess": "Request access",
  "home.createAccount": "Create an account",

  // Hero
  "home.hero.title": "Your Garmin training, inside your AI assistant.",
  "home.hero.lead": "Ask about your activities, training load, sleep, recovery and daily steps in the AI apps you already use. Connect once, then just ask.",
  "home.hero.worksWith": "Works with Claude, ChatGPT, Gemini, Codex, Cursor, VS Code and other AI apps",

  // Video (only shown when a video exists; there is none yet)
  "home.video.title": "See it in action",
  "home.video.text": "A short video about what MCP for Garmin can do and how to set it up.",
  "home.video.inEnglish": "This video is in English.",
  "home.video.unsupported": "Your browser cannot play this video. <a href=\"{url}\">Download it</a> instead.",

  // What you can do
  "home.features.title": "What you can do",
  "home.features.lead": "Ask in your own words, and your AI app finds the answer in your Garmin data.",
  "home.workouts.name": "Activities",
  "home.workouts.text": "Find and read your activities with time, distance, pace, heart rate, ascent and laps. Look at the heart rate or altitude along the way, and download an activity as a file.",
  "home.health.name": "Sleep, heart rate and recovery",
  "home.health.text": "See how long and how well you slept, your stress and recovery during the day, your heart rate around the clock, and your HRV and body battery.",
  "home.daily.name": "Daily activity",
  "home.daily.text": "See your steps and distance each day, the calories you burned, your weight, and your current VO2max and fitness age.",
  "home.stats.title": "Training load at a glance",
  "home.stats.text": "Time, distance, ascent and energy per week, month, year or sport, your longest and farthest activities, and the recovery time your watch suggested, in metric or imperial units.",
  "home.anyApp.title": "Works with any AI app",
  "home.anyApp.text": "Built on the Model Context Protocol (MCP), the open standard that AI apps use to connect to tools and data. Any app that supports it can connect, and one account works with all of them.",
  "home.control.title": "You stay in control",
  "home.control.text": "See every connected app and revoke its access with one click. Follow each request in the live activity log, and see in your account settings which AI apps may use your data.",
  "home.features.note": "Heart rate, sleep and recovery values come from your watch. They are not medical advice.",

  // Try asking
  "home.examples.title": "Try asking",
  "home.examples.lead": "A few ideas to get you started. Your AI app picks the right tools by itself.",
  "home.examples.month": "How much did I train this month compared to last month?",
  "home.examples.sleep": "How did I sleep this week, and how is my recovery?",
  "home.examples.longest": "What was my longest bike ride this year?",
  "home.examples.steps": "How many steps did I take each day last week?",
  "home.examples.vo2max": "How has my VO2max changed over the last three months?",
  "home.examples.calories": "How many calories did I burn each day this week?",

  // How it works
  "home.how.title": "How it works",
  "home.how.lead": "Setup takes a few minutes, and you only do it once.",
  "home.how.step1.titleRequest": "Request access",
  "home.how.step1.titleCreate": "Create an account",
  "home.how.step1.titleClosed": "Get an account",
  "home.how.step1.request": "Send a short request. Once the administrator approves it, you can sign in.",
  "home.how.step1.open": "Sign up on this server with your email address and a new password. This is not your Garmin account.",
  "home.how.step1.invite": "Sign up with your email address and the invite code you got from the administrator.",
  "home.how.step1.closed": "Sign-up is closed on this server. Ask the administrator for an account.",
  "home.how.step2.title": "Connect your Garmin account",
  "home.how.step2.connect": "Create a personal API key on connect.garmin.com (Settings, Personal API token) and paste it on your account page. Your Garmin password never comes to this server.",
  "home.how.step3.title": "Connect your AI app",
  "home.how.step3.text": "Add this server to your AI app, then sign in and approve access when the app asks. Your account page has one-click links and step-by-step help for the common apps.",
  "home.how.address": "The address of this server for your AI app:",
  "home.how.copy": "Copy",

  // Privacy and security
  "home.privacy.title": "Privacy and security",
  "home.privacy.lead": "Built so that your Garmin account stays yours and you can see what happens.",
  "home.privacy.noPassword.title": "Your Garmin password stays with Garmin",
  "home.privacy.noPassword.text": "You create a personal API key on connect.garmin.com, and this server exchanges it for short-lived access tokens. It never sees your Garmin password. Remove the key from your account page at any time.",
  "home.privacy.encrypted.title": "Stored encrypted",
  "home.privacy.encrypted.text": "Your personal API key is encrypted with AES-256-GCM before it is stored, and only this server can read it back.",
  "home.privacy.passThrough.title": "Your training data is not kept here",
  "home.privacy.passThrough.text": "Your activities, sleep and other health data pass between Garmin and your AI app and are not stored on this server. The activity log keeps only which app used which tool, when, how long it took and whether it worked.",
  "home.privacy.readOnly.title": "Read-only by design",
  "home.privacy.readOnly.text": "The Garmin personal API only allows reading. Your AI app can look at your data, but it cannot change or delete anything in your Garmin account.",
  "home.privacy.approve.title": "You approve every app",
  "home.privacy.approve.text": "Each AI app must be approved by you before it can connect, and you can revoke its access at any time.",
  "home.privacy.more": "The details are in the <a href=\"/privacy\">privacy policy</a> and the <a href=\"/terms\">terms of use</a>.",

  // Questions and answers
  "home.faq.title": "Questions and answers",
  "home.faq.official.q": "Is this an official Garmin service?",
  "home.faq.official.a": "No. MCP for Garmin is an independent open-source project. It uses the official Garmin Cloud personal API, but it is not made by, affiliated with, or endorsed by Garmin.",
  "home.faq.sync.q": "Why is my latest activity missing?",
  "home.faq.sync.a": "Your AI app sees what is in your Garmin account. Sync your watch with the Garmin App first: new activities, sleep and daily activity appear after the sync.",
  "home.faq.watches.q": "Which watches work?",
  "home.faq.watches.a": "Watches that sync with the Garmin App. What you can ask depends on what your watch records: for example, sleep, recovery and heart rate around the clock need a watch that measures them.",
  "home.faq.garminPassword.q": "Does this site see my Garmin password?",
  "home.faq.garminPassword.a": "No. You create a personal API key on connect.garmin.com and paste it on your account page. The key is stored encrypted, and you can remove it from this server at any time (it only stops working at Garmin if you delete it there).",
  "home.faq.keyExpiry.q": "Does my key expire?",
  "home.faq.keyExpiry.a": "Yes. Garmin personal API keys expire after 30, 90, 180 or 365 days. When yours does, this server tells your AI apps, and you paste a new key on your account page.",
  "home.faq.changes.q": "Can the AI app change anything in my Garmin account?",
  "home.faq.changes.a": "No. The personal API only allows reading: your AI app can look at your activities, sleep and health data, but it cannot change or delete anything. Manage your data in the Garmin App.",
  "home.faq.medical.q": "Is this medical advice?",
  "home.faq.medical.a": "No. Heart rate, sleep, recovery and other values come from your watch, and your AI app explains them in its own words. They are not medical advice. Ask a doctor about your health.",
  "home.faq.data.q": "What does this site store about me?",
  "home.faq.data.a": "Only what it needs to work: your email address, a hash of your password, your Garmin username, your encrypted personal API key, and a log of which tools were used and when. Your activities and health data are fetched from Garmin when your AI app asks, and are not stored. The details are in the <a href=\"/privacy\">privacy policy</a>.",
  "home.faq.data.aAnalytics": "Apart from visit statistics of its website pages (see the privacy policy), only what it needs to work: your email address, a hash of your password, your Garmin username, your encrypted personal API key, and a log of which tools were used and when. Your activities and health data are fetched from Garmin when your AI app asks, and are not stored. The details are in the <a href=\"/privacy\">privacy policy</a>.",
  "home.faq.data.aAnalyticsMcp": "Apart from statistics about visits to its website pages and about use through AI apps (see the privacy policy), only what it needs to work: your email address, a hash of your password, your Garmin username, your encrypted personal API key, and a log of which tools were used and when. Your activities and health data are fetched from Garmin when your AI app asks, and are not stored. The details are in the <a href=\"/privacy\">privacy policy</a>.",
  "home.faq.apps.q": "Which AI apps work?",
  "home.faq.apps.a": "Any app that can connect to a remote MCP server with sign-in (OAuth), for example Claude, ChatGPT, Gemini, Codex, Cursor, VS Code, Le Chat and Perplexity. Some apps offer custom connectors only on certain plans, in certain countries or behind a developer setting. Your account page has step-by-step help for each app.",
  "home.faq.operator.q": "Who runs this server?",
  "home.faq.operator.a": "This server is run by its administrator, who decides who can get an account. Your Garmin data passes through the server, so use one run by someone you trust. The code is open source, so anyone can check what it does.",

  // End of the page
  "home.cta.title": "Bring your Garmin data to your AI assistant",
  "home.cta.request": "Send a request today. Once it is approved, you can connect your first AI app in a few minutes.",
  "home.cta.open": "Create your account and connect your first AI app in a few minutes.",
  "home.cta.invite": "Have an invite code? Create your account and connect your first AI app in a few minutes.",
  "home.cta.closed": "Sign in with your account to connect your AI app.",
};
