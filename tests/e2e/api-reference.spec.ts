import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { AxeBuilder } from "@axe-core/playwright";
import YAML from "yaml";

test("API reference updates local examples without sending a request or forwarding private input", async ({ page }) => {
  const origin = "https://reference.test";
  const unexpected: string[] = [];
  await page.route("**/*", route => {
    const address = route.request().url();
    if (address === origin + "/openapi.yaml") {
      // A YAML formatter can quote local server URLs. Cover both quote styles and unquoted input.
      const yaml = readFileSync("website/openapi.yaml", "utf8")
        .replace("- url: http://localhost:3212/api", "- url: 'http://localhost:3212/api'")
        .replace("- url: http://127.0.0.1:3212", '- url: "http://127.0.0.1:3212"');
      return route.fulfill({ contentType: "text/yaml", body: yaml });
    }
    if (address.startsWith(origin + "/look/swagger/")) return route.abort();
    if (address.startsWith(origin + "/look/")) return route.fulfill({ path: "website" + new URL(address).pathname });
    if (["/api.html", "/brand.css", "/tokens.css"].some(path => address === origin + path)) {
      return route.fulfill({ path: "website" + new URL(address).pathname });
    }
    if (route.request().resourceType() !== "font") unexpected.push(new URL(address).origin);
    return route.abort();
  });
  // Capture the exact Swagger input. CI has no CDN dependency and sends no API request.
  await page.addInitScript(() => {
    type Definition = { url: string; text: string; ok: boolean };
    const capture = async (options: {
      url: string; validatorUrl?: unknown; supportedSubmitMethods?: string[]; deepLinking: boolean;
      requestInterceptor?: (request: { url: string }) => { url: string };
      responseInterceptor?: (response: Definition) => Definition;
      onComplete?: () => void;
    }) => {
      const url = new URL(options.url, location.href).href;
      const address = options.requestInterceptor?.({ url }).url ?? url;
      const result = await fetch(address);
      const response = { url: result.url, text: await result.text(), ok: result.ok };
      const body = (options.responseInterceptor?.(response) ?? response).text;
      let externalBlocked = false;
      try { options.requestInterceptor?.({ url: "https://untrusted.example/schema" }); }
      catch { externalBlocked = true; }
      options.onComplete?.();
      Object.assign(window, { rendered: { address, body, externalBlocked, deepLinking: options.deepLinking,
        methods: options.supportedSubmitMethods, validator: options.validatorUrl } });
    };
    Object.assign(window, { SwaggerUIBundle: Object.assign(capture, { presets: {} }) });
  });
  const rendered = () => page.evaluate(() =>
    (window as unknown as { rendered?: { body: string; methods: string[]; validator: unknown } }).rendered);
  await page.goto(origin + "/api.html");
  await expect.poll(async () => (await rendered())?.body.includes("127.0.0.1:3212/api"), { timeout: 4000 }).toBe(true);
  // Nested references need a hierarchical base. A blob URL renders the index but breaks the request schemas.
  expect(await rendered()).toMatchObject({ address: origin + "/openapi.yaml", externalBlocked: true, deepLinking: false, methods: [], validator: null });
  const input = page.getByLabel("Server address");
  // The text says what to do with /api, so the field shows the address to its end.
  expect(await input.evaluate(field => field.scrollWidth - field.clientWidth)).toBe(0);
  await input.fill("https://studio.example/team/api/");
  await input.press("Enter");
  await expect.poll(async () => (await rendered())?.body.includes("https://studio.example/team/api")).toBe(true);
  const body = (await rendered())!.body;
  const published = YAML.parse(readFileSync("website/openapi.yaml", "utf8"));
  const changed = YAML.parse(body);
  expect(changed.servers[0].url).toBe("https://studio.example/team/api");
  expect(changed.servers.slice(1)).toEqual(published.servers.slice(1));
  expect(Object.keys(changed.paths)).toEqual(Object.keys(published.paths));
  expect(body).not.toMatch(/- url: ["']?http:\/\/(?:localhost|127\.0\.0\.1):/);
  expect(body).toContain("https://studio.example/team");
  await input.fill("https://someone:private@studio.example/api");
  await page.getByRole("button", { name: "Show" }).click();
  await expect(input).toHaveAttribute("aria-invalid", "true");
  expect((await rendered())!.body).toBe(body);
  expect(unexpected).toEqual([]);
});

test("the pinned renderer opens nested examples by keyboard on a phone without contacting a model", async ({ page }) => {
  test.setTimeout(90_000);
  const resolveAsset = createRequire(import.meta.url).resolve;
  const origin = "https://reference.test";
  const unexpected: string[] = [];
  page.on("pageerror", error => unexpected.push(error.message));
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    const font = /^\/fonts\/((inter|space-mono)-latin-\d+-normal\.woff2)$/.exec(url.pathname);
    if (font && url.origin === origin) return route.fulfill({ path: "node_modules/@fontsource/" + font[2] + "/files/" + font[1] });
    if (url.origin === origin && /^\/(api\.html|openapi\.yaml|brand\.css|tokens\.css|favicon[\w.-]*|manifest\.json|apple-touch-icon\.png)$/.test(url.pathname)) {
      return route.fulfill({ path: "website" + url.pathname });
    }
    const asset = /^\/look\/swagger\/(swagger-ui-bundle\.js|swagger-ui\.css)$/.exec(url.pathname);
    if (asset && url.origin === origin) {
      return route.fulfill({ path: resolveAsset("swagger-ui-dist/" + asset[1]), headers: { "Access-Control-Allow-Origin": "*" } });
    }
    if (url.origin === origin && url.pathname.startsWith("/look/")) return route.fulfill({ path: "website" + url.pathname });
    unexpected.push(url.origin + url.pathname);
    return route.abort();
  });
  await page.setViewportSize({ width: 375, height: 836 });
  await page.goto(origin + "/api.html");
  const server = page.getByLabel("Server for the examples", { exact: true });
  await expect(server).toHaveValue("http://127.0.0.1:3212/api", { timeout: 30_000 });
  await page.getByLabel("Server address").fill("https://preview.example/teams/api/");
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await expect(server).toHaveValue("https://preview.example/teams/api", { timeout: 30_000 });
  await page.getByLabel("Filter operations by tag or path").fill("A4 Forge");
  await expect(page.locator(".opblock-tag")).toHaveCount(1);
  const operation = page.locator(".opblock").filter({ hasText: "/v1/a4/connections/practice" });
  const toggle = operation.locator("button.opblock-summary-control");
  await toggle.focus();
  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Space");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Enter");
  await expect(operation.locator(".opblock-section-request-body")).toContainText(/"action"\s*:\s*"choices"/);
  await expect(page.locator(".errors-wrapper:visible, .try-out__btn, .auth-wrapper:visible, .authorization__btn:visible")).toHaveCount(0);
  const audit = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(audit.violations.map(issue => [issue.id, issue.nodes[0]?.target])).toEqual([]);
  for (const width of [375, 320, 1440]) {
    await page.setViewportSize({ width, height: 836 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
  }
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator(".expand-operation path").first()).not.toHaveCSS("fill", "rgb(0, 0, 0)");
  expect(unexpected).toEqual([]);
});
