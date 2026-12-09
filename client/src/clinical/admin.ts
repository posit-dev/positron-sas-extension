// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { isAxiosError } from "axios";

/**
 * Administration of SAS Clinical Acceleration has two modes that exclude each
 * other (verified on a server):
 * - Top-level actions (create an organization or business unit, rename or
 *   delete a top-level context) need the header below and membership in the
 *   ClinicalAdministrators group. Without it the server answers 403, error
 *   145021.
 * - Inside a context the same header is rejected: 403, error 145022.
 * So the header is sent per request, only for top-level actions.
 */
export const ADMIN_AUTHORIZATION_HEADER = "X-SAS-Clinical-Authorization";
export const ADMIN_AUTHORIZATION_VALUE = "ADMIN";

/** The group in the access token's `authorities` claim that marks an admin. */
export const CLINICAL_ADMINISTRATORS = "ClinicalAdministrators";

/** Request options that run one request in administrator mode. */
export function adminRequestConfig(): { headers: Record<string, string> } {
  return {
    headers: { [ADMIN_AUTHORIZATION_HEADER]: ADMIN_AUTHORIZATION_VALUE },
  };
}

/**
 * The groups and authorities in an access token. The token is a JWT, which
 * SAS Viya issues with an `authorities` claim. Nothing is verified here: the
 * server decides what the user may do. This only decides what to offer.
 */
export function tokenAuthorities(accessToken?: string): string[] {
  const payload = accessToken?.split(".")[1];
  if (!payload) {
    return [];
  }
  try {
    const claims: unknown = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    );
    if (claims && typeof claims === "object" && "authorities" in claims) {
      const { authorities } = claims;
      if (Array.isArray(authorities)) {
        return authorities.filter(
          (authority): authority is string => typeof authority === "string",
        );
      }
    }
  } catch {
    // Not a JWT (an opaque token): no groups can be read from it.
  }
  return [];
}

/** True when the token says the user is a Clinical Acceleration administrator. */
export function isClinicalAdmin(accessToken?: string): boolean {
  return tokenAuthorities(accessToken).includes(CLINICAL_ADMINISTRATORS);
}

/** What the server's refusals of administrative requests mean. */
export type AdminErrorKind =
  /** 145021: the action needs administrator mode and the user is no admin. */
  | "adminRequired"
  /** 145022: administrator mode was used where it is not allowed. */
  | "adminNotAllowed"
  /** 145200: the user lacks a privilege such as Permanently Delete Items. */
  | "privilegeMissing"
  /** 145111: an item inside is closed, which blocks changes such as a delete. */
  | "closedItem"
  /** 145193: the user has no administrative permission on the item (not its owner). */
  | "noAdminPermission";

const ADMIN_ERROR_CODES: Record<number, AdminErrorKind> = {
  145021: "adminRequired",
  145022: "adminNotAllowed",
  145200: "privilegeMissing",
  145111: "closedItem",
  145193: "noAdminPermission",
};

/**
 * Refusals that administrator mode resolves for an administrator, on a
 * top-level context they do not own and hold no role in (checked on a
 * server): a missing privilege (145200), no administrative permission
 * (145193), or the header itself (145021). Inside a context the header is
 * refused (145022), so a repeat there fails and the first answer stands.
 */
export const isAdminModeFixable = (kind: AdminErrorKind | undefined): boolean =>
  kind === "adminRequired" ||
  kind === "noAdminPermission" ||
  kind === "privilegeMissing";

/** Classify an axios error from the repository, if it is an admin refusal. */
export function adminErrorKind(error: unknown): AdminErrorKind | undefined {
  if (!isAxiosError(error)) {
    return undefined;
  }
  const data: unknown = error.response?.data;
  if (data && typeof data === "object" && "errorCode" in data) {
    const { errorCode } = data;
    if (typeof errorCode === "number") {
      return ADMIN_ERROR_CODES[errorCode];
    }
  }
  return undefined;
}
