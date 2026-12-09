# Panel

The House's breaker panel: every app in [Arcane](https://getarcane.app) on one page, with a switch for each.

Each tile shows:

- **Status:** running, partly running or stopped, with containers up/total
- **CPU and memory**, live from Arcane
- **Update available** when Arcane's update check finds newer images
- **Switches:** Open, Start/Stop, Restart, Update (pull and redeploy)

Panel talks only to Arcane's API, so it never needs the Podman/Docker socket. The Arcane API key stays on the server and never reaches the browser.

## Run it on the box

1. In Arcane, go to **Settings → API Keys** and create a key for Panel.
2. In Arcane, make a new project called `panel` (it lands in `~/stacks/panel`) and paste in `compose.yaml` from this repo.
3. In the project's `.env`, add `ARCANE_API_KEY=arc_…`.
4. Deploy, then open the port: `sudo firewall-cmd --permanent --add-port=8090/tcp && sudo firewall-cmd --reload`
5. Go to http://192.168.4.25:8090

Every push to `main` builds `ghcr.io/nickmackenzie1/panel:latest`, and Arcane's auto-update picks it up. The first time it builds, make the package public under GitHub → Packages → panel → Settings, or log Arcane into ghcr.

## Settings

| Variable | Default | What it does |
| --- | --- | --- |
| `ARCANE_URL` | `http://host.containers.internal:3552` | Where Arcane is |
| `ARCANE_API_KEY` | — | Required |
| `ARCANE_ENV_ID` | `0` | Arcane environment (0 = local) |
| `LINK_HOST` | — | Host for Open links built from published ports, e.g. `192.168.4.25` |
| `PANEL_HIDE` | — | Comma-separated project names to leave off |
| `PANEL_PASSWORD` | — | Turns on a password prompt (any username) |
| `PANEL_ACTIONS` | `true` | `false` makes Panel view-only |
| `PANEL_TITLE` | `Panel` | Page title |

## Links and icons

Panel uses whatever Arcane knows about a project. To give a tile a proper link and icon, add an `x-arcane` block at the top level of that app's compose file:

```yaml
x-arcane:
  icon: immich
  urls:
    - https://immich.mackenzie.house
```

Icon names come from the [selfh.st icons](https://selfh.st/icons/) set. If a project has no `urls`, Panel links to its lowest published port on `LINK_HOST`.

## Develop

```sh
ARCANE_URL=http://192.168.4.25:3552 ARCANE_API_KEY=arc_… LINK_HOST=192.168.4.25 node server.js
```

No dependencies, just Node 20 or newer. Works with Arcane v3 (`/api/agents/…`) and older releases (`/api/environments/…`); it detects which one on first request.
