// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// The layout of a view that shows several lists as top-level groups (see
// groupedTree.ts). Nothing here imports `vscode`, so it is unit tested.

/** A list in the view, as far as the layout is concerned. */
export interface SectionState {
  id: string;
  available: boolean;
}

/**
 * What the root of the view shows: one group per available list, or, when
 * only one list is available, that list's own items without a group around
 * them (a local or SSH profile has background jobs only).
 */
export type RootLayout =
  | { kind: "groups"; ids: string[] }
  | { kind: "flat"; id: string }
  | { kind: "empty" };

export function rootLayout(sections: SectionState[]): RootLayout {
  const ids = sections.filter((s) => s.available).map((s) => s.id);
  if (ids.length === 0) {
    return { kind: "empty" };
  }
  if (ids.length === 1) {
    return { kind: "flat", id: ids[0] };
  }
  return { kind: "groups", ids };
}

/**
 * The parent of an item of a list: the parent its own list gives it, or, for
 * an item at the top of its list, the list's group, unless the view shows that
 * list without a group.
 */
export function parentOf<T>(
  ownParent: T | undefined,
  group: T,
  layout: RootLayout,
): T | undefined {
  if (ownParent !== undefined) {
    return ownParent;
  }
  return layout.kind === "groups" ? group : undefined;
}
