# Deployment

## 1. Requirements

| Component | Requirement |
|---|---|
| Node.js | **24 LTS recommended**, minimum 22 (`engines.node >= 22`) |
| npm | Bundled with Node |
| Chromium/Chrome | Puppeteer downloads Chrome during `npm ci`; system Chromium is supported via `PUPPETEER_EXECUTABLE_PATH` |
| ffmpeg | Bundled by `ffmpeg-static`; no system ffmpeg required |
| sharp | Prebuilt libvips binaries; no ImageMagick required |
| OS | Linux (recommended), Windows, or macOS |
| Disk | At least 1 GB free; media cache is capped by `CACHE_MAX_BYTES` |
| RAM | 1 GB minimum, 2 GB recommended (Chromium + media processing) |

Only **one process per WhatsApp account**. Do not run multiple replicas,
containers or PM2 cluster workers against the same `AUTH_DATA_PATH`.

## 2. Local installation

```bash
npm ci
cp .env.example .env          # Windows: copy .env.example .env
# edit .env - set ADMIN_NUMBERS, quota, modes, etc.
npm test
npm start
```

`npm start` creates directories, runs migrations automatically and prints a QR
code. Scan it from **WhatsApp → Linked devices → Link a device**. The session is
stored in `.wwebjs_auth/`; keep that directory to avoid re-scanning.

Useful scripts:

```bash
npm run migrate   # apply migrations only, then exit
npm test          # node:test acceptance suite
npm run dev       # node --watch
npm run audit   # production dependency audit (may exit non-zero; see README)
```

### NSFW model (enabled by default)

The bot refuses to start unscreened when `NSFW_FILTER_ENABLED=true` and the
classifier cannot load. The quantized ONNX weights are included in the
repository at `models/nsfw/nsfw_image_detection_26_quantized_model.onnx`, next
to `models/nsfw/labels.json`. If you use an archive that omits large files, put
the same two files there or download them manually:

```bash
# the upstream copy is behind a Hugging Face gate
huggingface-cli download Falconsai/nsfw_image_detection_26 \
  --include "*.onnx" --local-dir models/nsfw
# rename the file if the download uses a different name
```

See `models/nsfw/README.md` for the expected file name, SHA-256, license and the
2026 label-order warning (`0 = nsfw, 1 = normal`).

To run without the filter, explicitly set `NSFW_FILTER_ENABLED=false`. The
startup log then warns that visual media will not be screened. Do not disable it
silently on a public bot.

### Pairing code instead of QR

Set in `.env`:

```dotenv
PAIRING_NUMBER=9665XXXXXXXX
```

The bot calls `requestPairingCode` and prints an 8-character code. Enter it in
**WhatsApp → Linked devices → Link with phone number**.

### First-run checklist

1. `ADMIN_NUMBERS` contains your number with country code, digits only.
2. `DEFAULT_GROUP_MODE` is `COMMAND_ONLY` unless you want automatic conversion.
3. `DEFAULT_DAILY_QUOTA` and rate limits match your expected traffic.
4. `ENABLE_HTTP` is true if you use Docker health checks or monitoring.
5. `data/` and `.wwebjs_auth/` are on persistent storage.
6. `models/nsfw/nsfw_image_detection_26_quantized_model.onnx` and
   `models/nsfw/labels.json` exist, and `/readyz` reports
   `nsfw_model_ready: true`.
7. Send a test image in DM, then a group with `#mode auto` (as group admin).
8. Send a known-safe image and confirm it becomes a sticker. A held image should
   produce the Arabic review notice and an admin DM.

## 3. Docker

The included `Dockerfile` is a two-stage build:

- **deps**: `npm ci --omit=dev` with `PUPPETEER_SKIP_DOWNLOAD=true`.
- **runtime**: Node 24 slim + Debian `chromium`, emoji/liberation fonts and
  `tini`; runs as the unprivileged `node` user.

### Compose (recommended)

```bash
cp .env.example .env
# edit .env (ADMIN_NUMBERS, PAIRING_NUMBER, quota, NSFW...)
docker compose up -d --build
docker compose logs -f sticker-bot
```

The `.env` file is read from the host by Compose and is **not** baked into the
image (`.dockerignore` excludes it). Upload it next to `docker-compose.yml`, or
set the same variables in your hosting panel.

Scan the QR code from the logs, or configure `PAIRING_NUMBER` first to receive a
pairing code instead.

Volumes:

- `sticker-data` → `/app/data` (SQLite, media cache, temp files)
- `sticker-auth` → `/app/.wwebjs_auth` (WhatsApp session)
- `sticker-logs` → `/app/logs` (dedicated `errors.log`)

Back up all three volumes. Never run `docker compose down -v` unless you intend
to delete the session, database, media cache and logs. To reset only the session,
stop the bot, remove the auth volume, and start again:

```bash
docker compose down
docker volume rm sticker_sticker-auth
docker compose up -d
```

(The exact volume name is `<project>_sticker-auth`; check
`docker volume ls`.)

### Import a pre-built image (no build on the server)

If the image was built elsewhere and exported with `docker save`:

```bash
docker load -i sticker-bot-1.0.0.tar.gz
cd /www/wwwroot/whatsapp-sticker
docker compose -f docker-compose.image.yml up -d
```

`docker-compose.image.yml` uses `image: whatsapp-sticker-bot:1.0.0` and has no
`build:` section, so Docker will never try to rebuild or pull it. The image must
exist locally and `.env` must be next to the compose file.

### Build on the server instead (small upload)

If uploading a 1.3 GB image is slow, upload only the source and the 87 MB NSFW
model, then build on the server:

```bash
cd /www/wwwroot/whatsapp-sticker
docker compose up -d --build
```

This uses the normal `docker-compose.yml` and the `Dockerfile` in the project.
The first build takes several minutes; later builds reuse cached layers.

#### NSFW model in Docker

The build copies `models/` into the image. Two supported options:

1. **Bake the weights in** — place
   `models/nsfw/nsfw_image_detection_26_quantized_model.onnx` in the build
   context before `docker compose build`. The image grows by ~87 MB.
2. **Mount the weights** — leave the `.onnx` out of the image, then uncomment
   the `./models/nsfw:/app/models/nsfw:ro` volume in `docker-compose.yml` (or add
   `-v "$PWD/models/nsfw:/app/models/nsfw:ro"` to `docker run`). The host
   directory must contain both the `.onnx` file and `labels.json`.

If neither is present, the container exits with a fatal NSFW initialization
error. Set `NSFW_FILTER_ENABLED=false` only if you intentionally want to run
without screening.

### Docker run without Compose

```bash
docker build -t whatsapp-sticker-bot:1.0.0 .
docker run -d \
  --name sticker-bot \
  --restart unless-stopped \
  --env-file .env \
  -e NODE_ENV=production \
  -e PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium \
  -e CHROME_NO_SANDBOX=true \
  -e DATA_DIR=/app/data \
  -e AUTH_DATA_PATH=/app/.wwebjs_auth \
  -v sticker-data:/app/data \
  -v sticker-auth:/app/.wwebjs_auth \
  -v sticker-logs:/app/logs \
  -e LOG_PRETTY=false \
  -e LOG_ERROR_FILE=/app/logs/errors.log \
  --shm-size=1g \
  -p 3000:3000 \
  whatsapp-sticker-bot:1.0.0
```

Container notes:

- `CHROME_NO_SANDBOX=true` is required in most containers. Prefer a non-root
  user over disabling the sandbox when possible.
- Keep `shm_size` at 1 GB to avoid Chromium crashes. The host should have at
  least **2 GB RAM and 2 vCPU** free for Chromium + ONNX + sharp; 1 GB may OOM.
- `LOG_PRETTY=false` must stay set: `pino-pretty` is a devDependency and is not
  installed in the production image.
- `stop_grace_period` (Compose) is 45s, longer than `SHUTDOWN_DEADLINE_MS`, so
  in-flight work can be released cleanly.
- Do not scale this service. `deploy.replicas > 1` is unsupported.
- `/metrics` has no authentication. Keep port 3000 on a private network or
  protect it with a reverse proxy/firewall.
- Platforms that inject `PORT` instead of `HTTP_PORT` are supported: `PORT` is
  used as a fallback. Persistent disks/volumes are mandatory for `/app/data`,
  `/app/.wwebjs_auth` and `/app/logs`, otherwise a redeploy loses the database,
  WhatsApp session and error log.

### Measured container resource usage

![Container resource usage](../assets/screenshots/container-resources.svg)

Measured on a live aaPanel host while the bot was connected to WhatsApp:

| Resource | Measured value |
|---|---|
| Container state | `sticker-bot` — Up (healthy) |
| CPU (idle) | **~4.6%** |
| RAM (idle) | **~964 MB** (host: 15.54 GB) |
| Docker image | **2.665 GB** |
| Volumes (fresh install) | **~60 MB** |
| Recommended host | **2 GB RAM, 2 vCPU, 10 GB disk** minimum |

Actual RAM grows with concurrent jobs (Chromium + one ONNX worker per process)
and disk grows with the media cache. `CACHE_MAX_BYTES` defaults to 2 GB, so plan
for that plus the database and WhatsApp auth data. Check live usage with:

```bash
sudo docker stats --no-stream sticker-bot
sudo docker system df
```

## 4. systemd (Linux VM/bare metal)

Create a dedicated user and copy the project to `/opt/sticker-bot`:

```bash
sudo useradd --system --create-home --shell /usr/sbin/nologin sticker
sudo mkdir -p /opt/sticker-bot
sudo chown -R sticker:sticker /opt/sticker-bot
```

Install dependencies as that user:

```bash
sudo -u sticker bash -c 'cd /opt/sticker-bot && npm ci --omit=dev'
sudo -u sticker cp /opt/sticker-bot/.env.example /opt/sticker-bot/.env
sudo -u sticker nano /opt/sticker-bot/.env
```

`/etc/systemd/system/sticker-bot.service`:

```ini
[Unit]
Description=WhatsApp Sticker Bot
Documentation=file:///opt/sticker-bot/README.md
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=sticker
Group=sticker
WorkingDirectory=/opt/sticker-bot
Environment=NODE_ENV=production
EnvironmentFile=/opt/sticker-bot/.env
ExecStart=/usr/bin/node /opt/sticker-bot/src/index.mjs
Restart=always
RestartSec=5
KillSignal=SIGTERM
TimeoutStopSec=60
LimitNOFILE=65535
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ReadWritePaths=/opt/sticker-bot/data /opt/sticker-bot/.wwebjs_auth

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now sticker-bot
sudo journalctl -u sticker-bot -f
```

If you use system Chromium, install it and set
`PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium`. If you let Puppeteer download
Chrome, make sure the service user's cache directory is writable
(`~/.cache/puppeteer`).

## 5. Windows autostart (Task Scheduler)

The bot can start hidden at user logon through a per-user scheduled task. It
needs no administrator rights and no stored password, and it keeps exactly one
instance per WhatsApp account.

```powershell
# From a normal PowerShell window in the project root.
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\install-startup.ps1
Start-ScheduledTask -TaskName 'WhatsApp Sticker Bot'
```

Check the task, process, readiness and log:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\status-startup.ps1
Get-Content logs\sticker-bot.log -Tail 20
```

The task:

- starts 30 seconds after logon (`-DelaySeconds` changes this);
- runs `node src/index.mjs` through `wscript.exe` with no console window;
- redirects output to `logs\sticker-bot.log` and rotates it at about 10 MB;
- restarts the bot up to 3 times, one minute apart, if it exits with an error;
- refuses to start a second instance while the task is running.

> Do not run `npm start` while the scheduled task is active: two clients on
> the same WhatsApp session conflict. Use `Start-ScheduledTask` to start and
> `scripts\windows\stop-startup.ps1` to stop.

`Stop-ScheduledTask` alone only terminates the `wscript` wrapper. The stop
script also kills the bot process tree (Node and Chromium) using the PID from
`/healthz`:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\stop-startup.ps1
```

Remove the task (data, session and logs are kept):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\uninstall-startup.ps1
```

Windows caveats:

- Only one process per WhatsApp account. Never create two tasks or run a manual
  copy alongside the scheduled task.
- Keep `data\` and `.wwebjs_auth\` out of OneDrive sync, or exclude them. Live
  SQLite files must not be synchronized while the bot is writing.
- The task runs only while the user is logged on. For boot-time operation
  without a session, wrap the bot as a Windows service (for example NSSM) or
  use Docker.

## 6. PM2

```bash
npm install -g pm2
```

`ecosystem.config.cjs` in the project root:

```js
module.exports = {
  apps: [
    {
      name: 'sticker-bot',
      script: 'src/index.mjs',
      cwd: __dirname,
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_restarts: 20,
      restart_delay: 5000,
      kill_timeout: 45000,
      time: true,
      env: { NODE_ENV: 'production' },
    },
  ],
};
```

```bash
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup
pm2 logs sticker-bot
```

**Never** use `instances: 'max'` or cluster mode: it would create multiple
WhatsApp clients and duplicate job workers.

## 7. Reverse proxy and monitoring

- `/healthz` is a liveness probe and is cheap.
- `/readyz` returns 503 until SQLite is writable **and** WhatsApp is connected.
  Use it for container readiness, but allow a long `start_period` (first login
  can take minutes).
- `/metrics` is Prometheus text format.

The server has no authentication. Bind it to `127.0.0.1`:

```dotenv
HTTP_HOST=127.0.0.1
```

or restrict the port with a firewall/reverse proxy. Example nginx location:

```nginx
location /sticker/ {
    proxy_pass http://127.0.0.1:3000/;
    allow 10.0.0.0/8;
    deny all;
}
```

Suggested alerts:

- `sticker_bot_ready == 0` for more than 10 minutes
- `sticker_bot_jobs{state="dead"} > 0`
- `sticker_bot_jobs{state="queued"}` growing for more than 30 minutes
- `sticker_bot_dead_total` increasing

## 8. Upgrades

1. Read the release notes and back up `data/` and `.wwebjs_auth/`.
2. Stop the bot gracefully (`systemctl stop`, `pm2 stop`, or
   `docker compose down`).
3. Update `package.json` pins **exactly** (no `^`).
4. Run:

   ```bash
   npm ci
   npm test
   npm run migrate
   ```

5. Start the bot and check `/readyz` and logs.
6. If the upgrade fails, restore the previous `package-lock.json` and database
   backup, then `npm ci`.

Never upgrade `whatsapp-web.js` without re-checking audio-sticker capability and
manually testing media sends; it tracks WhatsApp Web internals.

## 9. Scaling and multiple accounts

- Vertical scaling is fine: increase `WORKER_CONCURRENCY` (bounded by CPU/RAM)
  and keep `MAX_INFLIGHT_PER_USER` small.
- For a second WhatsApp account, use a **separate copy** with its own
  `DATA_DIR`, `AUTH_DATA_PATH`, `CLIENT_ID`, `HTTP_PORT` and process/container.
- Sharing one SQLite database between processes is unsupported for this bot
  because each process has its own scheduler and WhatsApp client.
- SQLite handles the load easily at the intended scale (tens of jobs/minute).

## 10. Operational checklist

- [ ] `.env` permissions restricted (`chmod 600`) and excluded from git.
- [ ] Persistent volumes for `data/` and `.wwebjs_auth/`.
- [ ] Graceful stop timeout ≥ 45s.
- [ ] Health checks configured with a generous startup period.
- [ ] Log rotation enabled (Docker json-file limits are preset; PM2/systemd use
      journald or pm2-logrotate).
- [ ] Disk usage and media cache size monitored.
- [ ] `ADMIN_NUMBERS` receives dead-letter alerts.
- [ ] Backups tested by restoring into a temporary directory.

## 11. Landing page (GitHub Pages)

The `site/` directory is a dependency-free static site. It is deployed by
`.github/workflows/pages.yml` when `site/` changes on `main`.

1. Push the repository to GitHub.
2. Open **Settings → Pages** and set **Source** to **GitHub Actions**.
3. Run **Actions → Deploy landing page → Run workflow** (or push to `main`).
4. Open `https://<owner>.github.io/whatsapp-sticker/`.

If the repository name or owner changes, update the canonical URL, Open Graph
image URLs and `site/sitemap.xml`. The public bot number and group invite link
are in `site/index.html` and `README.md`; update both when they change.
