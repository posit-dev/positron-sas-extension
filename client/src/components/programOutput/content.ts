// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// Writes a run's output beside a program in SAS Content or on a SAS server.
// Their URIs name a resource by ID, so the files are found and created
// through the program's folder, not by changing the URI.
//
// Nothing here imports `vscode`, so it can be unit tested.
import type { Uri } from "vscode";

import type { ContentModel } from "../ContentNavigator/ContentModel";
import { outputNames } from "./core";
import type { ProgramOutput, WriteResult } from "./core";

export type OutputModel = Pick<
  ContentModel,
  | "getResourceByUri"
  | "getParent"
  | "getChildren"
  | "createFile"
  | "saveContentToUri"
  | "getContentByUri"
>;

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/**
 * Create or replace each file in the program's folder, going on after one
 * fails. Throws when the program or its folder can't be found.
 */
export async function writeBesideContent(
  model: OutputModel,
  program: Uri,
  output: ProgramOutput,
): Promise<WriteResult> {
  const item = await model.getResourceByUri(program);
  const folder = await model.getParent(item);
  if (!folder) {
    throw new Error(`No folder found for ${item.name}`);
  }
  const children = await model.getChildren(folder);

  const result: WriteResult = { written: [], failed: [] };
  for (const { name, text } of outputNames(item.name, output)) {
    const content = new TextEncoder().encode(text);
    try {
      const existing = children.find((child) => child.name === name);
      if (existing) {
        // Reading the item first gets the version an update has to name.
        await model.getResourceByUri(existing.vscUri);
        await model.saveContentToUri(existing.vscUri, content);
        // Some adapters don't report a failed update, so look.
        const saved = await model.getContentByUri(existing.vscUri);
        if (!sameBytes(content, saved)) {
          throw new Error(`${name} could not be replaced`);
        }
      } else if (!(await model.createFile(folder, name, content.buffer))) {
        throw new Error(`${name} could not be created`);
      }
      result.written.push(name);
    } catch (error) {
      result.failed.push({
        uri: name,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return result;
}
