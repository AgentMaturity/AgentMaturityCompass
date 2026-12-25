/** Complete the real two-step sign-in when the operator fixture enrolled an authenticator. */
export async function submitFixtureLogin(page, credentials) {
  await page.locator("#loginUser").fill(credentials.username);
  await page.locator("#loginPass").fill(credentials.password);
  await page.locator("#loginBtn").click();
  if (credentials.ownerCode) {
    const input = page.locator("#ownerCode");
    await input.waitFor({ state: "visible", timeout: 15000 });
    const code = credentials.ownerCode();
    if (!code) throw new Error("An enrolled owner fixture must supply the next authenticator code.");
    await input.fill(code);
    await page.locator("#ownerContinue").click();
  }
}
