// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import {
  AgentAuthMethod,
  AuthHandlerMiddleware,
  AuthenticationType,
  ConnectConfig,
  KeyboardInteractiveAuthMethod,
  PasswordAuthMethod,
  PublicKeyAuthMethod,
} from "ssh2";

import { AuthHandler } from "./auth";
import {
  CONNECT_READY_TIMEOUT,
  KEEPALIVE_INTERVAL,
  KEEPALIVE_UNANSWERED_THRESHOLD,
} from "./const";
import { DEFAULT_SSH_PORT_NUMBER, sshUsername } from "./defaults";
import { KeyAttempts, publicKeyAttempts, publicKeyAuth } from "./keys";

export interface SSHConnectionConfig {
  host: string;
  /** Default: 22. */
  port?: number;
  /** Default: the user name on this machine. */
  username?: string;
  privateKeyFilePath?: string;
}

/**
 * The ssh2 connect options for a profile, with the same timeouts,
 * keepalives and authentication as the SSH session: a private key file,
 * then the SSH agent, a password or keyboard-interactive prompts.
 * `onError` gets errors from the prompts.
 */
export function sshConnectConfig(
  config: SSHConnectionConfig,
  onError: (error: unknown) => void,
  authHandler = new AuthHandler(),
): ConnectConfig {
  // The user to sign in as, by default the local user, as with `ssh`.
  config = { ...config, username: sshUsername(config) };
  const authenticate = createAuthMiddleware(config, authHandler, onError);
  return {
    host: config.host,
    port: config.port ?? DEFAULT_SSH_PORT_NUMBER,
    username: config.username,
    readyTimeout: CONNECT_READY_TIMEOUT,
    keepaliveInterval: KEEPALIVE_INTERVAL,
    keepaliveCountMax: KEEPALIVE_UNANSWERED_THRESHOLD,
    authHandler: (methodsLeft, partialSuccess, callback) => (
      authenticate(methodsLeft, partialSuccess, callback),
      undefined
    ),
  };
}

/** The authentication of `SSHSession.handleSSHAuthentication`, for one connection. */
function createAuthMiddleware(
  config: SSHConnectionConfig,
  authHandler: AuthHandler,
  onError: (error: unknown) => void,
): AuthHandlerMiddleware {
  // ssh2 stops authenticating when it's given false.
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  const END_AUTH = false as unknown as AuthenticationType;
  let remaining: AuthenticationType[] = [];
  const keys = new KeyAttempts(() => publicKeyAttempts(config));
  return async (authsLeft, partialSuccess, nextAuth) => {
    if (!authsLeft) {
      // A new connection: start over with the keys.
      keys.reset();
      // "none" makes the server send the methods it supports.
      return nextAuth({ type: "none", username: config.username });
    }
    if (authsLeft.length === 0) {
      return nextAuth(END_AUTH);
    }
    if (remaining.length === 0 || partialSuccess) {
      remaining = [...authsLeft];
    }
    const authMethod = remaining.shift();
    try {
      let authPayload:
        | PublicKeyAuthMethod
        | AgentAuthMethod
        | PasswordAuthMethod
        | KeyboardInteractiveAuthMethod
        | undefined;
      switch (authMethod) {
        case "publickey": {
          // One key per call: offer "publickey" again while keys are left.
          const { attempt, more } = keys.next();
          if (more) {
            remaining.unshift("publickey");
          }
          authPayload = await publicKeyAuth(
            attempt,
            config.username,
            authHandler,
          );
          break;
        }
        case "password":
          authPayload = await authHandler.passwordAuth(config.username);
          break;
        case "keyboard-interactive":
          authPayload = await authHandler.keyboardInteractiveAuth(
            config.username,
          );
          break;
        default:
          return nextAuth(authMethod);
      }
      // Without a key to try, the payload is undefined, and ssh2 skips to
      // the next method.
      return nextAuth(authPayload);
    } catch (e) {
      onError(e);
      return nextAuth(END_AUTH);
    }
  };
}
