// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Where SAS is usually installed on UNIX and Linux. The automatic `local`
// profile looks here on this machine (positron/localSasProfile.ts), and SSH
// profiles without a `saspath` look here on the server (ssh/findSas.ts).

/** Where SAS Analytics Pro images install the SAS launcher. */
export const DEFAULT_LOCAL_SAS_PATH = "/opt/sas/viya/home/SASFoundation/sas";

/**
 * The UTF-8 launcher of a SAS Viya-based installation. Some images have only
 * this one, without the `sas` script of DEFAULT_LOCAL_SAS_PATH.
 */
export const VIYA_SAS_U8_PATH = "/opt/sas/viya/home/SASFoundation/bin/sas_u8";

/** Common SAS 9.4 Foundation install locations. */
const SAS94_FOUNDATION_DIRS: readonly string[] = [
  "/opt/sas/SASHome/SASFoundation/9.4",
  "/usr/local/SASHome/SASFoundation/9.4",
  "/opt/sasinside/SASHome/SASFoundation/9.4",
  "/opt/SASHome/SASFoundation/9.4",
];

/**
 * The SAS 9.4 launchers to look for: in each install, the `sas` script, which
 * starts SAS in the encoding the site configured, then the UTF-8 launcher
 * `bin/sas_u8`. The connection reads SAS output in the session encoding
 * (#182), so the site's choice works.
 */
export const SAS94_LOCAL_SAS_PATHS: readonly string[] =
  SAS94_FOUNDATION_DIRS.flatMap((dir) => [`${dir}/sas`, `${dir}/bin/sas_u8`]);

/**
 * The known install locations, in the order to try them: SAS Analytics Pro,
 * the SAS Viya UTF-8 launcher, then SAS 9.4. After these, look for `sas` on
 * PATH.
 */
export const KNOWN_SAS_PATHS: readonly string[] = [
  DEFAULT_LOCAL_SAS_PATH,
  VIYA_SAS_U8_PATH,
  ...SAS94_LOCAL_SAS_PATHS,
];

/** Name of the SAS launcher looked up on PATH when no known location has SAS. */
export const SAS_COMMAND = "sas";
