// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { Disposable, commands } from "vscode";

import * as sinon from "sinon";

type Handler = (...args: unknown[]) => unknown;

/**
 * Gives a test its own table of commands, until `sinon.restore()`.
 *
 * This extension activates at startup (`onStartupFinished`), so in the VS Code
 * host it has already registered commands such as `SAS.viewTable`, and VS Code
 * refuses to register an id twice. A test that builds a navigator and calls
 * `getSubscriptions()` registers into the private table instead.
 * `executeCommand` runs the private handler of an id first, and passes other
 * ids on to VS Code.
 */
export function isolateCommands(): void {
  const handlers = new Map<string, Handler>();
  const executeCommand = commands.executeCommand;

  sinon
    .stub(commands, "registerCommand")
    .callsFake((command: string, callback: Handler) => {
      handlers.set(command, callback);
      return new Disposable(() => {
        if (handlers.get(command) === callback) {
          handlers.delete(command);
        }
      });
    });

  sinon
    .stub(commands, "executeCommand")
    .callsFake((command: string, ...args: unknown[]) => {
      const handler = handlers.get(command);
      return handler
        ? Promise.resolve(handler(...args))
        : executeCommand(command, ...args);
    });
}
