// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";
import { readFileSync } from "fs";

import { stepCodeOf } from "../../src/flows/stepCode";

const generated = `/* region: Generated flow setup */
%macro _flw_action_start(nodes); %mend;
/* endregion */
/*===========================================================================*
* Swimlane name:    Lane
* Node ID:          id-lane
*============================================================================*/

/*===========================================================================*
* Node name:        Import
* Node ID:          id-1
*
* Output Tables:
*   WORK.A
*----------------------------------------------------------------------------*/

/* region: Generated step setup */

%_flw_action_start(id-1);
/* endregion */

data work.a; x = 1; run;

/* region: Generated step cleanup for Import */
%_flw_action_end(id-1, WORK.A, WORK, "A");
/* endregion */

/*===========================================================================*
* Node name:        Query
* Node ID:          id-10
*----------------------------------------------------------------------------*/

/* region: Generated step setup */
%_flw_action_start(id-10);
/* endregion */

proc sql; select * from work.a; quit;

/* region: Generated step cleanup for Query */
%_flw_action_end(id-10, , , );
/* endregion */
`;

describe("stepCodeOf", () => {
  it("returns the step's header and code without setup and cleanup", () => {
    const code = stepCodeOf(generated, "id-1");
    expect(code).to.contain("Node name:        Import");
    expect(code).to.contain("data work.a; x = 1; run;");
    expect(code).to.not.contain("_flw_action_start");
    expect(code).to.not.contain("_flw_action_end");
    expect(code).to.not.contain("proc sql");
  });

  it("does not mix up an id with another that starts the same", () => {
    const code = stepCodeOf(generated, "id-10");
    expect(code).to.contain("proc sql");
    expect(code).to.not.contain("data work.a");
  });

  it("is undefined for a node the code has nothing for", () => {
    expect(stepCodeOf(generated, "id-99")).to.equal(undefined);
  });

  it("finds each step of a real flow's generated code", function () {
    // Needs the generated code of the reference flow; skipped elsewhere.
    const path = process.env.FLOW_GENERATED_SAS;
    if (!path) {
      this.skip();
    }
    const text = readFileSync(path, "utf8");
    for (const id of [
      "id-1670433998181-43284",
      "id-1670434589580-44516",
      "id-1670434667897-45356",
    ]) {
      const code = stepCodeOf(text, id);
      expect(code, id).to.be.a("string");
      expect(code).to.not.contain("%_flw_action_end");
    }
  });
});
