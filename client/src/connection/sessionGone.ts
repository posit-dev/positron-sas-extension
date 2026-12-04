// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * A console tried to attach to a SAS session that no longer exists: it ended
 * on the server, or the server dropped it. The console starts a new one.
 */
export class SessionGoneError extends Error {}
