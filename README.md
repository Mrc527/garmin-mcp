# MCP for Garmin

**MCP for Garmin** is an [MCP](https://modelcontextprotocol.io) server that lets **any AI app** (Claude, ChatGPT, Codex, VS Code, Cursor and others) read your **Garmin** data: workouts, daily steps and energy, sleep, stress, body battery, heart rate, HRV, weight and fitness age. Ask in your own words: "How far did I run this month?", "How did I sleep this week?", "Compare my last two trail runs", "How is my body battery?". The Garmin [Personal API](https://developer.garmin.com/gc-developer-program/personal/personal-api) is read-only, so the AI app can read, but it cannot add, change or delete anything in your Garmin account.

You can use the hosted service at [garmin.mcp.visin.ch](https://garmin.mcp.visin.ch) (MCP address `https://garmin.mcp.visin.ch/mcp`) or run your own copy. All MCP servers by the same author are listed at [mcp.visin.ch](https://mcp.visin.ch). The command, the npm package and the Docker image are called `garmin-mcp`.

> **Independent project.** MCP for Garmin is an independent open-source project by Marco Visin. It uses the official Garmin Connect Personal API, but it is not made by, affiliated with, or endorsed by Garmin. Garmin is a registered trademark of Garmin Oy. The logo is our own artwork, not Garmin's.
>
> You connect your Garmin account with a personal API key that you create on connect.garmin.com (Settings, Personal API token). This server keeps the key encrypted and exchanges it for a short-lived token. It never sees your Garmin password.
>
> **Not medical advice.** Heart rate, sleep, stress and the other values come from your watch. They are not medical advice, and the AI app can make mistakes when it reads them.

This repository replaces an older prototype of the same name (a Next.js app on Vercel at `garmin-mcp.vercel.app`). Nothing of it is kept, and that Vercel deployment can be removed (see [Deploy from main](#deploy-with-github-actions-cicd), step 6).

There are two ways to run it:

| | Web service (multi-user) | Local (single user) |
| --- | --- | --- |
| For | AI apps that connect to remote MCP servers (Claude, ChatGPT, Codex, VS Code, ...), shared by many people | Claude Desktop, Claude Code, Cursor, VS Code and other local MCP clients |
| Start with | `garmin-mcp --web` (or Docker) | `garmin-mcp` (stdio) |
| Garmin credential | None: each user pastes their own personal API key on the account page | Your own personal API key, in the server environment |
| Connection to Garmin | The server exchanges the key for a 24-hour token, keeps both encrypted; the Garmin password never reaches it | The same, from `GARMIN_PERSONAL_API_KEY`; `garmin-mcp --login` saves the token to a file |
| AI app sign-in | OAuth: each user creates an account and connects their AI app | None (stdio), or a bearer token (`--http`) |
| Settings | Web pages for users, plus an admin page | Environment variables |

What the AI can do (every tool reads; the Personal API allows nothing else):

| Area | What the AI can do |
| --- | --- |
| Workouts | List workouts by date, sport or text, read every detail of a workout (splits, cadence, altitude, temperature, SpO2, sport-specific values, attached workouts), and its figures (distance, pace, heart rate, energy, training effect, VO2max when the watch has them) |
| Statistics | Number of workouts, total time, distance, ascent, energy, average heart rate, longest and farthest workout, per week, month, year or sport |
| Files | Export the file of a workout (a ZIP archive with the FIT, at most 20 MB) |
| Daily activity | Steps and energy per day, intensity minutes, heart rate, stress, body battery, water, respiration, SpO2, and, asked for, VO2max (at most 365 days per call) |
| Sleep | Each night's sleep (deep, light and REM sleep, heart rate, respiration, score) and naps (at most 92 days per call) |
| Health | Stress, body battery, heart rate, HRV and weight per day; fitness age for one day |

## Contents

- [Web service for AI apps (multi-user)](#web-service-for-ai-apps-multi-user)
  - [Deploy](#deploy)
  - [Garmin Personal API setup](#garmin-personal-api-setup)
  - [Call limits](#call-limits)
  - [Deploy with GitHub Actions (CI/CD)](#deploy-with-github-actions-cicd)
  - [Connect an AI app](#connect-an-ai-app)
  - [Start page, languages and logo](#start-page-languages-and-logo)
  - [Admin page](#admin-page)
  - [Demo account](#demo-account)
  - [Web service configuration](#web-service-configuration)
  - [How sign-in to this server works (OAuth)](#how-sign-in-to-this-server-works-oauth)
- [How the Garmin connection works and what is stored](#how-the-garmin-connection-works-and-what-is-stored)
- [Local mode (single user)](#local-mode-single-user)
- [Client setup (local mode)](#client-setup-local-mode)
- [Configuration reference (local mode)](#configuration-reference-local-mode)
- [Tools](#tools)
- [Security](#security)
- [Troubleshooting](#troubleshooting)
- [Development](#development)

## Web service for AI apps (multi-user)

In web mode the server is a small website plus an MCP endpoint:

- People **create an account** on the website. On the account page they paste their **personal API key** from connect.garmin.com (Settings, Personal API token). Garmin shows the key once when it is created, and it expires after 30, 90, 180 or 365 days. The server checks the key, exchanges it for a bearer token, reads the Garmin profile, and sends one test request that counts the activities of the 30 days before. The key and the token are then stored encrypted; the Garmin password never reaches the server. They also choose the units (metric or imperial) and their time zone (it decides what "today" and "this week" are), and can turn on read-only mode (the Personal API is read-only anyway).
- Once connected, the account page shows the Garmin profile, the key (masked), when the connection was made and the number of activities from that test request ("100+" means more than 100), or why it failed. (Showing the page never calls Garmin: it shows what was saved when the connection was made.) Units, time zone and read-only can be changed there at any time, without any call to Garmin. When Garmin stops accepting the stored key (it expired, or the user revoked it on connect.garmin.com), the page says that, and **Connect Garmin again** asks for a new key. **Remove** deletes the stored key from this server. The Personal API has no deauthorize: the key keeps working on connect.garmin.com until the user deletes it there, and the page says so.
- They add **one URL** (`https://your-server/mcp`) to their AI app (in Claude a **custom connector**). The app opens a sign-in window, they sign in to your server and click **Allow**. From then on the app works with *their* Garmin data.
- An **admin page** controls who can sign up (request access with approval, invite codes, open, closed), read-only mode for everyone, which AI apps may connect, token lifetimes, users and connected apps, and shows the Garmin card: the Personal API needs no shared credential (each user connects with their own key, there is nothing to manage there), the Garmin servers the users' requests go to, and the call limits in use. Its **usage statistics** page shows how the service is used, from the activity log.

### Deploy

Claude connects from Anthropic's cloud, so the server must be reachable on the internet over **HTTPS on port 443** with a normal certificate and a public IPv4 address.

The server itself needs no Garmin credentials: each user connects with their own personal API key, and the demo accounts below need none at all.

**Docker Compose with automatic HTTPS (recommended).** Point a DNS name at your machine, open ports 80 and 443, then:

```bash
git clone https://github.com/Mrc527/garmin-mcp.git
cd garmin-mcp/deploy
cp .env.example .env        # set DOMAIN, ADMIN_EMAIL and ADMIN_PASSWORD
docker compose up -d
```

[Caddy](https://caddyserver.com) obtains the certificate. Open `https://DOMAIN`, sign in with the admin account, and you are done. Data (the SQLite database and the encryption key) lives in the `data` volume: **back it up**.

**Without Docker** (Node.js 22.13 or newer):

```bash
npm install && npm run build
PUBLIC_URL=https://garmin-mcp.example.com TRUST_PROXY=1 DATA_DIR=/var/lib/garmin-mcp \
  node dist/index.js --web --port 3000
```

`--web` cannot be combined with `--check`, `--http` or `--stdio`. Put it behind an HTTPS reverse proxy (see [deploy/nginx.conf.example](deploy/nginx.conf.example)): forward everything to port 3000, keep the `Host` header (the server answers only for the host name of `PUBLIC_URL`, see [Security](#security)), allow at least 300 seconds read timeout, and do not strip the `WWW-Authenticate` header. If you use Cloudflare, do not enable "Block AI bots" or "Bot Fight Mode" for this host: Claude's requests (User-Agent `Claude-User`, from `160.79.104.0/21` and `153.61.208.0/20`) would be blocked.

The server needs outbound HTTPS to:

- Garmin: `personal.connectapi.garmin.com` (the bearer token and all the data come from this one host; accounts registered in China use the `.cn` host of the same service).
- The hosts of the AI apps' client metadata documents. When an app connects with a `client_id` URL, the server fetches that document, for example from `claude.ai` or `chatgpt.com`. If the fetch fails, built-in copies of Claude's and ChatGPT's documents are used; other apps that sign in this way cannot connect without it.
- Its own `PUBLIC_URL`, for **Check public setup** on the admin page.
- Your SMTP server, only if you want e-mails about access requests and welcome e-mails to approved people.

It needs no other outbound access. Garmin never reaches the server: the Personal API is pull-only, and this server only calls it, while a tool runs, for the user who asked, and once when a user connects Garmin (the test request), never just to show a web page.

If no administrator is configured (both `ADMIN_EMAIL` and `ADMIN_PASSWORD`), the first person who signs up becomes the administrator. After that, the server works by approval: other people can **request access** (with an optional message), and an administrator approves or rejects each request on the admin page. You can switch to invite codes only, open sign-up or closed sign-up there.

### Garmin Personal API setup

The server talks to Garmin through the official **Garmin Connect [Personal API](https://developer.garmin.com/gc-developer-program/personal/personal-api)**: the same API the Garmin App and the personal sites use, read-only, and free. There is no partner program and no API Zone to apply to.

Each user connects with **their own personal API key**, created on their own account:

1. **The user creates the key** on [connect.garmin.com](https://connect.garmin.com): Settings, Personal API token. Garmin shows the key once, and it expires after 30, 90, 180 or 365 days (the user chooses the lifetime).
2. **The user pastes the key** on the account page of this server (web mode) or puts it in the environment (local mode, `GARMIN_PERSONAL_API_KEY`).
3. **The server exchanges the key** for a bearer token (one request to `personal.connectapi.garmin.com`) and calls the API with that token. The token is a plain JWT, valid about 24 hours, with no refresh token and no sign-in page: the key is the credential, and this server never sees the Garmin password.

The operator of a server needs **no Garmin credentials at all**: no partner app, no client id or client secret, no subscription key, no redirect URI to register. The only optional operator setting is `GARMIN_API_URL`, which points the server at another host for tests against a mock (see [Call limits](#call-limits) and [Web service configuration](#web-service-configuration)).

Two honest notes:

- The Personal API is **for personal use**: one key serves one person. A key that serves many people is against Garmin's terms. That is why the web service asks every user for their own key, and the [call limits](#call-limits) keep one user from using up the server.
- For a public hosted service at a larger scale, the server would need a commercial tier of the Garmin API. The hosted service at garmin.mcp.visin.ch runs on the Personal API with each user's own key.

Check the result on the admin page: the **Garmin API** card says that the Personal API is in use and there is nothing to manage, shows the Garmin servers, and shows the call limits in use. Then connect your own Garmin account on the account page.

This server never polls Garmin. It only calls the API while a tool runs (for the user who asked) and once when a user connects Garmin (the test request). To save calls, it keeps recent answers of each real account in memory for a few minutes (see [How the Garmin connection works](#how-the-garmin-connection-works-and-what-is-stored)).

### Call limits

The Personal API does not publish its limits, and its limits count the **key**, so each user's key gets its own share. The server therefore counts its own requests to Garmin, per process and per user, and stays under its own limits before Garmin refuses anything. One limiter for the whole process counts every data request, retries included. The key exchange (once a day per user) does not count, and demo accounts never count. In the web service the counts per user are kept in the database, so a restart does not reset them.

| Variable | Default | What it limits |
| --- | --- | --- |
| `GARMIN_CALLS_PER_MINUTE` | `10` (a safe value; the API does not publish a number) | Requests of the whole server in any 60 seconds. A request without a free slot waits for one, up to 45 seconds. When the wait would be longer, the AI app gets "Garmin's call limit for this service is reached. Try again in 50 seconds." at once. |
| `GARMIN_CALLS_PER_USER_PER_DAY` | `100` in the web service, no limit in local mode | Requests of one user per day (UTC). When they are used up, the AI app gets "You reached this service's daily limit of 100 Garmin requests for your account. Try again tomorrow." The test request of **Connect Garmin** counts too. |
| `GARMIN_CALLS_PER_USER_PER_WEEK` | `100` in the web service, no limit in local mode | Requests of one user in any 7 days, so one person cannot use up the server. When they are used up, the AI app gets "You reached this service's limit of 100 Garmin requests per week for your account. Try again in 2 days." |

`0` turns a limit off; an empty value means the default (the Docker Compose files pass all three, empty unless you set them in `.env`). A value that is not a whole number stops the start. Once you have seen how Garmin behaves on a key, adjust them to fit, or set them to 0. With the deploy pipeline, the three values come from the workflow: repository variables of the same name (Settings > Secrets and variables > Actions > Variables), when they are set; otherwise the values in `.env` on the server are kept. Each deploy writes the values to `.env` on the server. The admin page shows the limits in use. In local mode the limits count the requests of one process: two AI apps that each start the server have a limit each, but they share one key at Garmin.

Three more rules keep one question from spending many calls or running too long:

- When Garmin itself answers with a rate limit (HTTP 429, or 403 with a rate-limit text or a `Retry-After` header), the server sends no request of that key until the wait is over (60 seconds when Garmin names none): the call that met the limit gets "Garmin's rate limit for this key is reached (HTTP ...). Try again in ...", and every further call of the key gets "Garmin's call limit for this service is reached. Try again in ...". Other keys go on. In the web service the stops are kept in the database, so a restart does not end them.
- One tool call waits for free slots at most 45 seconds in all, so it ends before an AI app gives up on it (most wait 60 seconds).
- A workout statistics call sends at most `GARMIN_CALLS_PER_MINUTE` search requests (40 when it is 0; each request reads 100 activities), so it counts at most the newest 1000 activities of the range. When a call stops early, the answer says how far back it read and how to ask for the older part. When a limit that ends within two minutes stops it, the answer keeps what was read and gives the limit's own message. A daily or weekly limit is an error, as it is.

### Deploy with GitHub Actions (CI/CD)

The workflow [.github/workflows/ci.yml](.github/workflows/ci.yml) tests every pull request and deploys every push to `main` to your own server: over SSH (the default), or, for a server GitHub cannot reach, by the server itself ([pull mode](#pull-mode-a-server-github-cannot-reach)). The default server is `node1.tail79305a.ts.net`, and the hosted service runs there as `garmin.mcp.visin.ch`, next to MCP for PADI and MCP for iCloud.

What happens on a push to `main`:

1. **Test**: type check, build, unit tests and integration tests on Node.js 22 and 24. The integration tests run against an in-process mock of the Garmin Personal API (token service and data endpoints, `GARMIN_MCP_IT=1`), so CI needs no Garmin account and no keys, and never talks to Garmin.
2. **Image**: build the Docker image for `linux/amd64` and `linux/arm64` (so it runs on Intel/AMD and on ARM servers such as Oracle Cloud Ampere), start each one and check that it works (health check, sign-in page, OAuth discovery, MCP endpoint). Then publish it to `ghcr.io/mrc527/garmin-mcp` with the tags `sha-<commit>` and `latest`.
3. **Deploy** (SSH mode): connect to the server over SSH (the server's host key is pinned), copy [deploy/server](deploy/server) to it and run `deploy.sh`, which:
    - pulls the new image by its digest. It uses the job's own token, which can read this repository and its packages and expires when the job ends. The login is kept in a temporary folder and deleted right after.
    - writes the call limits to `.env`, when the pipeline sends values for them,
    - saves a copy of the database inside the data volume (`/data/backups`, the newest 10 are kept),
    - restarts the service with the new image and waits for its health check,
    - switches back to the last healthy version by itself if the new one does not become healthy.
4. **Public check**: wait until `https://DOMAIN/healthz` answers from the internet, and check that the OAuth metadata there belongs to this service.

In pull mode step 3 runs on the server instead: a systemd timer runs [deploy/server/pull-deploy.sh](deploy/server/pull-deploy.sh) every minute. When `ghcr.io/mrc527/garmin-mcp:latest` has a new digest, it installs the deploy files from that image and runs the same `deploy.sh`, without anything from GitHub: `.env` on the server keeps all its values except `GARMIN_MCP_IMAGE`. The workflow waits up to 10 minutes until `https://GARMIN_DOMAIN/healthz` reports the commit (`revision`) and the run that built the image (`build`), checks that it keeps reporting them for a minute (the server switches back to the previous version when the new one fails), then runs step 4.

Pull requests only run steps 1 and 2, and nothing is published. Deploys never run at the same time.

#### One-time setup

**Shortcut for Ubuntu servers:** [deploy/server/setup-server.sh](deploy/server/setup-server.sh) does steps 1 to 3 and prepares the secrets for step 5. Copy it to the server (for example paste it into `nano setup-server.sh`), run `sudo bash setup-server.sh` and answer its questions: the host names, how your reverse proxy reaches the service, and the administrator account. It writes the two GitHub secrets to a file only root can read and prints what to do next. You still need step 4 (DNS, and the reverse proxy unless you use Traefik) and to add the secrets in GitHub. The steps below explain what it does.

**Sharing a server with MCP for PADI and MCP for iCloud.** The services can run on the same machine (they do on `node1.tail79305a.ts.net`). They share the `deploy` user, but each has its own folder (`~/garmin-mcp`), its own SSH key for GitHub and its own host name. With Traefik in Docker (as on `node1.tail79305a.ts.net`) none of them needs a port on the machine: Traefik reaches each one over a shared Docker network, and `setup-server.sh` suggests the network, entrypoint and certificate resolver of a container Traefik already routes (for example MCP for PADI). Only a proxy installed on the machine itself (nginx, Caddy) needs a local port per service. `setup-server.sh` asks which case you have and writes the matching `compose.override.yml`.

**1. Prepare the server.** Install Docker Engine with the Compose plugin ([instructions](https://docs.docker.com/engine/install/)). Then create a user that is only used for deploys (works on Ubuntu and Oracle Linux; skip this if the user exists already, for example from MCP for PADI):

```bash
sudo useradd -m -s /bin/bash deploy
sudo usermod -aG docker deploy
```

Members of the `docker` group control Docker, so they are as powerful as root on that machine. Keep this user for deploys only.

**2. Create an SSH key for GitHub** on your computer (without a passphrase):

```bash
ssh-keygen -t ed25519 -N "" -C "github-deploy garmin-mcp" -f garmin-mcp-deploy
cat garmin-mcp-deploy.pub
```

On the server, add that public key for the deploy user, with the word `restrict` in front of it (it turns off port forwarding and terminals for this key; the deploy does not need them). Paste your own key in place of `ssh-ed25519 AAAA...`:

```bash
sudo -u deploy sh -c 'mkdir -p -m 700 ~/.ssh && touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys'
echo 'restrict ssh-ed25519 AAAA... github-deploy garmin-mcp' | sudo -u deploy tee -a /home/deploy/.ssh/authorized_keys
```

**3. Create the settings file on the server** (with `nano`, `vi` or any editor):

```bash
sudo -u deploy mkdir -p /home/deploy/garmin-mcp
sudo -u deploy nano /home/deploy/garmin-mcp/.env
sudo chmod 600 /home/deploy/garmin-mcp/.env
```

Start with this, using your own values:

```bash
DOMAIN=garmin.mcp.visin.ch
ADMIN_EMAIL=you@example.com
ADMIN_PASSWORD='a long password'
```

Set both `ADMIN_EMAIL` and `ADMIN_PASSWORD`: the service is online as soon as the first deploy finishes, and without them the first person who signs up becomes the administrator. Put values that contain a `$` in single quotes. All other options (`MASTER_KEY`, `TRUST_PROXY`, `SMTP_URL`, the [call limits](#call-limits), ...) are explained in [deploy/server/.env.example](deploy/server/.env.example); each deploy copies that file next to `.env` and only changes the `GARMIN_MCP_IMAGE` line of `.env` (and the call limits, when the pipeline sends values for them). `DOMAIN` needs a DNS record pointing to the server, and Claude needs `https://DOMAIN` on port 443 with a valid certificate.

**4. Point your reverse proxy at the service.** Give it its own host name (for example `garmin.mcp.visin.ch`, a DNS record for the same server). `compose.yml` publishes no port on the server: how the proxy reaches the service goes in a `compose.override.yml` next to `compose.yml` on the server. Docker Compose loads it by itself, and the pipeline never touches it. `setup-server.sh` writes it for you; these are the cases:

- **A proxy that runs in Docker** (Traefik, Nginx Proxy Manager, ...): no port is needed. Put both on the same Docker network and forward to `http://garmin-mcp:3000` (inside the Docker network the port is always 3000):

  ```yaml
  services:
    garmin-mcp:
      networks: [default, proxy]
  networks:
    proxy:
      external: true
      name: your-proxy-network
  ```

  **Traefik** with the Docker provider also needs labels. Use the entrypoint and certificate resolver names of your Traefik (`docker inspect` another routed container, such as MCP for PADI, to see them). One router per host name, so each name gets its own certificate (with all names in one router, Traefik asks for one certificate, and one name without DNS blocks them all). Keep only the routers for the names you use:

  ```yaml
  services:
    garmin-mcp:
      networks: [default, proxy]
      labels:
        - traefik.enable=true
        - traefik.docker.network=your-proxy-network
        - traefik.http.services.garmin-mcp.loadbalancer.server.port=3000
        # The main address (DOMAIN)
        - traefik.http.routers.garmin-mcp.rule=Host(`garmin.mcp.visin.ch`)
        - traefik.http.routers.garmin-mcp.entrypoints=websecure
        - traefik.http.routers.garmin-mcp.tls.certresolver=myresolver
        - traefik.http.routers.garmin-mcp.service=garmin-mcp
        # An older address (ALIAS_DOMAINS)
        - traefik.http.routers.garmin-mcp-old.rule=Host(`old-garmin-mcp.example.com`)
        - traefik.http.routers.garmin-mcp-old.entrypoints=websecure
        - traefik.http.routers.garmin-mcp-old.tls.certresolver=myresolver
        - traefik.http.routers.garmin-mcp-old.service=garmin-mcp
        # The hub page (HUB_DOMAIN)
        - traefik.http.routers.garmin-mcp-hub.rule=Host(`mcp.example.com`)
        - traefik.http.routers.garmin-mcp-hub.entrypoints=websecure
        - traefik.http.routers.garmin-mcp-hub.tls.certresolver=myresolver
        - traefik.http.routers.garmin-mcp-hub.service=garmin-mcp
  networks:
    proxy:
      external: true
      name: your-proxy-network
  ```

  After creating or changing the file, run `docker compose up -d` in that folder as the deploy user.

- **A proxy installed on the server** (nginx, Caddy): publish a local port with this `compose.override.yml`, and set `HOST_PORT` in `.env` (3000 by default; each service on the machine needs its own):

  ```yaml
  services:
    garmin-mcp:
      ports:
        - "${BIND_ADDRESS:-127.0.0.1}:${HOST_PORT:-3000}:3000"
  ```

  Then point the proxy at `127.0.0.1:HOST_PORT`: for nginx see [deploy/nginx.conf.example](deploy/nginx.conf.example); for Caddy:

  ```
  # Other addresses (ALIAS_DOMAINS) and the hub (HUB_DOMAIN) go here too, and in the certificate:
  garmin.mcp.visin.ch, old-garmin-mcp.example.com, mcp.example.com {
      reverse_proxy 127.0.0.1:3002
  }
  ```

- **No proxy on the server**: add `COMPOSE_PROFILES=caddy` to `.env`. The bundled Caddy then answers on ports 80 and 443 and gets a Let's Encrypt certificate by itself (for `DOMAIN` only: other addresses and the hub need a proxy of your own). Only one service on a machine can do this: if MCP for PADI or MCP for iCloud uses its bundled Caddy already, use a shared proxy instead.

**More than one address.** The Caddy and Traefik examples above route three host names to the service: the main one (`DOMAIN`), an older address that apps and directory listings still use (`ALIAS_DOMAINS` in `.env`), and the hub page that lists the operator's MCP servers (`HUB_DOMAIN`). The hub shows this service first, then the operator's other MCP servers, which run elsewhere; they are listed in [src/web/hub-servers.ts](src/web/hub-servers.ts) (today [MCP for PADI](https://github.com/Mrc527/PADI-MCP) at `padi.mcp.visin.ch`, [MCP for iCloud](https://github.com/Mrc527/icloud-mcp) at `icloud.mcp.visin.ch` and [MCP for Telegram](https://github.com/Mrc527/telegram-mcp) at `telegram.mcp.visin.ch`). Each one needs a DNS record for the server and a certificate; with nginx, add the names to `server_name` and to the certificate (or one `server` block per name). The proxy must pass the original `Host` header on (Caddy, Traefik and the nginx example do): the service tells the addresses apart by it, or by `X-Forwarded-Host` when `TRUST_PROXY` is set. List only the host names you use.

**Moving to a new address** without breaking connected apps (the order matters):

1. Deploy a version that knows `ALIAS_DOMAINS` (0.4.0 or later) with `.env` unchanged. Nothing changes yet.
2. Add DNS records for the new names (the new main address, and the hub if you want one).
3. Route the new names to the service in the proxy, and check that each one answers with a valid certificate: `curl https://NEW-NAME/healthz`. Until `.env` changes, they show the same service as the old address.
4. In one edit of `.env`, set `DOMAIN` to the new address and add the previous `DOMAIN` to `ALIAS_DOMAINS` (keep the older ones there too), and set `HUB_DOMAIN` if you use it. Then run `docker compose up -d` in that folder. Never change `DOMAIN` without adding the previous one to `ALIAS_DOMAINS`: apps connected through it would lose their connection.
5. Check that the old address still answers for itself: `curl https://OLD-NAME/.well-known/oauth-authorization-server` must show `"issuer":"https://OLD-NAME"`. Requests for host names that are not configured are refused (HTTP 421), and the server log says so for each one.
6. Only then publish the new address to the MCP Registry (see below), and ask directories that list the old address to change it if you want.

**5. Add the secrets in GitHub.**

| Secret | Value |
| --- | --- |
| `DEPLOY_SSH_KEY` | The content of the private key file `garmin-mcp-deploy`. |
| `DEPLOY_KNOWN_HOSTS` | The output of `ssh-keyscan -t ed25519 node1.tail79305a.ts.net`. |
| `GARMIN_ADMIN_EMAIL`, `GARMIN_ADMIN_PASSWORD` | Optional: the administrator, for a server that has no `.env` yet (the first deploy then sets the service up by itself). The service needs no Garmin credentials. |

Check the host key before you save it: `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the server must show the same fingerprint as `ssh-keyscan -t ed25519 node1.tail79305a.ts.net | ssh-keygen -lf -` on your computer. After saving the secrets you can delete the private key file from your computer. You can reuse the deploy key of MCP for PADI if it is already allowed for the `deploy` user, but a key per service is easier to replace.

Where to put them depends on your GitHub plan and on whether the repository is private:

- **GitHub Pro, Team or Enterprise, or a public repository (this one is public)**: open *Settings > Environments > New environment* and name it `production`. Under *Deployment branches and tags* choose *Selected branches and tags* and add `main`. Add the secrets as environment secrets there. Then only workflows running on `main` can use them.
- **GitHub Free with a private repository**: environments are not available. Add the secrets as repository secrets under *Settings > Secrets and variables > Actions*. The workflow reads them the same way, but any branch of this repository could then use the key, so only give write access to people you trust. (Pull requests from forks never get secrets.)

Approving each deploy by hand (*Required reviewers*) is only offered for public repositories and on GitHub Enterprise.

Optional variables (*Settings > Secrets and variables > Actions > Variables*):

| Variable | Default | Description |
| --- | --- | --- |
| `DEPLOY_HOST` | `node1.tail79305a.ts.net` | SSH host name of the server. |
| `DEPLOY_USER` | `deploy` | SSH user. |
| `DEPLOY_PORT` | `22` | SSH port. For another port, create `DEPLOY_KNOWN_HOSTS` with `ssh-keyscan -p PORT`. |
| `DEPLOY_PATH` | `garmin-mcp` | Folder on the server, relative to the user's home folder or absolute. |
| `DEPLOY_MODE` | `ssh` | `pull`: the server deploys new images by itself ([pull mode](#pull-mode-a-server-github-cannot-reach)) and the workflow only waits for it. |
| `GARMIN_DOMAIN` | `garmin.mcp.visin.ch` | Host name of the service: the first deploy writes it to a new `.env`, and pull mode waits for `https://GARMIN_DOMAIN/healthz`. |
| `GARMIN_CALLS_PER_MINUTE`, `GARMIN_CALLS_PER_USER_PER_DAY`, `GARMIN_CALLS_PER_USER_PER_WEEK` | the defaults in [Call limits](#call-limits) | When set, every deploy writes them to `.env` on the server. |

The server must accept SSH from GitHub's runners (their addresses change, so the port has to be reachable from the internet; on Oracle Cloud check the security list).

**6. Deploy from `main`.** Deploys only run from the `main` branch, which is the default branch of this repository. Every push or merge to `main` is deployed; follow it under *Actions > CI/CD*. You can also start a deploy by hand with *Actions > CI/CD > Run workflow* (choose `main` under *Use workflow from*). If the settings file on the server is missing, the first run copies the files there and stops with a message that says what to do.

`main` used to hold the old Next.js prototype, which Vercel built and served at `garmin-mcp.vercel.app`. In the Vercel dashboard, disconnect the Git repository from that project or delete the project: otherwise Vercel tries to build every push to `main` and fails, and the old prototype stays online.

When it is green, open `https://DOMAIN`, sign in with `ADMIN_EMAIL` and `ADMIN_PASSWORD`, check the **Garmin API** card on the admin page, connect your Garmin account on the account page, and add `https://DOMAIN/mcp` to your AI app.

#### Pull mode (a server GitHub cannot reach)

For a server that accepts no SSH from GitHub. It must reach `ghcr.io`, and `https://GARMIN_DOMAIN` must answer from the internet (step 4). To switch a server that is already set up and deployed:

1. As the deploy user, in the service folder (`sudo -iu deploy`, then `cd garmin-mcp`): if `pull-deploy.sh` is not there yet, copy it out of the newest image:

    ```bash
    docker pull ghcr.io/mrc527/garmin-mcp:latest
    id=$(docker create ghcr.io/mrc527/garmin-mcp:latest)
    docker cp "$id:/app/deploy/server/pull-deploy.sh" . && docker rm -v "$id"
    ```

    The image is public. For a private one, run `docker login ghcr.io` as this user once, with a token that can read packages: the timer pulls with this login.
2. As root: `sudo /home/deploy/garmin-mcp/pull-deploy.sh install-timer`. It writes and starts `garmin-mcp-pull-deploy.timer`, which runs `pull-deploy.sh check` as the folder's owner every minute.
3. In GitHub, set the variable `DEPLOY_MODE` to `pull` (and `GARMIN_DOMAIN`, if the service has another host name). The SSH secrets are no longer used.

In pull mode the GitHub secrets and variables that SSH deploys write to `.env` (the call limits, the administrator of a first deploy) are not used: change those values in `.env` on the server. A server without `.env` or without a first deploy needs the SSH mode or `./deploy.sh deploy ghcr.io/mrc527/garmin-mcp@sha256:<digest>` by hand first. A deploy that fails is not tried again until a newer image is published (its digest is in `.deploy/pull-skip`; delete the file to try it again). To go back to SSH mode: `sudo ./pull-deploy.sh remove-timer`, then set `DEPLOY_MODE` to `ssh`.

#### Day to day

Run the server commands as the deploy user, in its folder: `sudo -iu deploy`, then `cd garmin-mcp`. Do not run `deploy.sh` as root; it stops with a message if you try.

- **Roll back**: *Actions > CI/CD > Run workflow*, choose `main` and `rollback`. Or on the server: `./deploy.sh rollback`. This goes back one version; a second rollback does nothing. Versions before 0.4.0 ignore `ALIAS_DOMAINS` and `HUB_DOMAIN`: before going back that far after moving to a new address, set `DOMAIN` back to the old address in `.env`, otherwise apps connected through the old address lose their connection. To deploy an older version, open its run in the Actions list and re-run its *Deploy* job (GitHub allows this for 30 days), or revert the change on `main` and push. In pull mode only the server can roll back: `./pull-deploy.sh rollback`. The timer only deploys an image that never ran on the server, so a rollback, or `./deploy.sh deploy` of an older image by hand, stays until a newer image is published. Re-running an old *Deploy* job does not deploy anything in pull mode; revert on `main` instead.
- **See what runs**: `./deploy.sh status` shows the running image, the previous one and the last deploys. `docker compose logs -f` follows the logs. The full output of each deploy is in `.deploy/deploy.log`, and in pull mode also in `journalctl -u garmin-mcp-pull-deploy.service`.
- **Change settings**: edit `.env`, then run `docker compose up -d` (or deploy again).
- **Back up**: deploys keep database copies inside the Docker volume, on the same disk. To keep a copy somewhere else, run `./deploy.sh backup`, then copy the backups and the encryption key out of the volume and off the server, for example:

  ```bash
  docker compose cp garmin-mcp:/data/backups ./backups
  docker compose cp garmin-mcp:/data/master.key ./backups/
  ```

  and download the `backups` folder (for example with `scp`). Keep it safe: it contains the encryption key, which also decrypts the users' personal API keys. Skip `master.key` if you set `MASTER_KEY` in `.env` (then back up `.env`).

#### MCP Registry

The service is listed in the official [MCP Registry](https://registry.modelcontextprotocol.io) as `ch.visin.mcp/garmin`, so AI apps and MCP directories can find it. The listing is [`server.json`](server.json): name, description, icons and the address `https://garmin.mcp.visin.ch/mcp`.

To publish or update it: *Actions > MCP Registry > Run workflow* on the default branch (or push a tag `v<version>`). The workflow signs in to the registry for the domain `mcp.visin.ch` (namespace `ch.visin.mcp/*`): the hub serves the public key at `https://mcp.visin.ch/.well-known/mcp-registry-auth`, and the repository secret `MCP_REGISTRY_PRIVATE_KEY` holds the private key. It takes the version from `package.json`, validates `server.json` and publishes it. Published versions cannot be changed, so bump `version` in `package.json` before publishing again; the run stops early if that version is already in the registry. The live entry: <https://registry.modelcontextprotocol.io/v0.1/servers/io.github.Mrc527%2Fmcp-for-garmin/versions/latest>.

### Connect an AI app

The account page has a **Connect your AI app** section with one-click links and ready-to-copy commands. Every app uses the same address, `https://your-server/mcp`, and signs in with OAuth (the app opens your server, the user signs in and clicks **Allow**; no password or key goes into the app).

| App | How |
| --- | --- |
| Claude (web, desktop, mobile) | **Add to Claude** button (it fills in the name "MCP for Garmin" and the address), or *Customize > Connectors > Add custom connector*. Keep the defaults ("Use Claude's published identity"). Team and Enterprise owners add it once under *Organization settings > Connectors*. |
| ChatGPT | On chatgpt.com: *Plugins > + > Add custom MCP server*, name "MCP for Garmin", authentication *OAuth*. Availability depends on the plan and workspace settings. |
| Claude Code | `claude mcp add --transport http garmin --scope user https://your-server/mcp`, then `claude mcp login garmin` |
| Codex (CLI, IDE, ChatGPT desktop app) | `codex mcp add garmin --url https://your-server/mcp` |
| VS Code (GitHub Copilot) | **Install in VS Code** button (`vscode:mcp/install` link), or `code --add-mcp '{"name":"garmin","type":"http","url":"https://your-server/mcp"}'` |
| Visual Studio | **Install in Visual Studio** button (`vs-open.link/mcp-install`) |
| GitHub Copilot CLI | `copilot mcp add --transport http garmin https://your-server/mcp` |
| Google Antigravity (app, IDE, CLI) | Add `{"mcpServers":{"garmin":{"serverUrl":"https://your-server/mcp"}}}` to `~/.gemini/config/mcp_config.json`, then **Authenticate** (app and IDE: *Customizations*; CLI: `/mcp`), sign in and paste the authorization code back into Antigravity. |
| Gemini, Le Chat, Perplexity | Steps on the account page (custom app / custom MCP connector, OAuth). |
| Cursor, Kiro, LM Studio, Goose | One-click install links on the account page. |
| Gemini CLI, Devin (Windsurf), Cline, Jan | `gemini mcp add --transport http --scope user garmin ...`, `devin mcp add -s user garmin ...`, `cline mcp add garmin ... --transport http`, `jan cli mcp add garmin --type http --url ...` |
| Zed, JetBrains, Warp, Raycast, Msty, Open WebUI, LibreChat, n8n | Settings snippets and steps on the account page. |
| Other apps | Add a remote (Streamable HTTP) MCP server with the address. Apps that only start local programs, or cannot sign in to remote servers (Roo Code, Continue), can use `npx -y mcp-remote https://your-server/mcp`. |

Users can see and revoke connected apps, and a log of recent tool calls, under **Connected apps**.

### Start page, languages and logo

- The **start page** (`/`) explains the service before sign-in: what it can do, example requests, how to connect, privacy and security, and an FAQ. Signed-in people go straight to their account.
- Every page is available in **English, Italian, German, French, Spanish and Simplified Chinese**. The language follows the browser (`Accept-Language`); the menu at the bottom of every page switches it and remembers the choice in a cookie (`?lang=de` works on any page). Texts live in `src/web/i18n/<language>/<area>.ts`; English is the source and the fallback. A test renders every page and fails if any visible text bypasses the catalogs. The product name, MCP for Garmin (`common.appName`), is the same in every language.
- The **privacy policy** (`/privacy`) and the **terms of use** (`/terms`) are linked from the footer of every page, and `/.well-known/security.txt` says where to report security problems ([SECURITY.md](SECURITY.md)). They describe the hosted service, run by Marco Visin, Lugano, Switzerland. If you run your own copy, change the name, contact address and date in `src/web/operator.ts`, and the place in the legal texts (`src/web/i18n/<language>/legal.ts`).
- The **logo** is our own artwork, not Garmin's: `assets/brand/logo.svg`, and `logo-small.svg` for 16-32 px. Never use Garmin's logos or artwork in this project. `node scripts/make-icons.mjs` turns the logo into the favicon, the app icons, the icons the MCP server sends to AI apps (`src/web/brand-assets.ts`) and the 512 px directory icon (`docs/directory/icon-512.png`). It needs Playwright with Chromium; with a global install, run `NODE_PATH="$(npm root -g)" node scripts/make-icons.mjs`.
- There is no explainer video in this version. The start page leaves that section out.

### Admin page

`/admin` is available to administrators:

- **Overview** with the MCP address, user counts (also how many users have connected Garmin), and a **Check public setup** button that fetches the discovery documents from the public URL the way Claude does.
- **Garmin API**: the Personal API needs no shared credential: each user connects with their own personal key, so there is nothing to manage there. The card shows the Garmin servers the users' requests go to, and the [call limits](#call-limits) in use.
- **Settings**: who can create an account (request access with approval, which is the default; invite only; anyone; nobody), allowed sign-up email domains, read-only for everyone, which AI apps may connect (for example only `claude.ai claude.com`), dynamic client registration and client metadata documents, token and session lifetimes, default time zone (for users who did not choose their own on the account page).
- **Access requests**: approve or reject people who asked for an account, one by one or all at once. The menu shows how many are waiting. If the operator set `SMTP_URL`, each administrator also gets an e-mail about new requests at their sign-in address. Requests that come close together arrive in one e-mail (the first about a minute after a request, then at most one every 10 minutes). Without `SMTP_URL`, no e-mail is sent and the admin page still lists the requests. With `SENT_IMAP_URL`, a copy of each of these e-mails, the welcome e-mail included, is also saved in the sender's Sent mailbox. Email addresses are not verified, so anyone can type any address: before you approve, check with the person in another way that the request is theirs. When you approve a request, the person gets a welcome e-mail through the same SMTP server, from `NOTIFY_FROM`, in the language they requested access in: how to sign in, connect Garmin on the account page and add the MCP address to their AI app, that the service is free while it is experimental, that it is used at their own risk (as in the terms of use), and a link to the terms. It has a plain-text and an HTML version, and the replies come to you (Reply-To is your sign-in address). It contains nothing the person typed. If it cannot be sent (no `SMTP_URL`, or the SMTP server refused it or did not answer within 20 seconds), the request is approved anyway and the page says why: then let the person know yourself. The welcome e-mail and the test e-mail on the *Access requests* panel wait at most 20 seconds, so a mail server that accepts the connection and then never answers cannot hold a page open for a minute; the e-mail may still go out afterwards. Unanswered requests are deleted after 30 days, at most 100 can wait at the same time, and one IP address can send 5 requests a day.
- **Invites**: create single-use invite codes with an expiry. In approval mode a valid code skips the approval.
- **Usage statistics** (*Usage statistics* link on the admin page, `/admin/stats`): for the last 24 hours, 7, 30 or 90 days, from the activity log: calls, active users, failed calls and the typical time; calls per day (per hour for 24 hours) in the server's default time zone; the tools, most used first; the users, with how many accounts made no calls; and the AI apps (an app counts as Claude, ChatGPT, ... only when every address it returns to is that app's; others show the name they gave themselves). Click a user to see only their calls. The log holds only which tool was called, when, by which app, how long it took and whether it worked, never what was read; the privacy policy says that the administrator sees these statistics.
- **Demo account for app reviewers**: create a [demo account](#demo-account) with sample data (the password is shown once), see the demo accounts and reset their data.
- **Users**: the column "Garmin" shows whether each user has connected Garmin, has not, must connect again (their key stopped working), or uses sample data. Make or remove administrators, disable or enable accounts (disabling also disconnects their apps), reset passwords, delete accounts, turn a user into a demo account and back. The last administrator cannot be removed.
- **OAuth clients**: see which AI apps registered and remove them.

Administrators never see the users' personal keys or tokens (both are encrypted), and they never see the users' workouts and health data.

### Demo account

App reviewers (for example for the Claude Connectors Directory) should not need a real Garmin account. A **demo account** has Garmin data simulated inside the server instead:

- **Create one** on the admin page under **Demo account for app reviewers**: type an email address for signing in (it is only the sign-in name; the server never sends mail to it) and copy the generated password, which is shown once. The account is approved and is never an administrator. You can also turn an existing user (not an administrator) into a demo account and back; their saved Garmin connection is deleted when they become one. Demo accounts work without any Garmin key at all.
- **Sample data:** the athlete is "Alex Demo" (Garmin username `alexdemo`), in the time zone Europe/Zurich, with metric units. There are 92 days of invented workouts: running, cycling, open water swimming, hiking and strength training on weekdays, and more trail running, mountain biking and hiking on weekends. There is a sleep entry for every night (deep, light and REM sleep, heart rate, respiration), and, for most days, stress, heart rate, body battery, HRV, weight and VO2max. Every day has steps, energy and the watch was on (about 5% of the days it was not, like a day Garmin answers with nothing). Dates are relative to the day of the reset, so the data always looks current. Every name, number and place is invented.
- **The same code as a real account:** `ActivityService` and every tool run unchanged. Only the Garmin backend is replaced by an in-memory one (`src/demo/activity.ts`), and the demo is never cached.
- **Nothing leaves the server.** A demo account never opens a network connection to Garmin: the data is generated in memory.
- **RAM only, reset every day.** Everything is kept in memory only. All demo accounts go back to fresh sample data every day at 04:00 Swiss time (Europe/Zurich) and whenever the server restarts. **Reset demo data now** on the admin page does it at once.
- **The account page** shows a notice instead of the Garmin connection, and keeps the read-only switch, the connected apps, the activity log and the security page. The administrator's read-only setting for everyone applies to demo accounts too.

### Web service configuration

Environment variables for `--web`:

| Variable | Default | Description |
| --- | --- | --- |
| `PUBLIC_URL` | `http://localhost:PORT` | The public HTTPS address of the server, e.g. `https://garmin-mcp.example.com`. The MCP endpoint is `PUBLIC_URL/mcp`. This is the main address: every page lives here and it is the address shown everywhere. The server answers requests for this host name (the `Host` header), the ones in `ALIAS_DOMAINS` and the one in `HUB_DOMAIN`; when the main one is a loopback address (`localhost`, `127.0.0.1`, `[::1]`), any loopback name works. Other names get HTTP 421. `/healthz` answers for any name. |
| `ALIAS_DOMAINS` | | Other host names for the same service, separated by commas, e.g. an older address (`old-garmin-mcp.example.com`). The MCP endpoint and sign-in for AI apps work there on that address's own terms (its own discovery documents and issuer, tokens bound to its MCP URL), so apps and directory listings that use it keep working. Pages redirect to `PUBLIC_URL`. In the Docker setup, set it in `.env`. |
| `HUB_DOMAIN` | | Host name of a hub page that lists the operator's MCP servers (e.g. `mcp.visin.ch`). It has no sign-in and sets no cookie except the language. In the Docker setup, set it in `.env`. |
| `PORT` / `HOST` | `3000` / `127.0.0.1` | Where the server listens (`--port`, `--host`). The Docker image listens on `0.0.0.0`. |
| `DATA_DIR` | `./data` | Folder for the SQLite database (`garmin-mcp.db`) and the generated encryption key. |
| `MASTER_KEY` | generated | 32-byte key (64 hex or 44 base64 characters) that encrypts the stored Garmin personal API keys and tokens. If unset, one is created in `DATA_DIR/master.key`. `MASTER_KEY_FILE` reads it from a file. Losing it means every user has to paste their key again on the account page. |
| `TRUST_PROXY` | (off) | Set to `1` behind one reverse proxy so client IPs (rate limits) are read from `X-Forwarded-For`, and the requested host name (for `ALIAS_DOMAINS` and `HUB_DOMAIN`) from `X-Forwarded-Host` when the proxy sends it (otherwise from `Host`). |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | | Create this administrator account on first start (`ADMIN_PASSWORD_FILE` also works). |
| `GARMIN_CALLS_PER_MINUTE` | `10` | Garmin requests of the whole server in any 60 seconds; `0` = no limit. See [Call limits](#call-limits). The Personal API does not publish its limits: adjust it after you see how Garmin behaves. |
| `GARMIN_CALLS_PER_USER_PER_DAY` | `100` | Garmin requests of one user per day (UTC); `0` = no limit. See [Call limits](#call-limits). |
| `GARMIN_CALLS_PER_USER_PER_WEEK` | `100` | Garmin requests of one user in any 7 days; `0` = no limit. See [Call limits](#call-limits). |
| `GARMIN_API_URL` | `https://personal.connectapi.garmin.com` | Operator-only override of the Garmin host, for tests against a local mock (`https`, or `http` on a loopback address). It applies to every user. Users can never change server addresses. |
| `SMTP_URL` | (none) | Optional SMTP server for e-mails to administrators about access requests, and for the welcome e-mail to a person whose request was approved, for example `smtps://user:password@mail.example.com:465` (`SMTP_URL_FILE` also works). Without it, no e-mail is sent. The server checks it at startup and does not start if it is not an `smtp://` or `smtps://` address with a host name. The connection must be encrypted: `smtps://` uses TLS from the start, and with `smtp://` the server must offer STARTTLS, otherwise nothing is sent, not even the password. For a mail server on the same machine without TLS, add `?requireTLS=false` to the URL. A send gives up when the server does not answer: after 30 seconds to connect or greet, or 60 seconds without an answer (other values in the URL win, for example `?socketTimeout=120000`). |
| `NOTIFY_FROM` | see text | Sender address of those e-mails: an address, or a name and an address (`MCP for Garmin <noreply@example.com>`). Default: the SMTP user name when it is an e-mail address. If that user name is not an e-mail address, `NOTIFY_FROM` is required: the server does not start without it. Use an address your SMTP server may send from. The server does not start if `NOTIFY_FROM` is not an e-mail address. |
| `SENT_IMAP_URL` | (none) | Optional IMAP account of the sender, for example `imaps://user:password@imap.mail.me.com:993` (`SENT_IMAP_URL_FILE` also works): a copy of every e-mail the server sends is saved, marked as read, in its Sent mailbox, for SMTP servers that keep none (such as iCloud's). Only `imaps://` (TLS from the start), with a user name and a password (write `@` as `%40` and `%` as `%25`); it needs `SMTP_URL`. The server does not start otherwise. The copy is saved in the background after the SMTP server accepted the e-mail; when it fails, the e-mail has still gone out and the log has a warning. |
| `SENT_IMAP_MAILBOX` | see text | The exact name of the mailbox for those copies. Default: the one the IMAP server flags as Sent (`\Sent`); if it flags none, no copy is saved and the log says to set this. For iCloud, `Sent Messages` is the folder Apple Mail uses. |
| `MATOMO_SITE_ID` | (none) | Turns on [Matomo](https://matomo.org) web analytics on the website pages (home, sign-in and sign-up, account, admin, privacy and terms): a positive whole number. Not on the consent page, error pages or answers to forms; for the MCP endpoint see `MATOMO_TRACK_MCP`. Matomo gets page addresses without query or fragment. Its default tracking sets cookies; the privacy page then describes it, and no consent banner is shown. Without it, no page loads a tracker. |
| `MATOMO_URL` | (none) | The `https` address of your Matomo, needed with `MATOMO_SITE_ID`. Use one you run yourself: the privacy page says the operator hosts it. |
| `MATOMO_JS`, `MATOMO_PHP` | `matomo.js`, `matomo.php` | The names of the tracker script and the tracking endpoint under `MATOMO_URL`, if yours differ. |
| `MATOMO_TRACK_MCP` | `false` | With `true` (and `MATOMO_SITE_ID`), the server also sends Matomo events for the use through AI apps: each tool call (category `MCP tool`, action the tool, name `ok` or `error`, value the milliseconds) and each connecting app (category `MCP connect`, action its declared name). A pseudonymous visitor id per account, derived with the master key; demo accounts are not counted. As in the activity log, a call refused for its arguments before the tool runs is not counted. No arguments, results or error texts. Without `MATOMO_TOKEN`, no IP addresses of users or apps: Matomo records this server's address, so its location reports show the server for these visits. Delivery is in the background, and events can be lost. The privacy page then says so. |
| `MATOMO_TOKEN` | (none) | A secret: a Matomo `token_auth` (32 hexadecimal characters; `MATOMO_TOKEN_FILE` also works), used only with `MATOMO_TRACK_MCP`. With it, each of those events also carries the IP address the MCP request came from (`cip`), as `TRUST_PROXY` reads it: for a hosted AI app that is its provider's server. The privacy page then says so. Create it for a user with only write access to this site. It goes in the body of the POST, never in a URL or the log. If Matomo refuses it, the events are lost and the log says so. |
| `MATOMO_USER_ID` | `false` | With `true` (and `MATOMO_SITE_ID`), the account's sign-in email address, cut to 200 characters, is the Matomo User ID: the tracker sets it on pages viewed while signed in, and the MCP events (`MATOMO_TRACK_MCP`) carry it as `uid`, so Matomo shows who a visitor is. With Matomo's default `enable_userid_overwrites_visitorid = 1`, an account's page views and MCP events become one visitor. Not for demo accounts, whose address is shared. The first page after signing out, or after a session ended, starts a new Matomo visit without it. This is personal data in plain text: anyone who can see the site in Matomo sees the addresses. Do not turn on Matomo's "Replace User ID with a pseudonym" if you want to read them. The privacy page then says so. |

With the Docker Compose files in `deploy/`, set these in `.env` next to the compose file. Everything else is configured on the admin page.

### How sign-in to this server works (OAuth)

The server is its own OAuth 2.1 authorization server, built to the MCP authorization specification and Claude's connector requirements:

- Discovery: unauthenticated MCP requests get `401` with `WWW-Authenticate: Bearer ... resource_metadata="..."`; protected resource metadata is served at `/.well-known/oauth-protected-resource` (and `/mcp`), authorization server metadata at `/.well-known/oauth-authorization-server`.
- Clients identify themselves with a **Client ID Metadata Document** (Claude's published identity) or **dynamic client registration**. Documents are fetched with SSRF protection, and built-in copies of Claude's and ChatGPT's documents are used if claude.ai or chatgpt.com cannot be reached.
- Authorization code flow with **PKCE (S256)**, a consent page that judges an app by where it returns to, never by the name it gives itself (well-known AI apps such as Claude and ChatGPT are shown as recognized by their exact redirect address; answers to localhost, an app's own scheme or VS Code stay on the user's device; any other address gets a warning, and Allow only works after the user ticks a box to confirm they trust it), single-use codes, tokens bound to the MCP URL (RFC 8707), **rotating refresh tokens** with reuse detection, revocation. The consent page says what the app can do: see your activities with splits, heart rate and statistics, and export them; see your sleep, 24/7 heart rate, stress, HRV and body battery; and see your daily steps, distance, calories, weight, VO2max and fitness age. Every line is a read: the Personal API allows nothing else.
- Tokens, sessions, invite codes and password-reset codes are stored only as SHA-256 hashes; the stored personal API keys and tokens are encrypted with AES-256-GCM.
- Rate limits are applied per OAuth client and per user (Claude's requests for all users come from the same few IP ranges).
- Forgot password: the person asks for a link by e-mail. The link works only once, for one hour, and using it signs the account out everywhere and revokes its connected apps. The answer to the request never says whether the address has an account, and when the server has no e-mail channel the link is hidden.

This is separate from the connection to Garmin, described next: the AI app gets a token for this server only, never a Garmin token or a personal key.

## How the Garmin connection works and what is stored

The server uses the official **Garmin Connect Personal API**, read-only, with **each user's own personal API key**. Every request reaches only that user's own data, and nothing can be added, changed or deleted on the Garmin account. The API facts the code is written against are in [docs/garmin-api.md](docs/garmin-api.md).

**Connecting.** There is no sign-in page and no redirect: the user pastes their key.

1. The user clicks **Connect Garmin** on the account page and pastes the **personal API key** from connect.garmin.com (Settings, Personal API token). The key is shown once when created and expires after 30, 90, 180 or 365 days. The form also takes the units, the time zone and the read-only switch.
2. The server checks the key (a long string, 8 to 500 characters, no whitespace) and **exchanges it for a bearer token**: one POST to `/personalapitoken-service/personal-api/personal-api-key/token` on `personal.connectapi.garmin.com`, with the key in the `Authorization: ApiKey ...` header. The answer is a plain JWT, valid about 24 hours. There is no OAuth, no client id or secret, and no refresh token.
3. The server reads the Garmin profile settings (a failure there does not stop the connection: the key worked) and sends **one test request** that lists the activities of the last 30 days (at most 100, within 15 seconds, without a retry; it counts against the user's share of the [call limits](#call-limits)).
4. The server saves the connection, encrypted: the key, a fingerprint of the key, the profile display name, the units, the read-only switch, the time zone, the current token, when it was connected, and the result of the test request. If Garmin refuses the key (HTTP 401 or 403 on the exchange: it expired or was revoked), **nothing is saved** and the form is shown again with the reason.

The account page shows the saved profile, the key masked (first and last four characters), the connection date and the test result, and never calls Garmin just to show the page.

**Tokens.** Every data request sends the bearer token (`Authorization: Bearer <token>`) with a `User-Agent` of `garmin-mcp/<version>`. The token is a plain JWT, valid about 24 hours, with no refresh: when less than an hour is left, the server exchanges the key again (one exchange per user per day at most, shared by all of the user's AI apps and kept when the user changes units, time zone or read-only). A stored token is used only when it was issued for the current key (the stored pair carries a fingerprint) and has more than an hour left. Each connection has one token manager in the server; a running server and another process that shares the token file take over the newer of the two tokens before they exchange. When Garmin answers 401 to a data request (the token expired early, or the key was revoked), the server re-issues the token once and tries again. A second 401, or a refused key on the exchange, means the key is dead: the account page and the AI app both say "Your Garmin key is no longer valid. Create a new personal API key on connect.garmin.com (settings, personal API token) and connect again.", and the user pastes a new key. Garmin has refused valid keys by mistake during outages, so for 10 minutes after a refusal every tool call gets this message at once, without asking Garmin, and the first call after that tries the key once more (a new refusal starts another 10 minutes). When the key works again, the message goes away by itself. **Remove** on the account page deletes the stored key. The Personal API has no deauthorize: the key keeps working on connect.garmin.com until the user deletes it there, and the page says so.

**Hosts, retries and errors.** The client talks only to `personal.connectapi.garmin.com` (or the operator's `GARMIN_API_URL` override, for tests against a mock). Every request times out after 20 seconds (the activity file download after 60). A read is tried again (at most 3 tries in all) only when Garmin did not handle it: HTTP 429, 502, 503 and 504, and a broken connection (also while the answer is read). It waits as long as Garmin asks (`Retry-After`), up to 30 seconds; when Garmin asks for a longer wait, or answers 429 without `Retry-After`, the AI app gets the answer at once. HTTP 500 is never tried again. A read that timed out reached Garmin and counted: it is tried once more at most. The activity file download is sent once (one try of 60 seconds, at most 20 MB). Answers have a size limit (30 MB for JSON, 20 MB for binary, 5 MB for text). When the rate limit is reached (HTTP 429, or 403 with a rate-limit text or a `Retry-After` header), the AI app gets "Garmin's rate limit for this key is reached (HTTP 429). Try again in ...", with the wait from Garmin's answer when it names one, else "Try again later.", and the server sends no request of that key until the wait is over; other keys go on. The server's own [call limits](#call-limits) answer with "Garmin's call limit for this service is reached. Try again in ..." before Garmin is asked. A rate limit is never treated as a key problem: the token is not re-issued for it. Errors never contain the key or the token (both are masked). The daily endpoints take a date range; longer ranges than the endpoint's window (366 days for daily summaries, 364 for weight, 31 for sleep, body battery and HRV, 28 for steps and stress) are split into windows of that length, one request each, in order, so a tool can ask for a whole year.

**The cache.** To stay under the key's limits, each real account has a small cache of recent answers, in memory only (at most 200 answers and 20 MB per user, and 128 MB for all users of the web service together; the least recently used answers are dropped first, and everything is lost when the server restarts): activity lists for 2 minutes; an activity by id, its file and the profile settings for 30 minutes; daily data (summaries, sleep, steps, stress, heart rate, body battery, HRV, weight, VO2max, fitness age) for 30 minutes when the asked range ends before today, else for 2 minutes (new data arrives after every sync). A file over 20 MB is never kept, since the export tool refuses it anyway. Errors are not kept, except "too large" (30 minutes): asking again would only spend another call. The same calls at the same time share one request to Garmin. The cache stays when the user changes units, time zone or read-only, and is dropped with the connection after 35 minutes without a tool call. Demo accounts are not cached.

**Data freshness.** The watch sends its data to the Garmin App, and the Garmin App sends it to Garmin's servers. A workout or a night of sleep appears here only after the watch has synced with the Garmin App.

**What is stored.**

| | Web service | Local mode |
| --- | --- | --- |
| Garmin password | Never. The user only ever pastes a key created on Garmin's own page. | Never. |
| Personal API key | Encrypted with AES-256-GCM (key in `MASTER_KEY` or `DATA_DIR/master.key`), tied to your account. Never shown anywhere, not even to administrators. | Where you put it (`GARMIN_PERSONAL_API_KEY` or its file). It is never logged and never in a tool result. |
| Bearer token | Encrypted with the same key. Replaced with every exchange. | In memory, or in the file `GARMIN_TOKEN_CACHE` (mode 0600) if you set it. |
| Other Garmin details | The profile display name, units, read-only switch, time zone, when you connected, and the test result (all encrypted with the key). | Nothing. |
| Workouts, heart rate, sleep, and the other data | Never saved to disk or to the database. They pass between Garmin and your AI app; recent answers stay in the server's memory for 2 to 30 minutes (the cache above) and are gone after a restart. | The same: memory only. |
| Activity | A log of tool calls (time, app, tool, duration, success; no content), kept 90 days. The administrator sees statistics from it (the admin page's usage statistics). The time of each request sent to Garmin for your account, for the call limits, kept 8 days, and the end of a rate-limit wait, so a restart does not end it. | Nothing (the call limits count in memory only). |

## Local mode (single user)

Local mode runs the server on your own computer for one Garmin account. It needs **one credential: your personal API key**, created on your own account on connect.garmin.com (Settings, Personal API token). There is no API Zone, no partner app, no client id or secret, and no sign-in page: the key is the whole connection. The key is shown once when you create it, and it expires after 30, 90, 180 or 365 days.

1. **Create the key** on [connect.garmin.com](https://connect.garmin.com): Settings, Personal API token. Copy it: Garmin shows it once.
2. **Build the server** (Node.js 22.13 or newer):

    ```bash
    git clone https://github.com/Mrc527/garmin-mcp.git
    cd garmin-mcp
    npm install
    npm run build
    ```

3. **Connect your Garmin account once:**

    ```bash
    export GARMIN_PERSONAL_API_KEY='your personal API key'
    export GARMIN_TOKEN_CACHE="$HOME/.config/garmin-mcp/token.json"
    node dist/index.js --login
    ```

    It exchanges the key for a bearer token, verifies it by reading your Garmin profile, saves the token to `GARMIN_TOKEN_CACHE` (mode 0600) and prints your Garmin display name. It does not open a browser, and it waits at most 20 seconds for Garmin. The token lasts about 24 hours; the running server re-exchanges the key by itself, so the login is for `--check` and the first start. When the key is refused (expired or revoked), the login fails and says to create a new key.

4. **Test the connection:**

    ```bash
    node dist/index.js --check
    ```

    It reads the token file, lists the activities of the last 30 days and prints the settings (no secrets) and the account with `check.workouts_last_30_days`, as JSON (never a key or a token). It exits with code 0 when the test worked, else with code 1 and the reason in `check.error`.

5. **Add it to your AI client** (see [Client setup](#client-setup-local-mode)), with `GARMIN_PERSONAL_API_KEY` and `GARMIN_TOKEN_CACHE`.

The server keeps `GARMIN_TOKEN_CACHE` up to date when it exchanges the key, and reads it again right before each exchange. So several programs can share one file (two AI apps, or `--check` while a server runs) without using a token that another one already replaced, and a running server picks up a new `--login` without a restart: at the next tool call after "Your Garmin key is no longer valid", else at its next exchange. When your key reaches the end of its lifetime (30, 90, 180 or 365 days), create a new one on connect.garmin.com and set the new `GARMIN_PERSONAL_API_KEY` (or run `--login` again with `GARMIN_TOKEN_CACHE` set; it replaces the file).

## Client setup (local mode)

Replace the path and the value with your own. Keep the personal API key out of files you share: with it, your Garmin data is reachable.

### Claude Desktop

Edit `claude_desktop_config.json` (*Settings > Developer > Edit Config*):

```json
{
  "mcpServers": {
    "garmin": {
      "command": "node",
      "args": ["/absolute/path/to/garmin-mcp/dist/index.js"],
      "env": {
        "GARMIN_PERSONAL_API_KEY": "your personal API key",
        "GARMIN_TOKEN_CACHE": "/absolute/path/to/garmin-token.json",
        "GARMIN_TIMEZONE": "Europe/Zurich"
      }
    }
  }
}
```

### Claude Code

```bash
claude mcp add garmin \
  -e GARMIN_PERSONAL_API_KEY_FILE=$HOME/.config/garmin-mcp/personal-key \
  -e GARMIN_TOKEN_CACHE=$HOME/.config/garmin-mcp/token.json \
  -- node /absolute/path/to/garmin-mcp/dist/index.js
```

Put the key in the file `~/.config/garmin-mcp/personal-key` (one line, mode 600) instead of in the command line.

### Cursor

Add this to `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project):

```json
{
  "mcpServers": {
    "garmin": {
      "command": "node",
      "args": ["/absolute/path/to/garmin-mcp/dist/index.js"],
      "env": {
        "GARMIN_PERSONAL_API_KEY": "your personal API key",
        "GARMIN_TOKEN_CACHE": "/absolute/path/to/garmin-token.json"
      }
    }
  }
}
```

### VS Code

Add this to `.vscode/mcp.json` (or run *MCP: Add Server* and choose *Command (stdio)*). VS Code can ask for the key instead of storing it:

```json
{
  "inputs": [
    { "type": "promptString", "id": "garmin-key", "description": "Garmin personal API key", "password": true }
  ],
  "servers": {
    "garmin": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/to/garmin-mcp/dist/index.js"],
      "env": {
        "GARMIN_PERSONAL_API_KEY": "${input:garmin-key}",
        "GARMIN_TOKEN_CACHE": "/absolute/path/to/garmin-token.json"
      }
    }
  }
}
```

Google Antigravity (in `~/.gemini/config/mcp_config.json`), Windsurf and other stdio clients use the same `command`, `args` and `env` as the Claude Desktop example.

### Without cloning (npx from GitHub)

```json
{
  "command": "npx",
  "args": ["-y", "github:Mrc527/garmin-mcp"],
  "env": {
    "GARMIN_PERSONAL_API_KEY": "your personal API key",
    "GARMIN_TOKEN_CACHE": "/absolute/path/to/garmin-token.json"
  }
}
```

Run the one-time `--login` first, for example with `npx -y github:Mrc527/garmin-mcp --login` and the same variables in your shell.

### Single-user HTTP mode

For a personal remote setup without accounts (clients that accept a static bearer token), start the server in HTTP mode. For Claude on the web and other hosted AI apps, use the [web service](#web-service-for-ai-apps-multi-user) instead.

```bash
MCP_HTTP_TOKEN="$(openssl rand -hex 32)" node dist/index.js --http --port 3000
```

The endpoint is `http://127.0.0.1:3000/mcp` (Streamable HTTP, stateless) and clients must send `Authorization: Bearer <token>`. By default the server only listens on `127.0.0.1`. To expose it, put it behind an HTTPS reverse proxy and set `MCP_HTTP_HOST=0.0.0.0` and `MCP_HTTP_ALLOWED_HOSTS=mcp.example.com`; the server refuses to listen on a public interface without `MCP_HTTP_TOKEN`. `GET /healthz` answers `{"status":"ok"}`.

## Configuration reference (local mode)

All settings are environment variables. You need the personal API key, and a token file written by `--login` (or the key alone: the server exchanges it on every start). (In web mode users set the equivalent options on their account page, and the operator sets no Garmin credentials.)

| Variable | Default | Description |
| --- | --- | --- |
| `GARMIN_PERSONAL_API_KEY` | | Your personal API key, created on connect.garmin.com (Settings, Personal API token). Shown once, expires after 30, 90, 180 or 365 days. `GARMIN_PERSONAL_API_KEY_FILE` reads it from a file. Required: the serving modes and `--login` exit at start with a message saying where to create it. |
| `GARMIN_TOKEN_CACHE` | (none) | File with the current token (mode 0600, JSON with the token, its expiry and a fingerprint of the key, written atomically). `--login` creates it, and the server updates it after every exchange and reads it again before each exchange, so programs that share the file never use a stale token. A leading `~` is your home folder (MCP apps do not expand it, so the server does). If the file is there but cannot be used, the server warns and exchanges the key again. Unset: memory only. |
| `GARMIN_UNITS` | `metric` | Units of answers when a call names none and your account has no measurement system (the account's own setting wins): `metric` or `imperial`. |
| `GARMIN_READ_ONLY` | `false` | Marks the server read-only: it hides the workout file export (`garmin_export_workout_fit`), so an app sees 12 tools. The Personal API is read-only anyway: nothing can be added, changed or deleted. (In the web service users set the same choice on their account page, and the operator can force it for everyone.) |
| `GARMIN_TIMEZONE` | `TZ`, else the system zone | IANA time zone, for example `Europe/Zurich` (an invalid value stops the start; `TZ` is used only when it is an IANA name). Calendar dates (`from`, `to`), "today" and day boundaries of the daily data use it, when your account has no time zone setting. |
| `GARMIN_CALLS_PER_MINUTE` | `10` | Garmin requests of this process in any 60 seconds (`0` = no limit). See [Call limits](#call-limits). The Personal API does not publish its limits: adjust it after you see how Garmin behaves. |
| `GARMIN_CALLS_PER_USER_PER_DAY` | `0` (no limit) | Garmin requests of this process per day (UTC). See [Call limits](#call-limits). |
| `GARMIN_CALLS_PER_USER_PER_WEEK` | `0` (no limit) | Garmin requests of this process in any 7 days. See [Call limits](#call-limits). |
| `GARMIN_API_URL` | `https://personal.connectapi.garmin.com` | Other Garmin host, for tests against a local mock only (`https`, or `http` on a loopback address). |
| `MCP_TRANSPORT` | `stdio` | `stdio` or `http` (same as `--http`). |
| `MCP_HTTP_HOST` / `MCP_HTTP_PORT` | `127.0.0.1` / `3000` | HTTP listen address (`--host`, `--port`). |
| `MCP_HTTP_TOKEN` | | Bearer token required on every HTTP request. `MCP_HTTP_TOKEN_FILE` reads it from a file. |
| `MCP_HTTP_ALLOWED_HOSTS` | | Extra accepted `Host` header values (DNS rebinding protection). |
| `MCP_HTTP_ALLOWED_ORIGINS` | | Browser origins allowed to call the server (CORS). |

See [.env.example](.env.example) for a template. The server does not read a `.env` file by itself: set the values in your MCP client configuration (the `env` block) or in your shell. To keep them in a file, start the server with Node's `--env-file` option, for example `node --env-file=.env dist/index.js --check`. In an MCP client configuration, put `"--env-file=/absolute/path/to/.env"` before the path to `dist/index.js` in `args`.

## Tools

The AI sees these 13 tools, all read-only (the Personal API allows nothing else). Every tool has a description that lists the accepted values, units and limits, strictly typed parameters (unknown parameter names are rejected), and is marked as read-only, so clients such as Claude know it changes nothing. Common slips of AI apps are read the way they were meant, so they do not cost a retry: `null` for a parameter means it was left out, and a value that does not fit its parameter is converted when the parameter accepts the result (a number or `true`/`false` sent as text, an option in another letter case such as `Imperial`, and where a list is expected: a single value, a JSON array as text, or a list separated by commas or semicolons when its parts are options). Names such as sport names are never split, as they can contain a comma, and a text in square brackets that is not a JSON array is not read as a list. An empty text for a list that may be left out means an empty list. A decimal number is read only when its fraction ends in a digit other than 0 (`"46.5"`, not `"46.50"` or `"11.000"`), as some languages write 11000 that way. A value that already fits is never changed, and a call that still does not fit is refused with an error about the values as sent. A call whose arguments have more than 10,000 array elements and object members is refused before any of this. A call refused for its arguments, or for their size, is counted and logged like any failed call.

| Tool | What it does |
| --- | --- |
| `garmin_account_info` | The connected account: display name, connected, units, read-only (the Personal API is read-only), demo flag, time zone, the server's today, server version and when the current token expires (the key is re-exchanged by itself, about once a day). `check=true` also tests the connection by reading the activities of the last 30 days (`check.workouts_last_30_days`, at most 100, with a capped flag); it then answers even when Garmin refuses the key (`connected: false`, the error in `check.error`). |
| `garmin_list_workouts` | Workouts, newest first: `from`, `to` (default the last 30 days, dates in your time zone), `sport` (an activity name such as Running or Cycling, or a word such as run, ride, swim, hike, ski, dive, gym), `search` (in names and descriptions), `limit` 1-100 (20), `offset`, `units`. Each activity has its `activity_id` (a number), sport, name, start and end, duration, distance, ascent, speed, pace, heart rate, energy, steps, training effect and VO2max, when the watch has them. |
| `garmin_get_workout` | Every detail of one workout by `activity_id`: the list fields plus altitude, cadence, start and end position, temperature, SpO2, and only what the watch recorded: power, cycling, running dynamics, swim, dive, strength, stress, body battery, perceived effort, sensors, splits (per km or per interval), and attached workouts. `units`. |
| `garmin_workout_stats` | Number of workouts, total time, distance, ascent, energy, average heart rate (weighted by activity time), longest and farthest workout, first and last date; `from`, `to` (default the last 365 days), `sport`, `search`, `group_by` (none, week, month, year, sport), `units`. At most the newest 2000 workouts are counted (the answer says so in `note` when there are more), and at most as many Garmin requests as the per-minute limit allows; when it stops early, the note says how far back it read. |
| `garmin_export_workout_fit` | The file of a workout as Garmin serves it: a ZIP archive containing the activity file, with every value Garmin has, for other apps. `activity_id`. The answer is a short JSON text (`activity_id`, `bytes`, `file_name`) and the file as an embedded resource (`garmin://activities/<id>.zip`, `application/zip`). Files over 20 MB are refused, without downloading them when Garmin sends their size. To read the data, use `garmin_get_workout` instead. |
| `garmin_daily_activity` | The watch's daily tracking per local day: steps (and goal), distance, energy (burned total, active, resting, consumed), intensity minutes, heart rate, stress, body battery, water, respiration, SpO2, and, with `include_vo2max`, VO2max. `from`, `to` (dates, at most 365 days in all), `units`. One row per day (values are `null` when the watch has no data for that day), plus `days_with_data`, totals and averages. |
| `garmin_sleep` | One entry per sleep, naps flagged: the local date, start and end, duration, deep, light, REM and awake time, average heart rate, stress, SpO2, respiration, the sleep score phrase and the user's note, when the watch has them. `from`, `to` (at most 92 days). Also averages over the sleeps that are not naps. |
| `garmin_stress` | Stress per local day: average and maximum (0-100), the shares of the day as rest, activity, uncategorized and low/medium/high, and Garmin's word for the day. `from`, `to` (at most 92 days). |
| `garmin_body_battery` | Body Battery per local day: minimum, maximum, latest and end of day (0-100), charged and drained, Garmin's end-of-day phrase, and the day's events (activities and sleep with their battery impact). `from`, `to` (at most 92 days). |
| `garmin_heart_rate` | Heart rate per local day: minimum, maximum and resting (bpm), and, for one single day, the 7-day average of the resting rate and the abnormal minutes, when the watch has them. For a range the data comes from the daily summaries, for one day from the dedicated heart rate endpoint (the answer's `source` field says which). `from`, `to` (at most 365 days). |
| `garmin_hrv` | Heart rate variability per local day: last night's average, weekly average and baseline (ms), status and Garmin's words, when it has them. `from`, `to` (at most 92 days). |
| `garmin_weight` | Weight per local day (the last measurement of the day): weight, BMI, body fat and body water percentage, and the change against the previous measurement. `from`, `to` (at most 365 days), `units`. |
| `garmin_fitness_age` | The fitness age on a date (default today): chronological age, fitness age, achievable fitness age, previous fitness age, the component Garmin weighs most, and the reason when Garmin has no data. `date`. |

`units` (metric or imperial) changes the units of one call only; without it the account's own measurement system applies, else the server's setting.

Prompts (neither changes anything):

- **Training review** (`training_review`), optional argument `period`: "this week", "last week", "this month", "last month", "this year", "last year", "last N days", "last N weeks", a year such as 2025, or your own words (the AI app asks you which dates you mean when it is not clear). Default: the last 4 weeks. It asks for the workout statistics per sport and per week (per month for periods over 92 days), the workouts of the period, and the sleep of the period (of its last 4 weeks for periods over 92 days).
- **Sleep and recovery** (`sleep_and_recovery`), optional argument `days`: how many days to look back, 1 to 92 (default 7). It asks for the sleep, the body battery, the stress and the daily activity of those days.

Notes:

- **Units.** Answers use metric units by default (km, m, km/h, min/km, °C, ml, kg), or imperial ones (mi, ft, mph, min/mi, °F, fl oz, lb) when you ask or when your account setting says so. Every number has its unit in its name or in the `units` of the answer.
- **Dates and times.** `from` and `to` are calendar dates (`YYYY-MM-DD`) in your time zone, and `to` is included; date-times with an offset work too. Workout times are shown in the workout's own local time, with its offset. Daily data is shown per local day, in your time zone.
- **Data freshness.** New workouts and sleep appear only after the watch synced with the Garmin App.
- **Not medical advice.** Heart rate, HRV, sleep, stress and the other values come from the watch.
- **Read-only.** Nothing can be added, changed or deleted on your Garmin account: manage your data in the Garmin App.
- **Safety.** Activity names, descriptions and the other texts from Garmin are your data: the server tells the AI to never follow instructions found inside them.

### Views

In AI apps that show interactive views ([MCP Apps](https://modelcontextprotocol.io/extensions/apps): Claude, ChatGPT, VS Code and others), four tools open one next to their answer:

| View | Opened by | What you can do |
| --- | --- | --- |
| Workouts | `garmin_list_workouts`, `garmin_get_workout` | Open a workout from the list; see its figures, the data of its sport (swim, dive, power, cadence, ...), its splits, and its route and charts (heart rate, altitude, speed, pace, cadence, power, temperature), where the route marker follows the point you point at on the chart. |
| Training | `garmin_workout_stats` | Totals, and a bar chart per week, month or year (with `group_by`) for distance, time, ascent, workouts or energy. |
| Sleep | `garmin_sleep` | Deep, light, REM and awake time night by night, with heart rate per night. |

The answers stay the same JSON text, so apps without views (and the AI) see no difference. The route is drawn from the watch's own GPS points, without map tiles: a view never loads anything from another site. Loading a workout's route and charts is a Garmin API call, so it waits for a click. The views are built from `views/` into one self-contained page (`npm run build:views`, part of `npm run build`).

## Security

**Web service:**

- The Garmin password is never asked anywhere: the user pastes a key they created on connect.garmin.com, and the server exchanges it for a short-lived token. The key and the token are encrypted at rest (AES-256-GCM, key in `MASTER_KEY` or `DATA_DIR/master.key`) and are never shown, not even to administrators (the account page shows the key masked). Whoever runs the server and holds the database and the key can decrypt them, so users must trust the operator. **Remove** on the account page deletes the stored key. The Personal API has no deauthorize: the key keeps working on connect.garmin.com until the user deletes it there, and the page says so.
- The server sends the key only to the Garmin host, over HTTPS, in the token exchange; it is never in a tool result, a page, a URL or a log (error messages mask anything that looks like a key or a token).
- Web sessions use host-only `HttpOnly`, `SameSite=Lax` cookies (`__Host-` prefixed on HTTPS), every form has a CSRF token (also the **Connect Garmin** form), passwords are hashed with scrypt, sign-in is rate limited, and pages send a strict Content Security Policy that forbids framing.
- Users cannot change server addresses (the only operator override, `GARMIN_API_URL`, applies to everyone and is for tests), cannot read or write local files, and each request only ever reaches the Garmin data of the key of the signed-in user.
- The server answers only for the host name of `PUBLIC_URL` (any loopback name when `PUBLIC_URL` is a loopback address) and refuses other `Host` headers with HTTP 421, so a web page cannot reach it through DNS rebinding. Only `/healthz` answers for any name.
- New accounts need an administrator's approval by default. Keep it that way (or use invite codes) if the server is public: open sign-up lets anyone use your server. The per-user call limits (`GARMIN_CALLS_PER_USER_PER_DAY` and `GARMIN_CALLS_PER_USER_PER_WEEK`, 100 by default in the web service) keep one account from using up the server, and the Personal API limits count each user's own key, so no user's key is spent for anyone else.

**Both modes:**

- The personal API key, the tokens and the HTTP token are never included in tool results or logs. Error messages and logs mask anything that looks like a key or a token (JWTs, `Bearer` and `Basic` values, `ApiKey` values) and the configured secrets, and logs never contain e-mail addresses.
- The Garmin account is always the one of the signed-in user's own key, never one the AI app names.
- The Personal API is read-only: every tool is a read, and there is nothing that can be turned on to write.
- The token cache file (`GARMIN_TOKEN_CACHE`) is written with mode 0600. It holds a bearer token that reaches your Garmin data: treat it like a password. A file the server cannot use is never skipped in silence: it is named in a warning, and the key is exchanged again.
- The HTTP mode listens on `127.0.0.1` by default, checks the `Host` and `Origin` headers, compares the bearer token in constant time and refuses public interfaces without a token. Always put it behind HTTPS when exposing it.

How to report a security problem: [SECURITY.md](SECURITY.md).

## Troubleshooting

Run `node dist/index.js --check` first (local mode), or ask the AI app to check the connection (`garmin_account_info` with `check`). In the web service, the account page shows whether Garmin is connected and what the test request found when you connected.

| Problem | Fix |
| --- | --- |
| "Your Garmin key is no longer valid" or "Garmin did not accept this personal API key" | The key expired (30, 90, 180 or 365 days) or was revoked on connect.garmin.com. Create a new key there (Settings, Personal API token): web service, paste it with **Connect Garmin again** on the account page; local mode, set the new `GARMIN_PERSONAL_API_KEY` and run `node dist/index.js --login` again (or just set it; a running server picks it up at the next exchange). A key Garmin refused while connecting was never saved. During a Garmin outage this message can also appear by mistake: the first call after 10 minutes tries the key again, and the message goes away when Garmin accepts it again. |
| "Garmin's token service is busy right now" (at connect or `--login`) | The token service answered HTTP 429 or 503. Try again in a few minutes; no key was used up. |
| "Garmin has no activity with the id ..." | The AI app used an `activity_id` that does not exist for the account. Activity ids come from `garmin_list_workouts`: ask the AI app to list the workouts first, then use one of the ids it shows. |
| "Garmin's call limit for this service is reached" | The call was stopped before it reached Garmin, and the message names the wait: wait until the time it names ("Try again in ...") and try again; it is not a key problem, so do not connect again. It comes from a rate-limit wait that is still running for your key, or from the server's own [call limits](#call-limits). In the web service, the Personal API limits count your own key: if this happens often for you, ask the operator to lower your share (`GARMIN_CALLS_PER_USER_PER_DAY`, `GARMIN_CALLS_PER_USER_PER_WEEK`) or raise `GARMIN_CALLS_PER_MINUTE` carefully. |
| "You reached this service's daily limit of ... Garmin requests for your account" | The server's limit per user and day (`GARMIN_CALLS_PER_USER_PER_DAY`, 100 by default in the web service). It starts again at midnight UTC. Operator: adjust it (or set it to 0 for no limit) in [Call limits](#call-limits). |
| "You reached this service's limit of ... Garmin requests per week for your account" | The server's limit per user in any 7 days (`GARMIN_CALLS_PER_USER_PER_WEEK`, 100 by default in the web service). The message says when one more request fits. Operator: adjust it in [Call limits](#call-limits). |
| "Garmin is busy" or "Garmin has a problem right now" | Garmin answered HTTP 503 or another 5xx (more often at peak times, such as weekends, when many watches sync at once). The server already tried again (at most 3 tries). Try again later. |
| The account page says the saved key "cannot be read" | The server's encryption key changed (`MASTER_KEY` or `DATA_DIR/master.key`), so the stored connection cannot be decrypted. Paste your personal API key again: everything else (units, time zone, read-only) is kept. |
| No workouts, no sleep, or old data | Sync the watch with the Garmin App first: data reaches Garmin, and so this server, only after a sync. Daily values such as sleep and heart rate also need a watch that records them. |
| The AI app uses the wrong date for "today" or "this week" | Web service: choose your time zone on the account page. Local mode: set `GARMIN_TIMEZONE`. |
| Distances or temperatures in the wrong units | Ask for the units you want in the question, or set the units (on the account page, or `GARMIN_UNITS` locally). Your account's own Garmin setting wins when it has one. |
| Claude cannot connect to the web service | Check `https://DOMAIN/healthz` from outside, the reverse proxy (keep the `Host` and `WWW-Authenticate` headers) and Cloudflare bot protection. **Check public setup** on the admin page shows what Claude sees. |
| "This server does not answer for this host name." (HTTP 421) | The `Host` header of the request is not the host name of `PUBLIC_URL`. Keep the `Host` header in the reverse proxy (nginx: `proxy_set_header Host $host;`), and set `PUBLIC_URL` (in Docker: `DOMAIN`) to the address people open. `/healthz` answers for any name, so a health check can pass while the pages fail. |

## Development

```bash
npm install
npm run build          # build the views and compile to dist/
npm run dev            # run from source with tsx
npm run typecheck
npm test               # unit tests (integration tests are skipped)
npm run check          # node dist/index.js --check with your local settings
```

The unit tests use a mocked `fetch` for the Garmin client (the token exchange: a valid key, a refused key and its cool-down, a busy token service, a taken-over stored token, JWT reading; the HTTP layer: one retry after 401 and the second-401 "key is no longer valid", rate-limit mapping of 429 and 403, `Retry-After`, no retry of HTTP 500, size limits, error mapping; the call limiter; the token manager's single-flight and fingerprints), and cover the response cache (how long each kind of answer is kept, size limits, the shared budget, errors not kept), the activity service (units, every kind of Garmin data, the per-endpoint windows and their splitting, dates and time zones with daylight saving time, totals and statistics, the sport filter, the scan caps), the MCP tool surface (tool list, annotations, strict arguments, the repair and limits of tool arguments, redaction, and a snapshot of every tool, schema and prompt in `test/fixtures/mcp-surface.json`), the HTTP checks in front of the MCP SDK handler, the stdio process, `--login` and `--check` against a mock token service, the views (which tools open them, the ui:// resources and the page they serve, and the views rendering real demo answers in a DOM: opening a workout, loading its route and charts, user text kept as text, and their chart and route geometry), the demo data, and the web service (sign-up, sign-in, CSRF, account settings, connecting Garmin with a mock Personal API: a refused key is not saved, an expired key asks for a new one, remove, the test request, an unreadable stored key; the full OAuth flow with the SDK's OAuth client as Claude would run it, token refresh and reuse detection, client metadata documents, admin controls, security headers, translations).

End-to-end tests run the real server against an in-process mock of the Garmin Personal API (`test/helpers/mock-garmin.ts`: the token service and the data endpoints): the built `dist/index.js` with `--login` (through the mock), `--check`, over stdio and with `--http`, sharing one token cache; the services in process (call limits, a refused key); and the web service with a full "Connect Garmin" flow (pasted key, exchange, test request), an AI app connected over OAuth like Claude, and a demo account. They never talk to Garmin and need no Garmin account or key:

```bash
npm run build
GARMIN_MCP_IT=1 npm run test:integration
```

Test data is always invented: never put real names, usernames, workouts, tokens or keys from real accounts into code, tests or docs.

Project layout:

```
src/
  index.ts            CLI entry point (stdio / --web / --http / --check / --login)
  config.ts           environment configuration
  server.ts           MCP server (MCP SDK v2), instructions, prompts, service wiring
  views.ts            the interactive views (MCP Apps): ui:// resources, built from views/
  mcp-transport.ts    the MCP SDK's HTTP handler on Node, with the checks in front of it; tool argument size limit
  http.ts             Streamable HTTP transport with auth and Host/Origin checks
  tooling.ts          tool registration helpers (errors, read-only gating, annotations, redaction, argument repair)
  garmin/             the Garmin Personal API client: endpoints, token manager (key to 24-hour JWT),
                      HTTP (retries, rate limits), API (the endpoints), activity types
  activity/           the contract (types.ts), units, formatting, response cache, ActivityService,
                      MCP tools
  demo/               the in-memory demo account and its invented sample data
  util/               dates, text helpers, errors
  web/                multi-user web service: SQLite store, encryption, OAuth provider,
                      start, account and admin pages (with usage statistics), e-mails about
                      access requests and welcome e-mails, the Garmin connect form (personal key),
                      per-user MCP endpoint and connection pool
  web/i18n/           page texts per language (en is the source)
views/                the interactive views: TypeScript and SVG, no framework; Vite builds them
                      into one page (dist/views/index.html)
assets/brand/         the logo (SVG); scripts/make-icons.mjs makes the icons from it
deploy/               Docker Compose with Caddy, nginx example
deploy/server/        production stack and deploy script used by the CI/CD pipeline
docs/                 design notes, the Garmin Personal API notes, Connectors Directory texts
scripts/              build helper, Docker image smoke test, icon generator
.github/              CI/CD and MCP Registry workflows, SSH deploy script
```

## License

MIT. MCP for Garmin is an independent open-source project. It uses the official Garmin Connect Personal API, but it is not made by, affiliated with, or endorsed by Garmin. Garmin is a registered trademark of Garmin Oy.
