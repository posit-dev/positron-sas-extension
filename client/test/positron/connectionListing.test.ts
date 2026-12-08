// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";

import {
  LISTING_CLOSE,
  extractListingFileName,
  listingFromFile,
  listingOpenCode,
} from "../../src/connection/listing";

const id = "6f1e2d3c-4b5a-4987-a6b5-c4d3e2f1a0b9";

describe("connection listing (#255)", () => {
  it("names the file after the id, in WORK", () => {
    expect(listingOpenCode(id)).to.equal(`ods listing file="${id}.lst";`);
    expect(LISTING_CLOSE).to.equal("ods listing close;");
  });

  it("finds the file name in a line of code", () => {
    expect(extractListingFileName(listingOpenCode(id), "")).to.equal(id);
    expect(
      extractListingFileName(`  ${listingOpenCode(id.toUpperCase())}`, ""),
    ).to.equal(id.toUpperCase());
  });

  it("only takes a name the extension made", () => {
    expect(extractListingFileName('ods listing file="mine.lst";', "")).to.equal(
      "",
    );
    expect(
      extractListingFileName('ods listing file="/tmp/x/' + id + '.lst";', ""),
    ).to.equal("");
    expect(extractListingFileName("proc print; run;", "kept")).to.equal("kept");
  });

  it("is used by stdio and SSH only", () => {
    expect(listingFromFile("stdio")).to.equal(true);
    expect(listingFromFile("ssh")).to.equal(true);
    for (const type of ["rest", "iom", "com", "", undefined]) {
      expect(listingFromFile(type), String(type)).to.equal(false);
    }
  });
});
