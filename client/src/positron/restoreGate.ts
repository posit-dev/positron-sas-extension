// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Waits for Positron to restore the consoles of persistent SSH sessions.
// After a reload, Positron activates the extension, asks it to validate each
// saved console, and only then restores it. Until a console is restored, the
// extension can't see it, so anything that starts a SAS console "unless one
// is running" would start a second, new one next to it.

/** Consoles Positron may restore on this start, by Positron session id. */
export class RestoreGate {
  private readonly pending: Set<string>;
  private readonly validated = new Set<string>();
  private readonly done: Promise<void>;
  private finish: () => void = () => {};
  private timer: ReturnType<typeof setTimeout> | undefined;

  /**
   * @param recorded the consoles recorded for a reattach.
   * @param timeoutMs how long to wait for Positron at most.
   * @param onTimeout called with the consoles Positron never asked about:
   *  it won't restore them any more, so their records can go.
   */
  constructor(
    recorded: Iterable<string>,
    timeoutMs: number,
    onTimeout: (unasked: string[]) => void,
  ) {
    this.pending = new Set(recorded);
    this.done = new Promise((resolve) => {
      this.finish = resolve;
    });
    if (this.pending.size === 0) {
      this.finish();
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      const unasked = [...this.pending].filter((id) => !this.validated.has(id));
      this.pending.clear();
      this.finish();
      onTimeout(unasked);
    }, timeoutMs);
  }

  /** Positron will restore this console. */
  willRestore(sessionId: string): void {
    this.validated.add(sessionId);
  }

  /**
   * Positron has restored this console (it is starting it, so it is among
   * Positron's sessions), or won't restore it.
   */
  settle(sessionId: string): void {
    if (this.pending.delete(sessionId) && this.pending.size === 0) {
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = undefined;
      }
      this.finish();
    }
  }

  /** Resolves once no recorded console is waiting to be restored. */
  settled(): Promise<void> {
    return this.done;
  }

  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.pending.clear();
    this.finish();
  }
}
