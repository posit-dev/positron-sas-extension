// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Reads claims from a SAS Logon access token (a JWT) without checking its
// signature: the extension only uses them to decide what to show, and the
// server checks the token on every request. Nothing here imports `vscode`.

/**
 * The string values of one claim, if it is an array. With `splitString`, a
 * string claim (OAuth allows a space-separated `scope`) is split at
 * whitespace too. Empty for an opaque token or a missing claim.
 */
export function tokenClaim(
  accessToken: string | undefined,
  name: string,
  { splitString = false }: { splitString?: boolean } = {},
): string[] {
  const payload = accessToken?.split(".")[1];
  if (!payload) {
    return [];
  }
  try {
    const claims: unknown = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    );
    if (!claims || typeof claims !== "object" || !(name in claims)) {
      return [];
    }
    const value: unknown = Reflect.get(claims, name);
    if (Array.isArray(value)) {
      return value.filter((item): item is string => typeof item === "string");
    }
    if (splitString && typeof value === "string") {
      return value.split(/\s+/).filter((item) => item !== "");
    }
  } catch {
    // Not a JWT (an opaque token): nothing can be read from it.
  }
  return [];
}
