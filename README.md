# Panel

The House's breaker panel: every app in [Arcane](https://getarcane.app), on every machine, on one page, with a switch for each.

- **Tiles** for every Arcane project, grouped by their Arcane tag: real icon, name and description, status, live CPU and memory graphs, 30 days of uptime, update badge, and Open / Start / Stop / Restart / Update / Logs
- **Fill in details** finds each app's icon (from the [selfh.st](https://selfh.st/icons/) catalog, matched on its image name), proper name, a short description, group, the right link and whether it belongs on the family page. Ollama fills the gaps. You review every suggestion before it's applied
- **Is it actually working?** Panel checks each app's link every minute, so "container up but not answering" shows up as trouble
- **Machine health** for each Arcane environment: CPU, memory, disk and GPU
- **Update all** redeploys every app that has an update, one at a time
- **Edit mode** to pin, reorder, regroup, and choose what shows on the family page
- **Service cards** for Ollama (loaded model, GPU memory), WireGuard (who's connected) and Synology Hyper Backup (last run, result)
- **Phone alerts** through [ntfy](https://ntfy.sh): app down and back up, updates available, disk nearly full, backup failed or late
- **`/family`**: a simple page of app doors for the household, no switches
- **`/tv`**: a big-text, read-only screen with a clock for the TV or a kitchen tablet

- **Models page** (`/models`): what's in Ollama, which new local models came out, and whether each one runs on the box

Panel only talks to Arcane's API (and the optional services above). It never needs the Podman or Docker socket, and every key and password stays on the server.

## Run it on the box

1. In Arcane, create an API key for Panel.
2. In Arcane, make a project called `panel` (it lands in `~/stacks/panel`) and paste in `compose.yaml`.
3. Put your secrets in the project's `.env`:
   ```
   ARCANE_API_KEY=arc_…
   PANEL_PASSWORD=…
   FAMILY_PASSWORD=…
   NTFY_URL=https://ntfy.sh/house-some-long-random-words
   WG_PASSWORD=…
   DSM_USER=panel
   DSM_PASSWORD=…
   ```
4. Deploy, then open the port: `sudo firewall-cmd --permanent --add-port=8090/tcp && sudo firewall-cmd --reload`
5. Go to http://192.168.4.25:8090 (family page at `/family`, TV at `/tv`).

Every push to `main` builds `ghcr.io/nickmackenzie1/panel:latest`, and Arcane's auto-update picks it up. After the first build, make the package public under GitHub → Packages → panel → Settings, or sign Arcane in to ghcr.

## Settings

| Variable | Default | What it does |
| --- | --- | --- |
| `ARCANE_URL` | `http://host.containers.internal:3552` | Where Arcane is |
| `ARCANE_API_KEY` | — | Required |
| `ARCANE_ENVS` | all | Which Arcane environments to show, as `id:Name:linkHost`, comma-separated, e.g. `0:Box:192.168.4.25,2:NAS:192.168.4.21` |
| `LINK_HOST` | — | Host for Open links on the local environment when a project has no `x-arcane` urls |
| `PANEL_HIDE` | — | Project names to leave off, comma-separated |
| `PANEL_PASSWORD` | — | Password for the main page (any username) |
| `FAMILY_PASSWORD` | — | Password for `/family` and `/tv` (the main password works too). Unset = open |
| `PANEL_ACTIONS` | `true` | `false` makes Panel view-only |
| `PANEL_TITLE` | `Panel` | Page title |
| `POLL_SECONDS` | `60` | How often links are checked and uptime recorded |
| `NTFY_URL` | — | ntfy topic URL. Turns on alerts |
| `NTFY_TOKEN` | — | ntfy access token, if your topic needs one |
| `ALERT_DOWN_AFTER` | `2` | Failed checks in a row before a "down" alert |
| `ALERT_UPDATES` | `true` | Alert when an app has an update |
| `DISK_ALERT_PERCENT` | `90` | Disk alert threshold |
| `OLLAMA_URL` | — | e.g. `http://host.containers.internal:11434`. Shows the Ollama card and lets Fill in details write descriptions |
| `OLLAMA_MODEL` | loaded model | Model for Fill in details. Defaults to whichever model is already loaded, so it doesn't push qwen3:8b out of GPU memory |
| `WG_URL`, `WG_USER`, `WG_PASSWORD` | —, `admin`, — | wg-easy v15 web UI and login (2FA must be off for that account) |
| `DSM_URL`, `DSM_USER`, `DSM_PASSWORD` | — | Synology for Hyper Backup status, e.g. `http://192.168.4.21:5000`. Use a separate account without 2-step verification |
| `BACKUP_MAX_AGE_HOURS` | `36` | A backup older than this counts as late |

## Models page

Go to **Models** at the top of Panel.

- **The box:** GPU memory, free RAM and free disk, live from Arcane and Ollama. Arcane doesn't report the RX 580, so GPU memory comes from `HW_VRAM_GB` (8 by default).
- **Installed:** everything in Ollama with its size, when it was pulled and when Panel last saw it loaded (Ollama doesn't record "last used" itself, so this starts when Panel does). Delete frees the space.
- **New models:** once a day Panel checks Hugging Face (GGUF uploads from unsloth, bartowski, ggml-org, LM Studio and official model makers) and the Ollama library. Each card has:
  - a 2–3 sentence summary written by your own Ollama from the model card only. Panel checks every sentence against the card and drops any with a number, benchmark or comparison the card doesn't contain
  - a verdict for the box: **Fits in GPU**, **Runs with RAM offload** or **Too big**, worked out from each file's size against GPU memory plus free RAM. Mixture-of-experts models count as fine with RAM offload, since only a few billion parameters work per token
  - the best file for the box, its size, and the exact `ollama run hf.co/...` or `ollama pull` command, plus a Pull button with progress
  - size (total and active parameters), context length, whether it reads images, license, a link, and "Upgrade over …" when it's a newer version of something you have
- Abliterated/uncensored models and fine-tunes from small accounts are skipped unless you tick the boxes at the bottom of the page.

Panel makes about 20–60 requests to Hugging Face a day and caches everything in `/data/models.json`. **Check now** works at most every 30 minutes.

| Variable | Default | What it does |
| --- | --- | --- |
| `HW_VRAM_GB` | `8` | GPU memory (used when Arcane doesn't report the GPU) |
| `HW_GPU_NAME` | `AMD RX 580 (Vulkan)` | Shown on the page |
| `HW_RAM_GB`, `HW_DISK_GB`, `HW_THREADS` | `64`, `930`, `16` | Used when Arcane's live numbers aren't available |
| `HW_RESERVE_GB` | `12` | RAM kept for the other apps when there are no live numbers |
| `HF_TOKEN` | — | Optional Hugging Face token (higher rate limits) |
| `MODELS_HF_AUTHORS` | unsloth, bartowski, ggml-org, … | Hugging Face accounts to check |
| `MODELS_LOOKBACK_DAYS` | `45` | How far back counts as "new" |
| `MODELS_CHECK_HOURS` | `24` | How often to check |
| `MODELS_SUMMARY_MODEL` | loaded model | Which Ollama model writes the summaries |

## Links, icons and groups

The easy way: click **Fill in details** (it appears whenever an app is missing an icon, description or link, and under Edit). Panel looks each app up and shows what it found; untick anything you don't want and click Apply. You can change any single app later with Edit, then Details.

Panel also uses what Arcane knows. Add an `x-arcane` block at the top level of an app's compose file for a proper icon and link:

```yaml
x-arcane:
  icon: immich
  urls:
    - https://immich.mackenzie.house
```

Icon names come from [selfh.st icons](https://selfh.st/icons/). Groups come from each project's first Arcane tag (tag them in Arcane, e.g. `media`, `ai`, `infra`), or set one per app in Panel's Edit mode.

## Machines

Panel shows every Arcane environment. To add the Synology, install the Arcane agent there and add it in Arcane as a new environment; it shows up in Panel by itself. Use `ARCANE_ENVS` to rename machines or set the host for their Open links.

## Alerts with ntfy

The quickest route: install the ntfy app on your phone, subscribe to a topic with a long random name, and set `NTFY_URL=https://ntfy.sh/<that-topic>`. To keep it all in the House, run ntfy on the box instead and reach it over the VPN. The **Test alert** link at the bottom of Panel sends a test message.

## Data

Settings (order, pins, groups, family list, names, icons and descriptions), uptime history, alert state and a cached copy of the icon catalog live as JSON in `/data` (the `panel-data` volume).

## Develop

```sh
ARCANE_URL=http://192.168.4.25:3552 ARCANE_API_KEY=arc_… LINK_HOST=192.168.4.25 DATA_DIR=./data node server.js
```

No dependencies, just Node 22 or newer. Works with Arcane v3 (`/api/agents/…`) and older releases (`/api/environments/…`).
