// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

const SECOND = 1000;

/**
 * Waits between reconnect attempts after the connection to a persistent
 * session drops: about 11 minutes in all.
 */
export const RECONNECT_DELAYS_MS = [
  1, 2, 5, 10, 30, 30, 30, 60, 60, 60, 60, 60, 60, 60, 60, 60,
].map((seconds) => seconds * SECOND);

// A dropped connection is noticed within a minute (instead of 15), so the
// client reconnects soon after.
export const PERSISTENT_KEEPALIVE_INTERVAL = 15 * SECOND;
export const PERSISTENT_KEEPALIVE_UNANSWERED = 4;

/** Minutes without a client after which a persistent session ends. */
export const DEFAULT_IDLE_TIMEOUT_MINUTES = 120;

/**
 * How long a reconnect attempt may take, including an authentication
 * prompt: an unreachable server otherwise holds each attempt for minutes.
 */
export const RECONNECT_READY_TIMEOUT = 60 * SECOND;
