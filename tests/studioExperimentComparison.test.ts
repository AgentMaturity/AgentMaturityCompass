import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  revokeSessionByToken,
  verifyTrackedSessionToken,
} from "../src/auth/authApi.js";
import { compareDecisionPackets } from "../src/experiments/nativeDecisionComparison.js";
import { nativeComparisonHtml } from "../src/experiments/nativeComparisonHtml.js";
import {
  getSigningKey,
  getSigningPublicKeyPem,
} from "../src/keys/signingKeys.js";
import { nativeCsrfTokenForSession } from "../src/studio/nativeAdmission.js";
import { generateFullOpenApiSpec } from "../src/studio/openapi.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import {
  cleanupGovernanceFixtures,
  governanceFixture,
  loginAs,
} from "./governor/governanceFixture.js";
import {
  alpha,
  beta,
  comparisonFixture,
} from "./helpers/nativeComparisonFixture.js";

afterEach(cleanupGovernanceFixtures);

it("compares declared uploads with the live workspace key, shows blocked and missing attempts, and refuses untrusted evidence", async () => {
  const { workspace } = governanceFixture();
  const owner = loginAs(workspace, "comparison-owner", ["OWNER"]);
  const reader = loginAs(workspace, "comparison-reviewer", ["AUDITOR"]);
  const api = await startStudioApiServer({
    workspace,
    host: "127.0.0.1",
    port: 0,
    token: "local-test-admin",
  });
  const path = "/api/v1/decision-reads/comparison";
  const token = (user: typeof owner) => readFileSync(user.tokenFile, "utf8");
  const headers = (user: typeof owner) => {
    const session = verifyTrackedSessionToken({
      workspace,
      token: token(user),
    });
    if (!session.payload) throw Error("Fixture session unavailable");
    return {
      cookie: "amc_session=" + token(user),
      origin: api.url,
      "content-type": "application/json",
      "x-amc-native-intent": "task-workspace-v1",
      "x-amc-native-csrf": nativeCsrfTokenForSession(session.payload),
    };
  };
  const ownerHeaders = headers(owner);
  const post = (body: unknown, requestHeaders = ownerHeaders) =>
    fetch(api.url + path, {
      method: "POST",
      headers: requestHeaders,
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const key = getSigningKey(workspace, "artifact-seal");
  const { packet, manifest } = comparisonFixture(workspace, key);
  const first = packet(1, alpha, 10);
  const second = packet(2, alpha, 880, { missing: true });
  const third = packet(3, beta, 200, {
    admission: "independent evidence unavailable",
  });
  const plan = manifest([first, second], [third, null]);
  const selected = [first, second, third].map(({ file }) => ({
    name: file,
    content: readFileSync(join(workspace, file), "utf8"),
  }));
  const upload = { manifest: readFileSync(plan, "utf8"), packets: selected };
  const compared = compareDecisionPackets(
    plan,
    getSigningPublicKeyPem(workspace, "artifact-seal")
  );
  try {
    expect(generateFullOpenApiSpec().paths[path]?.post).toBeDefined();
    const response = await post(upload);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const result = await response.json();
    expect(result).toMatchObject({
      arms: 2,
      verifiedPackets: 3,
      manifestSha256: compared.manifestSha256,
      html: nativeComparisonHtml(compared),
      sessionIds: ["native-1", "native-2", "native-3"],
    });
    expect(result.html).toContain("P50 10, P95 880");
    expect(result.html).toContain("95% case-bootstrap interval 15 to 15");
    expect(result.html).toContain("95% case-bootstrap interval Unavailable");
    expect(result.html).toContain("Missing packet");
    expect(result.html).toContain(
      "report admission: independent evidence unavailable"
    );
    expect(result.html).not.toContain("<case & trace>");
    expect((await post(upload, headers(reader))).status).toBe(403);
    expect(
      (await post(upload, { ...ownerHeaders, "x-amc-native-csrf": "x" })).status
    ).toBe(403);
    expect(
      (
        await post(upload, {
          ...ownerHeaders,
          origin: "http://elsewhere.invalid",
        })
      ).status
    ).toBe(403);
    expect(
      (await post(upload, { ...ownerHeaders, "content-type": "text/plain" }))
        .status
    ).toBe(415);
    expect((await post({ ...upload, key: "caller-key" })).status).toBe(422);
    expect((await post({ ...upload, packets: selected.slice(1) })).status).toBe(
      422
    );
    expect(
      (await post({ ...upload, packets: [...selected, selected[0]] })).status
    ).toBe(422);
    expect(
      (
        await post({
          ...upload,
          packets: [...selected, { name: "unused.json", content: "{}" }],
        })
      ).status
    ).toBe(422);
    expect(
      (
        await post({
          ...upload,
          manifest: upload.manifest.replace(first.file, "../" + first.file),
        })
      ).status
    ).toBe(422);
    const badSignature = selected.map((file, i) =>
      i === 0
        ? { ...file, content: file.content.replace("refund", "edited") }
        : file
    );
    expect((await post({ ...upload, packets: badSignature })).status).toBe(422);
    const foreign = generateKeyPairSync("ed25519")
      .privateKey.export({ type: "pkcs8", format: "pem" })
      .toString();
    const other = comparisonFixture(workspace, foreign).packet(4, beta, 100);
    const foreignPlan = manifest([first, second], [other, null]);
    expect(
      (
        await post({
          manifest: readFileSync(foreignPlan, "utf8"),
          packets: [
            ...selected.slice(0, 2),
            {
              name: other.file,
              content: readFileSync(join(workspace, other.file), "utf8"),
            },
          ],
        })
      ).status
    ).toBe(422);
    expect((await post("x".repeat(8 * 1024 * 1024 + 1))).status).toBe(413);

    if (process.env.AMC_QUALIFICATION_COMPARISON_BROWSER === "1") {
      const { chromium } = await import("@playwright/test");
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage();
        await page
          .context()
          .addCookies([
            { name: "amc_session", value: token(owner), url: api.url },
          ]);
        await page.goto(api.url + "/console/experiments", {
          waitUntil: "domcontentloaded",
        });
        const form = page.locator("#experiment-comparison");
        await form.getByLabel("Comparison manifest").setInputFiles({
          name: "plan.json",
          mimeType: "application/json",
          buffer: Buffer.from(upload.manifest),
        });
        await form.getByLabel("Signed decision packets").setInputFiles(
          selected.map((file) => ({
            name: file.name,
            mimeType: "application/json",
            buffer: Buffer.from(file.content),
          }))
        );
        await form
          .getByRole("button", { name: "Compare candidates" })
          .press("Enter");
        const status = page.locator("#comparison-status");
        await status
          .filter({ hasText: "Verified 3 packets across 2 candidates." })
          .waitFor({ timeout: 12000 });
        const rendered = page.frameLocator("#comparison-report");
        await rendered
          .getByRole("heading", { name: "Native experiment comparison" })
          .waitFor();
        expect(await rendered.getByRole("heading", { level: 2 }).count()).toBe(
          2
        );
        await rendered
          .getByText("Attempt 2 · Missing packet", { exact: false })
          .waitFor();
        await rendered
          .locator("summary")
          .filter({ hasText: "Attempt 1 · inconclusive" })
          .last()
          .click();
        await rendered
          .getByText("report admission: independent evidence unavailable")
          .waitFor();
        await rendered
          .getByText("95% case-bootstrap interval 15 to 15", { exact: false })
          .waitFor();
        await page.getByText("Export signed session evidence").click();
        expect(
          await page
            .getByRole("link", { name: "native-2", exact: true })
            .getAttribute("href")
        ).toBe("/api/v1/evidence/sessions/native-2/export?format=json");
        await form.getByLabel("Signed decision packets").setInputFiles(
          badSignature.map((file) => ({
            name: file.name,
            mimeType: "application/json",
            buffer: Buffer.from(file.content),
          }))
        );
        expect(await page.locator("#comparison-output").isVisible()).toBe(
          false
        );
        await form.getByRole("button", { name: "Compare candidates" }).click();
        await status.filter({ hasText: "Comparison refused" }).waitFor();
      } finally {
        await browser.close();
      }
    }
    revokeSessionByToken({ workspace, token: token(owner) });
    expect((await post(upload)).status).toBe(403);
  } finally {
    await api.close();
  }
}, 90_000);
