// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Keeps the SAS Viya token file (~/.positron-sas/viya-token.json) in step with
// the extension's sign-in, for the SAS.tokenFile.keepFresh setting. The file is
// what the saspy and r2sas configurations read. This module does not use the
// vscode API, so it can be unit tested without a VS Code host.
import {
  jwtExpiry,
  removeViyaTokenFile,
  viyaTokenFilePath,
  writeViyaTokenFile,
} from "./saspyToken";

/** Ask for a fresh session this many seconds before the token expires. */
export const TOKEN_REFRESH_LEAD_SECONDS = 120;

/** A token without a known expiry is looked at again after this many seconds. */
const UNKNOWN_EXPIRY_RECHECK_SECONDS = 300;

export class TokenFileSync {
  private written:
    | { endpoint: string; token: string; expiresAt?: number; at: number }
    | undefined;

  constructor(
    private readonly file: string = viyaTokenFilePath(),
    private readonly now: () => number = () => Date.now() / 1000,
  ) {}

  /**
   * Write the token unless exactly this token for this server is already in
   * the file. Returns whether it wrote.
   */
  update(endpoint: string, accessToken: string): boolean {
    const same =
      this.written?.token === accessToken &&
      this.written.endpoint === endpoint.replace(/\/+$/, "");
    if (same) {
      return false;
    }
    const saved = writeViyaTokenFile(
      this.file,
      endpoint,
      accessToken,
      jwtExpiry(accessToken),
    );
    this.written = {
      endpoint: saved.endpoint,
      token: accessToken,
      expiresAt: saved.expires_at,
      at: this.now(),
    };
    return true;
  }

  /**
   * Whether the session should be asked for again: nothing was written yet,
   * the token is about to expire, or its expiry is unknown and it has been a
   * while.
   */
  due(): boolean {
    if (!this.written) {
      return true;
    }
    const now = this.now();
    if (this.written.expiresAt !== undefined) {
      return this.written.expiresAt - now < TOKEN_REFRESH_LEAD_SECONDS;
    }
    return now - this.written.at > UNKNOWN_EXPIRY_RECHECK_SECONDS;
  }

  /**
   * Delete the file. With `onlyIfWritten`, only a file that this instance
   * wrote: the file may also come from the command that saves it on demand.
   * Returns whether it deleted one.
   */
  clear(options: { onlyIfWritten?: boolean } = {}): boolean {
    if (options.onlyIfWritten && !this.written) {
      return false;
    }
    this.written = undefined;
    return removeViyaTokenFile(this.file);
  }
}
