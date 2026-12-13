// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { expect } from "chai";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import type { Profile } from "../../src/components/profile";
import {
  R2SAS_CONFIG_FILE,
  isR2sasSupported,
  profileToR2sasConfig,
  r2sasConfigName,
} from "../../src/positron/r2sasConfig";
import {
  CONNECT_COMPUTE_CONTEXT,
  SASPY_CONNECT_CONTEXT_ENV,
  SASPY_CONNECT_INTEGRATION_ENV,
  SASPY_CONNECT_USER_TOKEN_VAR,
  writeSaspyConfig,
} from "../../src/positron/saspyConfig";

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const asProfile = (p: object) => p as Profile;

describe("profileToR2sasConfig", () => {
  it("exports a SAS Viya profile as sas_http with a lazy token and context", () => {
    const config = profileToR2sasConfig(
      "viya",
      asProfile({
        connectionType: "rest",
        endpoint: "https://viya.example.com/",
        context: "SAS Studio compute context",
        clientId: "my-client",
        clientSecret: "s3cr3t",
      }),
    );
    expect(config).to.include('sas_config_names <- "viya"');
    expect(config).to.include("viya <- sas_http(");
    expect(config).to.include('url = "https://viya.example.com/",');
    expect(config).to.include("context = .viya_context,");
    expect(config).to.include("authtoken = .viya_token");
    expect(config).to.include('"SAS Studio compute context"');
    expect(config).to.include('Sys.getenv("SAS_VIYA_TOKEN"');
    expect(config).to.include(".positron-sas");
    // The saved token is for this server only.
    expect(config).to.include('"https://viya.example.com")');
    expect(config).not.to.include("s3cr3t");
    expect(config).not.to.include("my-client");
  });

  it("gets the token of a Posit Connect OAuth integration", () => {
    const config = profileToR2sasConfig(
      "viya",
      asProfile({ connectionType: "rest", endpoint: "https://v" }),
    );
    // Viewer and Service Account integrations, as in the saspy configuration.
    expect(config).to.include("urn:posit:connect:");
    expect(config).to.include("/__api__/v1/oauth/integrations/credentials");
    expect(config).to.include(
      '"urn:ietf:params:oauth:grant-type:token-exchange"',
    );
    expect(config).to.include(`"${SASPY_CONNECT_USER_TOKEN_VAR}"`);
    expect(config).to.include('"CONNECT_CONTENT_SESSION_TOKEN_FILE"');
    expect(config).to.include(`"${SASPY_CONNECT_INTEGRATION_ENV}"`);
    expect(config).to.include("shiny::getDefaultReactiveDomain()");
    // A token without a user runs in the service account's compute context.
    expect(config).to.include(
      `Sys.getenv("${SASPY_CONNECT_CONTEXT_ENV}", "${CONNECT_COMPUTE_CONTEXT}")`,
    );
    expect(config).to.include('!("user_name" %in% names(claims))');
  });

  it("uses the default compute context without one in the profile", () => {
    const config = profileToR2sasConfig(
      "viya",
      asProfile({ connectionType: "rest", endpoint: "https://v" }),
    );
    expect(config).to.include('"SAS Job Execution compute context"');
  });

  it("exports an SSH profile as sas_stdio over ssh", () => {
    const config = profileToR2sasConfig(
      "my server",
      asProfile({
        connectionType: "ssh",
        host: "sas.example.com",
        username: "me",
        port: 2222,
        saspath: "/opt/sas/bin/sas",
        sasOptions: ["-fullstimer", "-nonews"],
      }),
    );
    expect(config).to.include('sas_config_names <- "my_server"');
    expect(config).to.include("my_server <- sas_stdio(");
    expect(config).to.include('saspath = "/opt/sas/bin/sas",');
    expect(config).to.include('host = "sas.example.com",');
    expect(config).to.include('luser = "me",');
    expect(config).to.include("port = 2222,");
    // No comma after the last argument.
    expect(config).to.include('options = c("-fullstimer", "-nonews")\n)');
  });

  it("leaves out what the profile does not set", () => {
    const config = profileToR2sasConfig(
      "s",
      asProfile({ connectionType: "ssh", host: "h", saspath: "/x/sas" }),
    );
    expect(config).not.to.match(/luser|port|options/);
    expect(config).to.include('host = "h"\n)');
  });

  it("marks the placeholder when SAS was not found on the server", () => {
    const config = profileToR2sasConfig(
      "s",
      asProfile({ connectionType: "ssh", host: "h" }),
    );
    expect(config).to.include(
      'saspath = "sas",  # the path of SAS on the server',
    );
  });

  it("exports a local SAS profile as sas_stdio", () => {
    const config = profileToR2sasConfig(
      "local",
      asProfile({
        connectionType: "stdio",
        saspath: "/usr/local/bin/sas",
        sasOptions: ["-fullstimer"],
      }),
    );
    expect(config).to.include("local <- sas_stdio(");
    expect(config).to.include('saspath = "/usr/local/bin/sas",');
    expect(config).to.include('options = "-fullstimer"\n)');
    expect(config).not.to.include("host");
  });

  it("escapes quotes and backslashes in R strings", () => {
    const config = profileToR2sasConfig(
      "s",
      asProfile({ connectionType: "stdio", saspath: 'C:\\SAS "9.4"\\sas.exe' }),
    );
    expect(config).to.include('saspath = "C:\\\\SAS \\"9.4\\"\\\\sas.exe"');
  });

  it("says so for connections r2sas cannot use", () => {
    for (const profile of [
      { connectionType: "iom", host: "h", port: 8591 },
      { connectionType: "com", host: "h" },
      { connectionType: "ssh", host: "h", platform: "windows" },
    ]) {
      const config = profileToR2sasConfig("p", asProfile(profile));
      expect(config).to.include("r2sas cannot use this connection");
      expect(config).not.to.include("sas_config_names");
      expect(isR2sasSupported(asProfile(profile))).to.equal(false);
    }
    expect(
      isR2sasSupported(asProfile({ connectionType: "ssh", host: "h" })),
    ).to.equal(true);
    expect(
      isR2sasSupported(asProfile({ connectionType: "rest", endpoint: "u" })),
    ).to.equal(true);
  });
});

describe("r2sasConfigName", () => {
  it("makes an R identifier of the profile name", () => {
    expect(r2sasConfigName("my server")).to.equal("my_server");
    expect(r2sasConfigName("2fast")).to.equal("sas_2fast");
    expect(r2sasConfigName("_x")).to.equal("sas__x");
    expect(r2sasConfigName("if")).to.equal("sas_if");
  });
});

describe("writing sascfg_personal.R", () => {
  it("writes the R file and keeps a different one as a backup", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r2sas-"));
    try {
      const first = writeSaspyConfig(
        dir,
        "a <- 1",
        new Date(),
        R2SAS_CONFIG_FILE,
      );
      expect(first.path).to.equal(path.join(dir, "sascfg_personal.R"));
      expect(first.status).to.equal("written");
      expect(
        writeSaspyConfig(dir, "a <- 1", new Date(), R2SAS_CONFIG_FILE).status,
      ).to.equal("unchanged");
      const second = writeSaspyConfig(
        dir,
        "a <- 2",
        new Date(),
        R2SAS_CONFIG_FILE,
      );
      expect(second.backupPath).to.match(
        /sascfg_personal\.R\.old-\d{8}-\d{6}$/,
      );
      expect(fs.readFileSync(second.backupPath ?? "", "utf8")).to.equal(
        "a <- 1\n",
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
