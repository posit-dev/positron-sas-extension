// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Contexts are the repository's organizing items: organizations, business
// units, projects, studies and so on. This module holds what is decided
// without the server or the UI: which kinds can be created where, how a
// context is opened and closed, and what a deletion takes with it.
import type { ObjectType, RepositoryItem } from "./types";

/** The batch action that opens or closes contexts. */
export const STATE_ACTION = "STATE";

export type ContextState = "ACTIVE" | "CLOSED";

/** Ids of the types that are not contexts: they are items inside a context. */
const NON_CONTEXT_CHILDREN = new Set(["folder", "file"]);

/**
 * The context types the server lets you create inside `parent`, in the
 * server's order. Pass the root's type for the top level. A wrong choice is
 * refused by the server (400), so offering only these avoids that.
 */
export function allowedContextTypes(
  parent: ObjectType | undefined,
  allTypes: ObjectType[],
): ObjectType[] {
  const found: ObjectType[] = [];
  for (const id of parent?.allowableChildTypes ?? []) {
    const type = allTypes.find((candidate) => candidate.id === id);
    if (type?.contextType) {
      found.push(type);
    }
  }
  return found;
}

/** Whether contexts can be created inside items of this type. */
export const canContainContexts = (type: ObjectType | undefined): boolean =>
  (type?.allowableChildTypes ?? []).some((id) => !NON_CONTEXT_CHILDREN.has(id));

/** Only some context types can be opened and closed (projects, studies, ...). */
export const hasStateCapability = (type: ObjectType | undefined): boolean =>
  !!type?.capabilities?.includes("STATE");

export const isClosed = (item: RepositoryItem): boolean =>
  item.state === "CLOSED";

/**
 * The body of the `STATE` batch action. Closing always closes the contexts
 * inside too. Reopening leaves them closed unless `cascade` is set, and a
 * closed context inside blocks deleting its parent, so the choice matters.
 */
export interface StateRequest {
  paths: string[];
  comment: string;
  cascade: boolean;
  state: ContextState;
}

export function buildStateRequest(
  items: RepositoryItem[],
  state: ContextState,
  comment: string,
  includeChildren: boolean,
): StateRequest {
  return {
    paths: items.map((item) => item.path),
    comment,
    // Only reopening has a choice; the server closes everything inside.
    cascade: state === "ACTIVE" && includeChildren,
    state,
  };
}
