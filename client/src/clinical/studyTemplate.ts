// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Folder layouts for new contexts: the extension's own basic layout and the
// ones a team lists in the `SAS.clinical.contextTemplates` setting. A
// template is a name and the folders to create, as paths such as
// `data/sdtm`. No vscode import, so it is unit tested directly.
import { validateFolderName } from "./utils";

export interface ContextTemplate {
  name: string;
  description?: string;
  /** Folders to create inside the new context, as `a/b` paths. */
  folders: string[];
}

/** Offered when no template is configured, and always as the first choice. */
export const BASIC_TEMPLATE: ContextTemplate = {
  name: "Basic layout",
  description: "data (sdtm, adam), programs, outputs and documentation",
  folders: ["data/sdtm", "data/adam", "programs", "outputs", "documentation"],
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/**
 * The templates in the setting's value. Entries that are not a name with a
 * list of folders are left out, as are folders that are not text.
 */
export function parseTemplates(value: unknown): ContextTemplate[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((entry) => {
    if (
      !isRecord(entry) ||
      typeof entry.name !== "string" ||
      !entry.name.trim() ||
      !Array.isArray(entry.folders)
    ) {
      return [];
    }
    return [
      {
        name: entry.name.trim(),
        description:
          typeof entry.description === "string" ? entry.description : undefined,
        folders: entry.folders.filter(
          (folder): folder is string => typeof folder === "string",
        ),
      },
    ];
  });
}

/**
 * The folders to create, parents before the folders inside them. `invalid`
 * is the path that cannot be created; then there is nothing to create.
 */
export interface FolderPlan {
  folders: string[];
  invalid?: string;
}

/**
 * Turn `a/b` paths into an ordered list in which every folder comes after the
 * one it is in, without repeats. A path with an invalid name stops the plan,
 * so nothing is created from a layout the server would refuse halfway.
 */
export function planFolders(paths: string[]): FolderPlan {
  const planned = new Set<string>();
  for (const path of paths) {
    const segments = path.split("/").filter((segment) => segment !== "");
    if (segments.length === 0) {
      return { folders: [], invalid: path };
    }
    for (let i = 0; i < segments.length; i++) {
      if (validateFolderName(segments[i])) {
        return { folders: [], invalid: path };
      }
      planned.add(segments.slice(0, i + 1).join("/"));
    }
  }
  return {
    // Sorting by depth keeps the order of the paths within a level.
    folders: [...planned].sort(
      (a, b) => a.split("/").length - b.split("/").length,
    ),
  };
}

/** The folder a planned path goes into, or "" for the context itself. */
export const parentPath = (path: string): string =>
  path.split("/").slice(0, -1).join("/");

/** The name of the folder a planned path creates. */
export const folderName = (path: string): string =>
  path.split("/").pop() ?? path;
