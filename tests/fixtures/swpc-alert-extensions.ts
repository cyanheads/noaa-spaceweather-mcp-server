/**
 * @fileoverview Records from the SWPC alerts feed (`/products/alerts.json`) as upstream
 * served them, verbatim, newest first as the feed orders them: the live feed captured
 * 2026-11-29 and Wayback Machine snapshots of the same feed from 2024–2026. Each set is
 * one `EXTENDED WARNING:` chain linked through its `Extension to Serial Number:` lines.
 * @module tests/fixtures/swpc-alert-extensions
 */

/** One record as the feed serves it, before the service parses it. */
export interface RawAlertRecord {
  issue_datetime: string;
  message: string;
  product_id: string;
}

/**
 * An onset Warning and the one extension naming it (WARK04 5456 → 5457), from the live
 * feed captured 2026-11-29. The extension was issued while 5456 was still in force.
 */
export const WARK04_EXTENSION_PAIR: readonly RawAlertRecord[] = [
  {
    product_id: 'K04W',
    issue_datetime: '2026-11-19 01:18:16.670',
    message:
      'Space Weather Message Code: WARK04\r\nSerial Number: 5457\r\nIssue Time: 2026 Nov 19 0118 UTC\r\n\r\nEXTENDED WARNING: Geomagnetic K-index of 4 expected\nExtension to Serial Number: 5456\nValid From: 2026 Nov 19 0040 UTC\nNow Valid Until: 2026 Nov 19 0900 UTC\nWarning Condition: Persistence\n\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 65 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nAurora - Aurora may be visible at high latitudes such as Canada and Alaska.',
  },
  {
    product_id: 'K04W',
    issue_datetime: '2026-11-19 00:41:06.337',
    message:
      'Space Weather Message Code: WARK04\r\nSerial Number: 5456\r\nIssue Time: 2026 Nov 19 0041 UTC\r\n\r\nWARNING: Geomagnetic K-index of 4 expected \nValid From: 2026 Nov 19 0040 UTC\nValid To: 2026 Nov 19 0300 UTC\nWarning Conditions: Onset\nComment: \r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 65 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nAurora - Aurora may be visible at high latitudes such as Canada and Alaska.',
  },
];

/**
 * An onset Warning extended twice (WARK04 5451 → 5452 → 5453), from the live feed captured
 * 2026-11-29. 5451's own end (Nov 09 1800 UTC) passes while 5452 is still in force.
 */
export const WARK04_TWO_EXTENSION_CHAIN: readonly RawAlertRecord[] = [
  {
    product_id: 'K04W',
    issue_datetime: '2026-11-10 03:02:27.917',
    message:
      'Space Weather Message Code: WARK04\r\nSerial Number: 5453\r\nIssue Time: 2026 Nov 10 0302 UTC\r\n\r\nEXTENDED WARNING: Geomagnetic K-index of 4 expected\nExtension to Serial Number: 5452\nValid From: 2026 Nov 09 0556 UTC\nNow Valid Until: 2026 Nov 10 1200 UTC\nWarning Condition: Persistence\n\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 65 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nAurora - Aurora may be visible at high latitudes such as Canada and Alaska.',
  },
  {
    product_id: 'K04W',
    issue_datetime: '2026-11-09 17:55:46.807',
    message:
      'Space Weather Message Code: WARK04\r\nSerial Number: 5452\r\nIssue Time: 2026 Nov 09 1755 UTC\r\n\r\nEXTENDED WARNING: Geomagnetic K-index of 4 expected\nExtension to Serial Number: 5451\nValid From: 2026 Nov 09 0556 UTC\nNow Valid Until: 2026 Nov 10 0600 UTC\nWarning Condition: Persistence\n\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 65 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nAurora - Aurora may be visible at high latitudes such as Canada and Alaska.',
  },
  {
    product_id: 'K04W',
    issue_datetime: '2026-11-09 05:56:48.043',
    message:
      'Space Weather Message Code: WARK04\r\nSerial Number: 5451\r\nIssue Time: 2026 Nov 09 0556 UTC\r\n\r\nWARNING: Geomagnetic K-index of 4 expected \nValid From: 2026 Nov 09 0556 UTC\nValid To: 2026 Nov 09 1800 UTC\nWarning Conditions: Onset\nComment: \r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 65 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nAurora - Aurora may be visible at high latitudes such as Canada and Alaska.',
  },
];

/**
 * The longest chain in the captured history: an onset Warning and twelve successive
 * extensions (WARK04 5157 → … → 5169), from the 2025-12-01 snapshot.
 */
export const WARK04_TWELVE_EXTENSION_CHAIN: readonly RawAlertRecord[] = [
  {
    product_id: 'K04W',
    issue_datetime: '2025-11-29 23:55:09.750',
    message:
      'Space Weather Message Code: WARK04\r\nSerial Number: 5169\r\nIssue Time: 2025 Nov 29 2355 UTC\r\n\r\nEXTENDED WARNING: Geomagnetic K-index of 4 expected\r\nExtension to Serial Number: 5168\r\nValid From: 2025 Nov 24 0226 UTC\r\nNow Valid Until: 2025 Nov 30 1200 UTC\r\nWarning Condition: Persistence\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 65 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nAurora - Aurora may be visible at high latitudes such as Canada and Alaska.',
  },
  {
    product_id: 'K04W',
    issue_datetime: '2025-11-29 11:58:34.853',
    message:
      'Space Weather Message Code: WARK04\r\nSerial Number: 5168\r\nIssue Time: 2025 Nov 29 1158 UTC\r\n\r\nEXTENDED WARNING: Geomagnetic K-index of 4 expected\r\nExtension to Serial Number: 5167\r\nValid From: 2025 Nov 24 0226 UTC\r\nNow Valid Until: 2025 Nov 29 2359 UTC\r\nWarning Condition: Persistence\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 65 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nAurora - Aurora may be visible at high latitudes such as Canada and Alaska.',
  },
  {
    product_id: 'K04W',
    issue_datetime: '2025-11-28 17:20:42.110',
    message:
      'Space Weather Message Code: WARK04\r\nSerial Number: 5167\r\nIssue Time: 2025 Nov 28 1720 UTC\r\n\r\nEXTENDED WARNING: Geomagnetic K-index of 4 expected\r\nExtension to Serial Number: 5166\r\nValid From: 2025 Nov 24 0226 UTC\r\nNow Valid Until: 2025 Nov 29 1200 UTC\r\nWarning Condition: Persistence\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 65 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nAurora - Aurora may be visible at high latitudes such as Canada and Alaska.',
  },
  {
    product_id: 'K04W',
    issue_datetime: '2025-11-28 08:58:16.033',
    message:
      'Space Weather Message Code: WARK04\r\nSerial Number: 5166\r\nIssue Time: 2025 Nov 28 0858 UTC\r\n\r\nEXTENDED WARNING: Geomagnetic K-index of 4 expected\r\nExtension to Serial Number: 5165\r\nValid From: 2025 Nov 24 0226 UTC\r\nNow Valid Until: 2025 Nov 28 1800 UTC\r\nWarning Condition: Persistence\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 65 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nAurora - Aurora may be visible at high latitudes such as Canada and Alaska.',
  },
  {
    product_id: 'K04W',
    issue_datetime: '2025-11-27 21:18:21.713',
    message:
      'Space Weather Message Code: WARK04\r\nSerial Number: 5165\r\nIssue Time: 2025 Nov 27 2118 UTC\r\n\r\nEXTENDED WARNING: Geomagnetic K-index of 4 expected\r\nExtension to Serial Number: 5164\r\nValid From: 2025 Nov 24 0226 UTC\r\nNow Valid Until: 2025 Nov 28 1200 UTC\r\nWarning Condition: Persistence\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 65 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nAurora - Aurora may be visible at high latitudes such as Canada and Alaska.',
  },
  {
    product_id: 'K04W',
    issue_datetime: '2025-11-27 11:09:44.227',
    message:
      'Space Weather Message Code: WARK04\r\nSerial Number: 5164\r\nIssue Time: 2025 Nov 27 1109 UTC\r\n\r\nEXTENDED WARNING: Geomagnetic K-index of 4 expected\r\nExtension to Serial Number: 5163\r\nValid From: 2025 Nov 24 0226 UTC\r\nNow Valid Until: 2025 Nov 27 2359 UTC\r\nWarning Condition: Persistence\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 65 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nAurora - Aurora may be visible at high latitudes such as Canada and Alaska.',
  },
  {
    product_id: 'K04W',
    issue_datetime: '2025-11-27 10:38:32.120',
    message:
      'Space Weather Message Code: WARK04\r\nSerial Number: 5163\r\nIssue Time: 2025 Nov 27 1038 UTC\r\n\r\nEXTENDED WARNING: Geomagnetic K-index of 4 expected\r\nExtension to Serial Number: 5162\r\nValid From: 2025 Nov 24 0226 UTC\r\nNow Valid Until: 2025 Nov 27 1800 UTC\r\nWarning Condition: Persistence\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 65 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nAurora - Aurora may be visible at high latitudes such as Canada and Alaska.',
  },
  {
    product_id: 'K04W',
    issue_datetime: '2025-11-26 23:22:14.770',
    message:
      'Space Weather Message Code: WARK04\r\nSerial Number: 5162\r\nIssue Time: 2025 Nov 26 2322 UTC\r\n\r\nEXTENDED WARNING: Geomagnetic K-index of 4 expected\r\nExtension to Serial Number: 5161\r\nValid From: 2025 Nov 24 0226 UTC\r\nNow Valid Until: 2025 Nov 27 1200 UTC\r\nWarning Condition: Persistence\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 65 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nAurora - Aurora may be visible at high latitudes such as Canada and Alaska.',
  },
  {
    product_id: 'K04W',
    issue_datetime: '2025-11-26 10:45:57.050',
    message:
      'Space Weather Message Code: WARK04\r\nSerial Number: 5161\r\nIssue Time: 2025 Nov 26 1045 UTC\r\n\r\nEXTENDED WARNING: Geomagnetic K-index of 4 expected\r\nExtension to Serial Number: 5160\r\nValid From: 2025 Nov 24 0226 UTC\r\nNow Valid Until: 2025 Nov 26 2359 UTC\r\nWarning Condition: Persistence\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 65 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nAurora - Aurora may be visible at high latitudes such as Canada and Alaska.',
  },
  {
    product_id: 'K04W',
    issue_datetime: '2025-11-25 23:54:45.603',
    message:
      'Space Weather Message Code: WARK04\r\nSerial Number: 5160\r\nIssue Time: 2025 Nov 25 2354 UTC\r\n\r\nEXTENDED WARNING: Geomagnetic K-index of 4 expected\r\nExtension to Serial Number: 5159\r\nValid From: 2025 Nov 24 0226 UTC\r\nNow Valid Until: 2025 Nov 26 1200 UTC\r\nWarning Condition: Persistence\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 65 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nAurora - Aurora may be visible at high latitudes such as Canada and Alaska.',
  },
  {
    product_id: 'K04W',
    issue_datetime: '2025-11-25 08:23:10.277',
    message:
      'Space Weather Message Code: WARK04\r\nSerial Number: 5159\r\nIssue Time: 2025 Nov 25 0823 UTC\r\n\r\nEXTENDED WARNING: Geomagnetic K-index of 4 expected\r\nExtension to Serial Number: 5158\r\nValid From: 2025 Nov 24 0226 UTC\r\nNow Valid Until: 2025 Nov 25 2359 UTC\r\nWarning Condition: Persistence\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 65 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nAurora - Aurora may be visible at high latitudes such as Canada and Alaska.',
  },
  {
    product_id: 'K04W',
    issue_datetime: '2025-11-24 23:54:17.007',
    message:
      'Space Weather Message Code: WARK04\r\nSerial Number: 5158\r\nIssue Time: 2025 Nov 24 2354 UTC\r\n\r\nEXTENDED WARNING: Geomagnetic K-index of 4 expected\r\nExtension to Serial Number: 5157\r\nValid From: 2025 Nov 24 0226 UTC\r\nNow Valid Until: 2025 Nov 25 1200 UTC\r\nWarning Condition: Persistence\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 65 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nAurora - Aurora may be visible at high latitudes such as Canada and Alaska.',
  },
  {
    product_id: 'K04W',
    issue_datetime: '2025-11-24 02:27:21.507',
    message:
      'Space Weather Message Code: WARK04\r\nSerial Number: 5157\r\nIssue Time: 2025 Nov 24 0227 UTC\r\n\r\nWARNING: Geomagnetic K-index of 4 expected\r\nValid From: 2025 Nov 24 0226 UTC\r\nValid To: 2025 Nov 24 2359 UTC\r\nWarning Condition: Onset\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 65 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nAurora - Aurora may be visible at high latitudes such as Canada and Alaska.',
  },
];

/**
 * An extension that ends earlier than the record it extends (WARK04 5139 → 5140), from the
 * 2025-12-01 snapshot: 5140 is now valid until Nov 06 1800 UTC, 5139 until Nov 07 0000
 * UTC. 5139's own predecessor, 5138, is not in the capture.
 */
export const WARK04_SHORTENING_EXTENSION: readonly RawAlertRecord[] = [
  {
    product_id: 'K04W',
    issue_datetime: '2025-11-06 01:46:51.323',
    message:
      'Space Weather Message Code: WARK04\r\nSerial Number: 5140\r\nIssue Time: 2025 Nov 06 0146 UTC\r\n\r\nEXTENDED WARNING: Geomagnetic K-index of 4 expected\r\nExtension to Serial Number: 5139\r\nValid From: 2025 Nov 05 0137 UTC\r\nNow Valid Until: 2025 Nov 06 1800 UTC\r\nWarning Condition: persistence\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 65 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nAurora - Aurora may be visible at high latitudes such as Canada and Alaska.',
  },
  {
    product_id: 'K04W',
    issue_datetime: '2025-11-05 22:37:35.353',
    message:
      'Space Weather Message Code: WARK04\r\nSerial Number: 5139\r\nIssue Time: 2025 Nov 05 2237 UTC\r\n\r\nEXTENDED WARNING: Geomagnetic K-index of 4 expected\r\nExtension to Serial Number: 5138\r\nValid From: 2025 Nov 05 0137 UTC\r\nNow Valid Until: 2025 Nov 07 0000 UTC\r\nWarning Condition: persistence\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 65 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nAurora - Aurora may be visible at high latitudes such as Canada and Alaska.',
  },
];

/**
 * A Warning extended twice and then cancelled (WARPX1 569 → 570 → 571, then 572), from the
 * 2024-08-06 snapshot. 572 names serial 571 but restates 569's issue time on its
 * "Original Issue Time:" line, as every captured cancellation of an extension does.
 */
export const WARPX1_CANCELLED_EXTENSION_CHAIN: readonly RawAlertRecord[] = [
  {
    product_id: 'P11W',
    issue_datetime: '2024-07-24 11:13:16.320',
    message:
      'Space Weather Message Code: WARPX1\r\nSerial Number: 572\r\nIssue Time: 2024 Jul 24 1113 UTC\r\n\r\nCANCEL WARNING: Proton 10MeV Integral Flux above 10pfu expected\r\nCancel Serial Number: 571\r\nOriginal Issue Time: 2024 Jul 23 0156 UTC\r\n\r\nComment: Conditions for this warning are no longer present \r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Radio - Minor impacts on polar HF (high frequency) radio propagation resulting in fades at lower frequencies.',
  },
  {
    product_id: 'P11W',
    issue_datetime: '2024-07-23 19:29:46.800',
    message:
      'Space Weather Message Code: WARPX1\r\nSerial Number: 571\r\nIssue Time: 2024 Jul 23 1929 UTC\r\n\r\nEXTENDED WARNING: Proton 10MeV Integral Flux above 10pfu expected\r\nExtension to Serial Number: 570\r\nValid From: 2024 Jul 23 0155 UTC\r\nNow Valid Until: 2024 Jul 24 2359 UTC\r\nWarning Condition: persistence\r\nPredicted NOAA Scale: S1 - Minor\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Radio - Minor impacts on polar HF (high frequency) radio propagation resulting in fades at lower frequencies.',
  },
  {
    product_id: 'P11W',
    issue_datetime: '2024-07-23 10:24:32.440',
    message:
      'Space Weather Message Code: WARPX1\r\nSerial Number: 570\r\nIssue Time: 2024 Jul 23 1024 UTC\r\n\r\nEXTENDED WARNING: Proton 10MeV Integral Flux above 10pfu expected\r\nExtension to Serial Number: 569\r\nValid From: 2024 Jul 23 0155 UTC\r\nNow Valid Until: 2024 Jul 23 2359 UTC\r\nWarning Condition: persistence\r\nPredicted NOAA Scale: S1 - Minor\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Radio - Minor impacts on polar HF (high frequency) radio propagation resulting in fades at lower frequencies.',
  },
  {
    product_id: 'P11W',
    issue_datetime: '2024-07-23 01:56:51.207',
    message:
      'Space Weather Message Code: WARPX1\r\nSerial Number: 569\r\nIssue Time: 2024 Jul 23 0156 UTC\r\n\r\nWARNING: Proton 10MeV Integral Flux above 10pfu expected\r\nValid From: 2024 Jul 23 0155 UTC\r\nValid To: 2024 Jul 23 1200 UTC\r\nWarning Condition: Onset\r\nPredicted NOAA Scale: S1 - Minor\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Radio - Minor impacts on polar HF (high frequency) radio propagation resulting in fades at lower frequencies.',
  },
];

/**
 * An extension whose predecessor (WARK04 4948) had already rolled out of the feed, from the
 * 2025-06-02 snapshot.
 */
export const WARK04_ORPHAN_EXTENSION: readonly RawAlertRecord[] = [
  {
    product_id: 'K04W',
    issue_datetime: '2025-05-03 17:27:26.243',
    message:
      'Space Weather Message Code: WARK04\r\nSerial Number: 4949\r\nIssue Time: 2025 May 03 1727 UTC\r\n\r\nEXTENDED WARNING: Geomagnetic K-index of 4 expected\r\nExtension to Serial Number: 4948\r\nValid From: 2025 May 01 0343 UTC\r\nNow Valid Until: 2025 May 04 1200 UTC\r\nWarning Condition: Persistence\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 65 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nAurora - Aurora may be visible at high latitudes such as Canada and Alaska.',
  },
];

/**
 * Serial 2171 issued twice under WARK05 (Jan 12 and Jan 16) before the extension naming it
 * (2172), from the 2026-02-01 snapshot. The serial alone does not say which record 2172
 * extends.
 */
export const WARK05_REUSED_SERIAL_EXTENSION: readonly RawAlertRecord[] = [
  {
    product_id: 'K05W',
    issue_datetime: '2026-01-16 20:41:00.997',
    message:
      'Space Weather Message Code: WARK05\r\nSerial Number: 2172\r\nIssue Time: 2026 Jan 16 2041 UTC\r\n\r\nEXTENDED WARNING: Geomagnetic K-index of 5 expected\r\nExtension to Serial Number: 2171\r\nValid From: 2026 Jan 16 1525 UTC\r\nNow Valid Until: 2026 Jan 17 0300 UTC\r\nWarning Condition: Persistence\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 60 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nSpacecraft - Minor impact on satellite operations possible.\r\nAurora - Aurora may be visible at high latitudes, i.e., northern tier of the U.S. such as northern Michigan and Maine.',
  },
  {
    product_id: 'K05W',
    issue_datetime: '2026-01-16 15:23:52.300',
    message:
      'Space Weather Message Code: WARK05\r\nSerial Number: 2171\r\nIssue Time: 2026 Jan 16 1523 UTC\r\n\r\nWARNING: Geomagnetic K-index of 5 expected\r\nValid From: 2026 Jan 16 1525 UTC\r\nValid To: 2026 Jan 16 2100 UTC\r\nWarning Condition: Onset\r\nNOAA Scale: G1 - Minor\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 60 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nSpacecraft - Minor impact on satellite operations possible.\r\nAurora - Aurora may be visible at high latitudes, i.e., northern tier of the U.S. such as northern Michigan and Maine.',
  },
  {
    product_id: 'K05W',
    issue_datetime: '2026-01-12 22:45:17.907',
    message:
      'Space Weather Message Code: WARK05\r\nSerial Number: 2171\r\nIssue Time: 2026 Jan 12 2245 UTC\r\n\r\nWARNING: Geomagnetic K-index of 5 expected\r\nValid From: 2026 Jan 12 2245 UTC\r\nValid To: 2026 Jan 13 0600 UTC\r\nWarning Condition: Onset\r\nNOAA Scale: G1 - Minor\r\n\r\nNOAA Space Weather Scale descriptions can be found at\r\nwww.swpc.noaa.gov/noaa-scales-explanation\r\n\r\nPotential Impacts: Area of impact primarily poleward of 60 degrees Geomagnetic Latitude.\r\nInduced Currents - Weak power grid fluctuations can occur.\r\nSpacecraft - Minor impact on satellite operations possible.\r\nAurora - Aurora may be visible at high latitudes, i.e., northern tier of the U.S. such as northern Michigan and Maine.',
  },
];
