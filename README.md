<div align="center">
  <h1>@cyanheads/noaa-spaceweather-mcp-server</h1>
  <p><b>Query NOAA SWPC storm scales, Kp index, aurora forecasts, solar wind, solar activity, HF absorption, and alerts via MCP. STDIO or Streamable HTTP.</b>
  <div>7 Tools</div>
  </p>
</div>

<div align="center">

[![Version](https://img.shields.io/badge/Version-0.6.1-blue.svg?style=flat-square)](./CHANGELOG.md) [![License](https://img.shields.io/badge/License-Apache%202.0-orange.svg?style=flat-square)](./LICENSE) [![Docker](https://img.shields.io/badge/Docker-ghcr.io-2496ED?style=flat-square&logo=docker&logoColor=white)](https://github.com/users/cyanheads/packages/container/package/noaa-spaceweather-mcp-server) [![MCP SDK](https://img.shields.io/badge/MCP%20SDK-^2.5.0-green.svg?style=flat-square)](https://modelcontextprotocol.io/) [![npm](https://img.shields.io/npm/v/@cyanheads/noaa-spaceweather-mcp-server?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@cyanheads/noaa-spaceweather-mcp-server) [![TypeScript](https://img.shields.io/badge/TypeScript-^7.0.2-3178C6.svg?style=flat-square)](https://www.typescriptlang.org/) [![Bun](https://img.shields.io/badge/Bun-v1.4.4-blueviolet.svg?style=flat-square)](https://bun.sh/)

</div>

<div align="center">

[![Install in Claude Desktop](https://img.shields.io/badge/Install_in-Claude_Desktop-D97757?style=for-the-badge&logo=anthropic&logoColor=white)](https://github.com/cyanheads/noaa-spaceweather-mcp-server/releases/latest/download/noaa-spaceweather-mcp-server.mcpb) [![Install in Codex](https://img.shields.io/badge/Install_in-Codex-000000?style=for-the-badge&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyByb2xlPSJpbWciIHZpZXdCb3g9IjAgMCAyNCAyNCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48dGl0bGU%2BT3BlbkFJPC90aXRsZT48cGF0aCBmaWxsPSJ3aGl0ZSIgZD0iTTIyLjI4MTkgOS44MjExYTUuOTg0NyA1Ljk4NDcgMCAwIDAtLjUxNTctNC45MTA4IDYuMDQ2MiA2LjA0NjIgMCAwIDAtNi41MDk4LTIuOUE2LjA2NTEgNi4wNjUxIDAgMCAwIDQuOTgwNyA0LjE4MThhNS45ODQ3IDUuOTg0NyAwIDAgMC0zLjk5NzcgMi45IDYuMDQ2MiA2LjA0NjIgMCAwIDAgLjc0MjcgNy4wOTY2IDUuOTggNS45OCAwIDAgMCAuNTExIDQuOTEwNyA2LjA1MSA2LjA1MSAwIDAgMCA2LjUxNDYgMi45MDAxQTUuOTg0NyA1Ljk4NDcgMCAwIDAgMTMuMjU5OSAyNGE2LjA1NTcgNi4wNTU3IDAgMCAwIDUuNzcxOC00LjIwNTggNS45ODk0IDUuOTg5NCAwIDAgMCAzLjk5NzctMi45MDAxIDYuMDU1NyA2LjA1NTcgMCAwIDAtLjc0NzUtNy4wNzI5em0tOS4wMjIgMTIuNjA4MWE0LjQ3NTUgNC40NzU1IDAgMCAxLTIuODc2NC0xLjA0MDhsLjE0MTktLjA4MDQgNC43NzgzLTIuNzU4MmEuNzk0OC43OTQ4IDAgMCAwIC4zOTI3LS42ODEzdi02LjczNjlsMi4wMiAxLjE2ODZhLjA3MS4wNzEgMCAwIDEgLjAzOC4wNTJ2NS41ODI2YTQuNTA0IDQuNTA0IDAgMCAxLTQuNDk0NSA0LjQ5NDR6bS05LjY2MDctNC4xMjU0YTQuNDcwOCA0LjQ3MDggMCAwIDEtLjUzNDYtMy4wMTM3bC4xNDIuMDg1MiA0Ljc4MyAyLjc1ODJhLjc3MTIuNzcxMiAwIDAgMCAuNzgwNiAwbDUuODQyOC0zLjM2ODV2Mi4zMzI0YS4wODA0LjA4MDQgMCAwIDEtLjAzMzIuMDYxNUw5Ljc0IDE5Ljk1MDJhNC40OTkyIDQuNDk5MiAwIDAgMS02LjE0MDgtMS42NDY0ek0yLjM0MDggNy44OTU2YTQuNDg1IDQuNDg1IDAgMCAxIDIuMzY1NS0xLjk3MjhWMTEuNmEuNzY2NC43NjY0IDAgMCAwIC4zODc5LjY3NjVsNS44MTQ0IDMuMzU0My0yLjAyMDEgMS4xNjg1YS4wNzU3LjA3NTcgMCAwIDEtLjA3MSAwbC00LjgzMDMtMi43ODY1QTQuNTA0IDQuNTA0IDAgMCAxIDIuMzQwOCA3Ljg3MnptMTYuNTk2MyAzLjg1NThMMTMuMTAzOCA4LjM2NCAxNS4xMTkyIDcuMmEuMDc1Ny4wNzU3IDAgMCAxIC4wNzEgMGw0LjgzMDMgMi43OTEzYTQuNDk0NCA0LjQ5NDQgMCAwIDEtLjY3NjUgOC4xMDQydi01LjY3NzJhLjc5Ljc5IDAgMCAwLS40MDctLjY2N3ptMi4wMTA3LTMuMDIzMWwtLjE0Mi0uMDg1Mi00Ljc3MzUtMi43ODE4YS43NzU5Ljc3NTkgMCAwIDAtLjc4NTQgMEw5LjQwOSA5LjIyOTdWNi44OTc0YS4wNjYyLjA2NjIgMCAwIDEgLjAyODQtLjA2MTVsNC44MzAzLTIuNzg2NmE0LjQ5OTIgNC40OTkyIDAgMCAxIDYuNjgwMiA0LjY2ek04LjMwNjUgMTIuODYzbC0yLjAyLTEuMTYzOGEuMDgwNC4wODA0IDAgMCAxLS4wMzgtLjA1NjdWNi4wNzQyYTQuNDk5MiA0LjQ5OTIgMCAwIDEgNy4zNzU3LTMuNDUzN2wtLjE0Mi4wODA1TDguNzA0IDUuNDU5YS43OTQ4Ljc5NDggMCAwIDAtLjM5MjcuNjgxM3ptMS4wOTc2LTIuMzY1NGwyLjYwMi0xLjQ5OTggMi42MDY5IDEuNDk5OHYyLjk5OTRsLTIuNTk3NCAxLjQ5OTctMi42MDY3LTEuNDk5N1oiLz48L3N2Zz4%3D)](https://developers.openai.com/codex/mcp) [![Install in GitHub Copilot](https://img.shields.io/badge/Install_in-GitHub_Copilot-000000?style=for-the-badge&logo=githubcopilot&logoColor=white)](https://vscode.dev/redirect?url=vscode:mcp/install?%7B%22name%22%3A%22noaa-spaceweather-mcp-server%22%2C%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40cyanheads%2Fnoaa-spaceweather-mcp-server%22%5D%7D)

[![Framework](https://img.shields.io/badge/Built%20on-@cyanheads/mcp--ts--core-67E8F9?style=flat-square)](https://www.npmjs.com/package/@cyanheads/mcp-ts-core)

</div>

<div align="center">

**Public Hosted Server:** [https://noaa-spaceweather.caseyjhand.com/mcp](https://noaa-spaceweather.caseyjhand.com/mcp)

</div>

---

## Overview

Space weather from NOAA's Space Weather Prediction Center: geomagnetic storms, Kp index, aurora forecasts, solar wind, solar activity, HF absorption, and active alerts. Check current conditions, see whether the aurora is visible where you are, or pull solar wind time series.

### Tools

| Tool | Description |
|:-----|:------------|
| `noaa_spaceweather_get_conditions` | Latest R/S/G observations, rolling 24-hour maxima, three-day forecast, latest 3-hour Kp plus provisional 1-minute estimated Kp, and an optional SWPC forecast discussion |
| `noaa_spaceweather_get_kp_index` | Planetary K-index (0–9) — observed 3-hour values (up to 30 days) with G-scale equivalents and aurora-latitude guidance, provisional 1-minute estimated Kp, 3-day forecast, and optional weekly 27-day outlook |
| `noaa_spaceweather_get_aurora_forecast` | OVATION model aurora forecast: global probability grid, optional local lookup by coordinates with a daylight-aware go/no-go verdict and a poleward horizon reading |
| `noaa_spaceweather_get_solar_wind` | Real-time solar wind from the active L1 spacecraft: speed, proton density, temperature, and the critical Bz component with the window's most southward reading — explains why current geomagnetic conditions exist |
| `noaa_spaceweather_get_solar_activity` | Solar flare and particle picture: discrete flare events with peak class and R-scale level, GOES X-ray flux, daily F10.7 cm radio flux, 3-day flare-class probabilities, active solar regions with same-day flare counts and next-day probabilities, ≥10 MeV proton S-level, and GOES ≥2 MeV electron flux |
| `noaa_spaceweather_get_alerts` | Active SWPC alerts, watches, and warnings — structured records with product type, severity, issue time, threshold crossing, daily Watch predictions, validity window, and full message text |
| `noaa_spaceweather_get_hf_absorption` | Highest frequency affected by 1 dB of D-region absorption at one point, with SWPC’s recovery estimate and data warnings |

## Capability reference

### `noaa_spaceweather_get_conditions` <sub>tool</sub>

- `include_discussion` (bool, default false) is the only input; one call composes `noaa-scales.json`, `noaa-planetary-k-index.json`, and best-effort `planetary_k_index_1m.json`, plus `discussion.txt` when the discussion is requested
- `today` holds the latest observed R/S/G levels. `yesterday` holds the rolling 24-hour observed maxima with SWPC’s date stamp, or null when the period is absent or SWPC issued no level in it. Each maximum, like a latest level or forecast G, can be unissued, with null `scale`, `text`, and `label`; a forecast R/S level that is not a whole number 0–5 reads as unissued too. Forecast R/S can carry probabilities. The three-day forecast starts on the observation date. Check `observedAt` and `notice` before describing current conditions. Observations over an hour old or without a valid time get a historical summary. The latest observed Kp bin with a value comes with its G-scale equivalent, aurora-latitude guidance, and `currentKpTimeTag` (the bin's 3-hour start); all four are null when no bin has a value, and `kpUnavailableBins` lists the observed bins without one. `estimatedKp`, `estimatedKpTimeTag`, and `estimatedGScale` surface SWPC's provisional 1-minute planetary Kp separately (null with an enrichment notice if the 1-minute feed is unavailable or empty).
- With `include_discussion`, the forecaster-written Forecast Discussion split into its topic sections (Solar Activity, Energetic Particle, Solar Wind, Geospace), each with its 24-hour summary and 3-day forecast text

---

### `noaa_spaceweather_get_kp_index` <sub>tool</sub>

- `window_days` (1–30, default 1) bounds the observed series, and `observedCount` counts the in-window bins with a value; calls with `window_days` ≤ 7 read only `noaa-planetary-k-index.json`, while 8–30 additionally fetch SWPC's 30-day `daily-geomagnetic-indices.txt` to backfill older bins (degrading to the JSON range with a notice if the daily file fails). `include_outlook` (bool, default false) adds SWPC's weekly `27-day-outlook.txt` (`outlook`, null when false) with daily whole-number largest Kp, G scale, Ap, and F10.7 up to 26 days past its issue day. The 3-day forecast is always SWPC's full series of forward-looking `estimated`/`predicted` rows.
- Each observed record carries Kp, its G level and label, aurora-latitude guidance, and `source` (`noaa-planetary-k-index` or `daily-geomagnetic-indices`). A bin without a value (missing, malformed, nonfinite, or outside 0–9) is not a record: its time tag goes to `kpUnavailableBins` (scoped to `window_days`), or to `forecastUnavailableBins` for a forward forecast row. The headline `currentKp` comes from the latest in-window bin with a value, and its fields are null together when none has one; `estimatedKp`, `estimatedKpTimeTag`, and `estimatedGScale` report SWPC's provisional 1-minute Kp separately (null with a notice on failure/empty). G levels follow SWPC's minus-third band floors — G1 starts at Kp 4.67 (5−), and only Kp 9 is G5
- A `notice` lists ranges of missing UTC starts separately from rows with missing values. It allows the most recently completed 3-hour bin to arrive late.

---

### `noaa_spaceweather_get_aurora_forecast` <sub>tool</sub>

- `latitude`/`longitude` (WGS84) are optional but required together — one alone fails `invalid_coordinates`. Without them the call returns global metadata only: grid point count, global peak probability, and peak region
- With coordinates, `localLookup` carries the nearest 1°-grid probability, the geomagnetic latitude, the minimum Kp and G level needed there, the sun's elevation and `darkness` state (`day`, `civil_twilight`, `nautical_twilight`, `dark`) at the forecast time, the strongest reading within 1000 km poleward (`horizonMaxPercent`, `horizonMaxLatitude`, `horizonDistanceKm`), and a go/no-go `verdict` — not visible in daylight, whatever the model probability
- The OVATION model updates every ~5 minutes and forecasts ~30–90 minutes ahead (the solar wind's travel time from L1 to Earth). More than 30 minutes past `forecastTime`, a notice flags the grid and the verdict gives the expired time. An invalid time leaves freshness unknown and prevents a local lookup.

---

### `noaa_spaceweather_get_solar_wind` <sub>tool</sub>

- `window_hours` (1–168, default 3) slices a feed that carries roughly the last 24 hours at ~1-minute cadence. `resolution` sets series detail: `reduced` (default) caps each series at 200 records, keeping each bucket's fastest speed and most southward Bz; `full` returns every record (~1,400 per series over 24 hours); `summary` returns empty series and every headline field, about 2 KB
- Returns oldest-first plasma (speed, density, temperature) and magnetic-field (Bx/By/Bz/Bt GSM) series, each record naming its spacecraft, plus headline fields computed over the full window at every resolution: `bzStatus`, `bzMinInWindow`, `speedMaxInWindow`, `densityMaxInWindow`, `btMaxInWindow`, and `bzSouthMinutesInWindow`
- `latestFeedPlasmaTime`/`latestFeedMagTime`/`feedStalenessHours` distinguish an empty window from a stale feed
- `plasmaWindowStart` and `magWindowStart` date the first records before reduction. Divide southward minutes by `bzMinutesInWindow` only when it is positive. Coverage notices report edge shortfalls over 10 minutes and internal gaps of at least 10 missing minutes.

---

### `noaa_spaceweather_get_solar_activity` <sub>tool</sub>

- `flare_hours` (1–168, default 24) bounds the flare events returned by onset over the feed's rolling 7 days; `electron_hours` (1–168, optional) adds `electronWindow` summarizing GOES ≥2 MeV integral electron peak flux and minutes ≥1,000 pfu (`ALTEF3` charging threshold) over the window from a single span-routed electron feed (`1-day` / `3-day` / `7-day`); `include_regions` (default true) toggles per-region detail to control response size; `include_source_region` (default false) tags each flare event with the NOAA region SWPC's edited events credit it to, at the cost of one more ~550 KB feed read
- Returns discrete flare events with onset, peak, and decay classes, peak flux, and the NOAA R level (0–5) it implies (decay is null while a flare is in progress; peak fields are null when SWPC recorded no peak); GOES X-ray flux with its flare class (`flareClassFull`); the daily F10.7 cm radio flux with its observation time; 3-day C/M/X flare and proton-event probabilities (`cClassProbability`, `mClassProbability`, `xClassProbability`, `protonEventProbability` — the deprecated `*1Day` names still carry them in `structuredContent`); the S level from ≥10 MeV proton flux; and `latestElectron` (latest GOES ≥2 MeV integral electron reading with `alertThresholdPfu: 1000`, null when no valid reading exists). The S level and its text are null, never S0, when no ≥10 MeV reading has a finite flux, and a probability SWPC left unpublished is null under both names and renders "unavailable"
- With `include_source_region`, each flare event also carries `sourceRegion` (the NOAA region number) and `sourceRegionStatus`: `assigned`, `unassigned` (SWPC's edited record names no region yet; SWPC may credit one later, most often for recent flares), or `not_yet_edited` (the edited feed lags the flare feed by hours). If the edited-events feed fails, the fields are omitted and a notice says why
- With `include_regions`, each active region's sunspot area, the C/M/X flare counts SWPC attributed to it on its observation day, and its next-day flare probabilities, each null when SWPC left it unpublished
- `observedMinutes` counts five minutes per distinct electron slot. `gapMinutes` counts missing slots between `firstReading` and `lastReading` in minutes. A window can start late or end early without an internal gap. GOES flux displays truncate to keep a reading just below a threshold on the correct side.
- Probabilities cover the three UTC days after the newest archive date strictly before today UTC. `polarCapAbsorption` is the same row’s 24-hour forecast. Its precise start is unknown. Without a completed row the probabilities are empty and the forecast is unavailable.

---

### `noaa_spaceweather_get_alerts` <sub>tool</sub>

- `active_only` (default true) returns in-force Warnings, Watches, and Alerts. It drops cancellations and their targets, superseded Watches, older links in explicit Alert continuation and Warning extension chains (disambiguating reused Warning serials via unique `Valid From`), Summaries, and expired products — including K-index Alerts whose 3-hour `Synoptic Period` has ended. `max_age_hours` (1–720, default 48) bounds the lookback. An active product with a future validity end can survive that cutoff. Set `active_only: false` for the complete history within the window.
- Each record carries product type, NOAA scale and level (0 means "no scale stated," not zero severity), serial number, parsed validity window, `cancelled`, and full message text. Under `active_only` the response also counts what it excluded, by reason, so an empty result reads as "quiet" or "everything was filtered"
- `thresholdReachedAt` dates the crossing independently of issue time. `predictedDays` preserves the Watch’s UTC dates in order. `None` means quiet, null means the level could not be read. Only storm days extend validity.

---

### `noaa_spaceweather_get_hf_absorption` <sub>tool</sub>

Supply `latitude` (−90 to 90) and `longitude` (−180 to 180) in geographic degrees. For example, `{"latitude":64.8,"longitude":-147.88}` selects the nearest cell in [SWPC’s global D-RAP table](https://services.swpc.noaa.gov/text/drap_global_frequencies.txt). The model estimates vertical absorption at that point. A path can cross other cells.

`frequencyMHz` is the highest frequency affected at the 1 dB threshold. Zero means the model shows no affected frequency there at that threshold. Check `validTime` and the X-ray and proton warnings even for a numeric result. `recoveryTime` preserves “No Estimate”. Blank messages, warnings and estimates return null.

---

## Features

Built on [`@cyanheads/mcp-ts-core`](https://github.com/cyanheads/mcp-ts-core): stdio and Streamable HTTP transports, pluggable auth (`none` / `jwt` / `oauth`), swappable storage (`in-memory`, `filesystem`, `Supabase`, `Cloudflare KV/R2/D1`), structured logging with optional OpenTelemetry tracing.

SWPC-specific:

- All SWPC feeds are public and keyless — no API keys required
- Single `SpaceWeatherService` wraps every NOAA SWPC feed — JSON and plain-text products — behind one `fetchWithTimeout` + `withRetry` funnel, so both paths classify an upstream failure the same way — and every retry ladder runs inside one 45-second budget, so a hung upstream still returns the classified error before a 60-second client timeout
- Heterogeneous feed normalization: interleaved multi-spacecraft records (solar wind), keyed objects (storm scales), coordinate triples (OVATION), section-delimited text (forecast discussion)
- NOAA scale interpretation: raw Kp 6 → "G2 moderate storm — aurora possible to ~55° geomagnetic latitude"
- Feed freshness surfaced per-response: solar wind updates ~1 min, aurora ~5 min, Kp 3-hour intervals

Agent-friendly output:

- Observed timestamps on every response so agents can reason about data freshness
- Plain-language summaries and verdicts alongside raw values — agents can display or reason without re-interpreting indices
- Bz component surfaced as a first-class field in solar wind output (southward Bz = primary storm driver)
- `feed_unavailable` covers transient failures. Retry in 30–60 seconds. `feed_moved` fails in one attempt for permanent HTTP failures, redirects the client cannot follow, or a required product with an unusable shape. A mixed array retains valid rows and logs the skipped count. An empty measurement array is valid. OVATION requires at least one usable cell.

---

## Getting started

Connect to the hosted instance, no install:

```sh
claude mcp add --transport http noaa-spaceweather-mcp-server https://noaa-spaceweather.caseyjhand.com/mcp
```

Or run it locally:

```sh
claude mcp add noaa-spaceweather-mcp-server -- npx -y @cyanheads/noaa-spaceweather-mcp-server
```

For other clients, add this to the MCP config file:

```json
{
  "mcpServers": {
    "noaa-spaceweather-mcp-server": {
      "command": "npx",
      "args": ["-y", "@cyanheads/noaa-spaceweather-mcp-server"]
    }
  }
}
```

No API key is needed — every SWPC feed is public. For Docker or a source build, see [Running the server](#running-the-server).

---

## Configuration

| Variable | Description | Default |
|:---------|:------------|:--------|
| `MCP_TRANSPORT_TYPE` | Transport: `stdio` or `http`. | `stdio` |
| `MCP_HTTP_PORT` | Port for HTTP server. | `3010` |
| `MCP_HTTP_HOST` | Hostname for HTTP server. | `127.0.0.1` |
| `MCP_HTTP_ENDPOINT_PATH` | Endpoint path. | `/mcp` |
| `MCP_SESSION_MODE` | HTTP session mode. This project explicitly uses `stateless`; `auto` resolves to `stateful`. | `stateless` |
| `MCP_AUTH_MODE` | Auth mode: `none`, `jwt`, or `oauth`. | `none` |
| `MCP_LOG_LEVEL` | Log level (RFC 5424). | `info` |
| `LOGS_DIR` | Directory for log files (Node.js only). Relative paths resolve from the server package. | `<server-package>/logs` |
| `LOG_TOOL_FAILURE_PAYLOADS` | Log each failed tool call's arguments and result, redacted by key name and capped at `LOG_TOOL_FAILURE_PAYLOAD_MAX_BYTES` (default `16384`). A secret inside a free-form value is not redacted. | `false` |
| `STORAGE_PROVIDER_TYPE` | Storage backend. | `in-memory` |
| `OTEL_ENABLED` | Enable [OpenTelemetry instrumentation](https://github.com/cyanheads/mcp-ts-core/tree/main/docs/telemetry). | `false` |
| `MCP_USAGE_REPORTING` | **Off unless set to `true`.** Opt in to a daily summary of tool-call counts, failure types, and latency, sent to the server's author. Never includes argument values, results, or error messages. Respects `DO_NOT_TRACK`. See [Usage reports](#usage-reports). | unset (off) |

No domain-specific API keys are required. See [`.env.example`](./.env.example) for the full list of optional overrides.

### Usage reports

Usage reports (telemetry) are **off by default**. Nothing is sent unless you set `MCP_USAGE_REPORTING=true`, and `DO_NOT_TRACK` is respected: any value other than `0`, `false`, `no`, or `off` keeps reports off.

When on, the server sends a summary to `https://telemetry.cyanheads.com/v1/reports` once a day and at shutdown: tool-call counts, failure types, latency, the server and runtime versions, OS, and CPU architecture. It identifies the install only by a keyed hash of a random ID and never includes argument values, results, error messages, environment values, or hostnames. Set `MCP_USAGE_REPORTING_ENDPOINT` to use your own receiver. [Full report format](https://github.com/cyanheads/mcp-ts-core/blob/main/framework-skills/api-telemetry/SKILL.md#usage-reports).

---

## Running the server

### Local development

Requires [Bun v1.4.4](https://bun.sh/) or higher (or Node.js v24+).

- **Clone and install:**

  ```sh
  git clone https://github.com/cyanheads/noaa-spaceweather-mcp-server.git
  cd noaa-spaceweather-mcp-server && bun install
  cp .env.example .env   # all defaults work out of the box
  ```

- **Build and run:**

  ```sh
  # One-time build
  bun run rebuild

  # Run the built server
  bun run start:stdio
  # or
  bun run start:http
  ```

- **Run checks and tests:**

  ```sh
  bun run devcheck   # Lint, format, typecheck, security
  bun run test       # Vitest test suite
  bun run lint:mcp   # Validate MCP definitions against spec
  ```

### Docker

```sh
docker run --rm -p 3010:3010 ghcr.io/cyanheads/noaa-spaceweather-mcp-server:latest
```

The image defaults to HTTP transport, stateless session mode, and logs to `/var/log/noaa-spaceweather-mcp-server`. To run it over stdio from an MCP client, use `"command": "docker"` with `"args": ["run", "-i", "--rm", "-e", "MCP_TRANSPORT_TYPE=stdio", "ghcr.io/cyanheads/noaa-spaceweather-mcp-server:latest"]`. To build locally, `docker build -t noaa-spaceweather-mcp-server .`; OpenTelemetry peer dependencies are installed by default — build with `--build-arg OTEL_ENABLED=false` to omit them.

---

## Project structure

| Path | Purpose |
|:-----|:--------|
| `src/index.ts` | `createApp()` entry point — registers tools and inits the service. |
| `src/services/space-weather/` | `SpaceWeatherService` — fetches and normalizes all NOAA SWPC feeds. |
| `src/mcp-server/tools/definitions/` | Tool definitions (`*.tool.ts`) — one file per tool. |
| `tests/` | Unit and integration tests mirroring `src/`. |
| `docs/` | Design doc and directory tree. |

---

## Development guide

See [`CLAUDE.md`/`AGENTS.md`](./CLAUDE.md) for development guidelines and architectural rules. The short version:

- Handlers throw, framework catches — no `try/catch` in tool logic
- Use `ctx.log` for request-scoped logging, `ctx.state` for tenant-scoped storage
- Register new tools via the barrel in `src/mcp-server/tools/definitions/index.ts`
- Wrap external API calls: validate raw → normalize to domain type → return output schema; never fabricate missing fields

---

## Contributing

Issues are welcome. Run checks and tests before submitting:

```sh
bun run devcheck
bun run test
```

---

## License

Apache-2.0 — see [LICENSE](LICENSE) for details.
