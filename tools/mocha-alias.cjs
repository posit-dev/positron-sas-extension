// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
//
// pyright-internal-* deep-import `vscode-languageserver/lib/common/progress`,
// which the "exports" map of the vscode-languageserver 10.x they bring along
// doesn't expose. The bundles alias it to the server's own copy (see
// `alias` in tools/build.mjs and webpack.config.js); tests run from source and
// need the same alias, as soon as one of them loads a pyright provider.
const Module = require("module");
const path = require("path");

const progress = path.resolve(
  __dirname,
  "../server/node_modules/vscode-languageserver/lib/common/progress.js",
);

const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === "vscode-languageserver/lib/common/progress") {
    return progress;
  }
  return resolveFilename.call(this, request, ...rest);
};
