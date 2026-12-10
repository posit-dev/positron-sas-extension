// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
// Extracted from client/src/clinical/probe.ts so that any feature can detect
// whether the active SAS Viya server runs the service it needs.
import { Disposable, authentication, commands, workspace } from "vscode";

import axios from "axios";

import { SASAuthProvider } from "../components/AuthProvider";
import { getActiveViyaEndpoint } from "./endpoint";
import { ProbeResult, isAvailable } from "./probeResult";
import { classifyProbe } from "./probeResult";

/** Ask a SAS Viya server whether it runs a service, by its API root. */
export async function probeService(
  url: string,
  accept: string,
  accessToken?: string,
): Promise<ProbeResult> {
  try {
    const response = await axios.get(url, {
      headers: {
        Accept: accept,
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      maxRedirects: 0,
      timeout: 5000,
      validateStatus: () => true,
    });
    return classifyProbe(
      response.status,
      String(response.headers["content-type"] ?? ""),
    );
  } catch {
    // Network errors and timeouts: the server may just be unreachable now.
    return "error";
  }
}

// Retry delays after a 5xx or network error, so a service that was briefly
// down at startup still shows up without a profile switch or sign-in.
const RETRY_DELAYS_MS = [30_000, 60_000, 120_000, 300_000];

/** What a ServiceAvailability detects. */
export interface ServiceProbe {
  /** For the log, such as "Clinical Repository". */
  label: string;
  contextKey: string;
  probe: (endpoint: string, accessToken?: string) => Promise<ProbeResult>;
  /**
   * A second context key that follows the first: true only while the service
   * is available and `isSet` says so for the current access token.
   */
  derived?: {
    contextKey: string;
    isSet: (accessToken?: string) => boolean;
    /** Called with the key's new value, for code that can't read context keys. */
    onChange?: (value: boolean) => void;
  };
}

/**
 * Keeps a context key in sync with the active profile: true when it is a SAS
 * Viya profile whose server runs the service. Detection needs no
 * configuration; it re-runs when profiles or the SAS sign-in change.
 */
export class ServiceAvailability implements Disposable {
  private generation = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private available = false;
  private retries = 0;
  private readonly disposables: Disposable[];

  constructor(
    private readonly onChange: (available: boolean) => void,
    private readonly log: (message: string) => void,
    private readonly service: ServiceProbe,
  ) {
    this.disposables = [
      workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("SAS.connectionProfiles")) {
          this.schedule();
        }
      }),
      authentication.onDidChangeSessions((event) => {
        if (event.provider.id === SASAuthProvider.id) {
          this.schedule();
        }
      }),
    ];
    this.schedule();
  }

  get isAvailable(): boolean {
    return this.available;
  }

  /** Re-check soon. Profile switches fire several events at once. */
  schedule(delayMs = 300, resetRetries = true): void {
    if (resetRetries) {
      this.retries = 0;
    }
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.update().catch((error) =>
        this.log(`${this.service.label} detection failed: ${error}`),
      );
    }, delayMs);
  }

  async update(): Promise<boolean> {
    const generation = ++this.generation;
    const endpoint = getActiveViyaEndpoint();
    let available = false;
    let token: string | undefined;
    if (endpoint) {
      try {
        token = (
          await authentication.getSession(SASAuthProvider.id, [], {
            silent: true,
          })
        )?.accessToken;
      } catch {
        token = undefined;
      }
      const result = await this.service.probe(endpoint, token);
      available = isAvailable(result, !!token);
      this.log(
        `${this.service.label} at ${endpoint}: ${result}${token ? "" : " (not signed in)"}`,
      );
      if (generation !== this.generation) {
        // A newer check started while this one was waiting on the network.
        return this.available;
      }
      if (result === "error" && this.retries < RETRY_DELAYS_MS.length) {
        this.schedule(RETRY_DELAYS_MS[this.retries++], false);
      } else if (result !== "error") {
        this.retries = 0;
      }
    } else {
      this.retries = 0;
    }
    await commands.executeCommand(
      "setContext",
      this.service.contextKey,
      available,
    );
    if (this.service.derived) {
      const value = available && this.service.derived.isSet(token);
      await commands.executeCommand(
        "setContext",
        this.service.derived.contextKey,
        value,
      );
      this.service.derived.onChange?.(value);
    }
    if (available !== this.available) {
      this.available = available;
      this.onChange(available);
    }
    return available;
  }

  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.disposables.forEach((d) => d.dispose());
  }
}
