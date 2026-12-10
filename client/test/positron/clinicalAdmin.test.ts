// Copyright © 2026, Posit Software, PBC. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0
import { AxiosError, AxiosHeaders } from "axios";
import { expect } from "chai";

import {
  ADMIN_AUTHORIZATION_HEADER,
  adminErrorKind,
  adminRequestConfig,
  isAdminModeFixable,
  isClinicalAdmin,
  isDetectedClinicalAdmin,
  onDidChangeDetectedClinicalAdmin,
  repositoryHeader,
  setDetectedClinicalAdmin,
  tokenAuthorities,
} from "../../src/clinical/admin";

/** A token as SAS Viya issues them: a JWT whose payload has `authorities`. */
const token = (claims: Record<string, unknown>): string =>
  [
    Buffer.from('{"alg":"RS256"}').toString("base64url"),
    Buffer.from(JSON.stringify(claims)).toString("base64url"),
    "signature",
  ].join(".");

/** An axios error as the repository answers it. */
const refusal = (status: number, data: unknown): AxiosError =>
  new AxiosError("Request failed", "ERR_BAD_REQUEST", undefined, undefined, {
    status,
    statusText: "",
    data,
    headers: {},
    config: { headers: new AxiosHeaders() },
  });

describe("clinical administration", () => {
  describe("tokenAuthorities", () => {
    it("reads the authorities claim", () => {
      expect(
        tokenAuthorities(
          token({ authorities: ["ClinicalAdministrators", "Other"] }),
        ),
      ).to.deep.equal(["ClinicalAdministrators", "Other"]);
    });

    it("ignores values that are not strings", () => {
      expect(
        tokenAuthorities(token({ authorities: ["A", 3, null, "B"] })),
      ).to.deep.equal(["A", "B"]);
    });

    it("gives nothing for tokens it cannot read", () => {
      expect(tokenAuthorities(undefined)).to.deep.equal([]);
      expect(tokenAuthorities("")).to.deep.equal([]);
      expect(tokenAuthorities("opaque-token")).to.deep.equal([]);
      expect(tokenAuthorities("a.%%%.c")).to.deep.equal([]);
      expect(tokenAuthorities(token({ user_name: "x" }))).to.deep.equal([]);
      expect(tokenAuthorities(token({ authorities: "text" }))).to.deep.equal(
        [],
      );
    });
  });

  describe("isClinicalAdmin", () => {
    it("is true for members of ClinicalAdministrators", () => {
      expect(
        isClinicalAdmin(
          token({
            authorities: ["SASAdministrators", "ClinicalAdministrators"],
          }),
        ),
      ).to.be.true;
    });

    it("is false for other users and unreadable tokens", () => {
      // Other Clinical Acceleration administrator groups do not count: they
      // do not allow the top-level actions.
      expect(
        isClinicalAdmin(
          token({
            authorities: ["ClinicalJobAdministrators", "SASAdministrators"],
          }),
        ),
      ).to.be.false;
      expect(isClinicalAdmin(token({ authorities: [] }))).to.be.false;
      expect(isClinicalAdmin("opaque-token")).to.be.false;
      expect(isClinicalAdmin(undefined)).to.be.false;
    });
  });

  describe("adminRequestConfig", () => {
    it("asks the server for administrator mode", () => {
      expect(adminRequestConfig().headers).to.deep.equal({
        [ADMIN_AUTHORIZATION_HEADER]: "ADMIN",
      });
      expect(ADMIN_AUTHORIZATION_HEADER).to.equal(
        "X-SAS-Clinical-Authorization",
      );
    });

    it("gives a new object each time, so callers can extend it", () => {
      expect(adminRequestConfig()).to.not.equal(adminRequestConfig());
    });
  });

  describe("adminErrorKind", () => {
    it("recognises the three refusals by error code", () => {
      expect(adminErrorKind(refusal(403, { errorCode: 145021 }))).to.equal(
        "adminRequired",
      );
      expect(adminErrorKind(refusal(403, { errorCode: 145022 }))).to.equal(
        "adminNotAllowed",
      );
      expect(adminErrorKind(refusal(403, { errorCode: 145200 }))).to.equal(
        "privilegeMissing",
      );
      expect(adminErrorKind(refusal(400, { errorCode: 145111 }))).to.equal(
        "closedItem",
      );
      expect(adminErrorKind(refusal(403, { errorCode: 145193 }))).to.equal(
        "noAdminPermission",
      );
    });

    it("leaves other errors alone", () => {
      expect(adminErrorKind(refusal(400, { errorCode: 145116 }))).to.be
        .undefined;
      expect(adminErrorKind(refusal(500, "text"))).to.be.undefined;
      expect(adminErrorKind(refusal(403, { errorCode: "145021" }))).to.be
        .undefined;
      expect(adminErrorKind(new Error("boom"))).to.be.undefined;
      expect(adminErrorKind(undefined)).to.be.undefined;
    });
  });

  describe("isAdminModeFixable", () => {
    it("is true for the refusals administrator mode resolves", () => {
      for (const kind of [
        "adminRequired",
        "noAdminPermission",
        "privilegeMissing",
      ] as const) {
        expect(isAdminModeFixable(kind)).to.be.true;
      }
    });

    it("is false for the others, where a repeat would not help", () => {
      // The header is refused inside a context, and a closed item stays closed.
      expect(isAdminModeFixable("adminNotAllowed")).to.be.false;
      expect(isAdminModeFixable("closedItem")).to.be.false;
      expect(isAdminModeFixable(undefined)).to.be.false;
    });
  });
});

describe("Clinical Repository header", () => {
  it("shows the user, marked when they are an administrator", () => {
    expect(repositoryHeader("michael", false)).to.equal("michael");
    expect(repositoryHeader("michael", true)).to.equal(
      "michael · Administrator",
    );
    expect(repositoryHeader("michael", true, "Admin")).to.equal(
      "michael · Admin",
    );
  });

  it("shows nothing or the mark alone while the user is unknown", () => {
    expect(repositoryHeader(undefined, false)).to.equal(undefined);
    expect(repositoryHeader(undefined, true)).to.equal("Administrator");
  });
});

describe("detected administrator state", () => {
  afterEach(() => setDetectedClinicalAdmin(false));

  it("tells listeners only when the value changes", () => {
    let changes = 0;
    const listener = onDidChangeDetectedClinicalAdmin(() => changes++);
    setDetectedClinicalAdmin(false);
    expect(changes).to.equal(0);
    setDetectedClinicalAdmin(true);
    setDetectedClinicalAdmin(true);
    expect(changes).to.equal(1);
    expect(isDetectedClinicalAdmin()).to.equal(true);
    listener.dispose();
    setDetectedClinicalAdmin(false);
    expect(changes).to.equal(1);
  });
});
