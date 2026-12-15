#!/usr/bin/env node
/**
 * @fileoverview noaa-spaceweather-mcp-server MCP server entry point.
 * @module index
 */

import { createApp } from '@cyanheads/mcp-ts-core';
import { allToolDefinitions } from './mcp-server/tools/definitions/index.js';
import { initSpaceWeatherService } from './services/space-weather/space-weather-service.js';

await createApp({
  name: 'noaa-spaceweather-mcp-server',
  title: 'noaa-spaceweather-mcp-server',
  sessionMode: 'stateless',
  usageReporting: { endpoint: 'https://telemetry.cyanheads.com/v1/reports' },
  tools: allToolDefinitions,
  resources: [],
  prompts: [],
  skills: 'skills',
  instructions:
    'NOAA Space Weather Prediction Center data server — all feeds are public and keyless.\n- Start with noaa_spaceweather_get_conditions for a quick status snapshot. Check notices for stale readings and gaps.\n- Use noaa_spaceweather_get_aurora_forecast with coordinates for "can I see the aurora?" queries.\n- Use noaa_spaceweather_get_solar_wind for Bz monitoring (southward Bz drives storms).\n- Use noaa_spaceweather_get_hf_absorption for D-RAP absorption at a point. Check valid time and warnings before interpreting the frequency.\n- Use noaa_spaceweather_get_alerts for active SWPC watches/warnings.\n- The noaa-spaceweather-guide skill (skill://noaa-spaceweather-guide/SKILL.md) carries the gates for aurora timing in local time, geomagnetic latitude, Kp lag, radio-blackout checks, and reading alert products.\nFeeds update frequently (solar wind ~1 min, aurora ~5 min, Kp 3-hour intervals).',
  setup(core) {
    initSpaceWeatherService(core.config, core.storage);
  },
});
