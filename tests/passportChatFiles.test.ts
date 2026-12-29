import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { expect, test } from "vitest";
import { passportVerifyBytesForApi } from "../src/passport/passportApi.js";
import { isOwnerPath } from "../src/studio/nativeAdmission.js";
import { workspaceSelfTrust } from "../src/trust/trustContext.js";
import { at, ownFolder } from "./helpers/keptChats.js";

ownFolder();

test("only an owner can download a passport and a repeated check leaves no temporary copies", () => {
  expect(isOwnerPath("/api/v1/passports/file")).toBe(true);
  const copies = () => readdirSync(tmpdir()).filter(name => /^amc-passport-(check|verify)-/.test(name)).sort();
  const before = copies(), trust = workspaceSelfTrust(at.folder);
  for (const data of ["", "not a passport", "not a passport"]) {
    const result = passportVerifyBytesForApi({ workspace: at.folder, data: Buffer.from(data).toString("base64"), trust });
    expect(result.ok).toBe(false);
    expect(result.signedHere).toBe(false);
    expect(copies()).toEqual(before);
  }
});
