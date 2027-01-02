import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { rootCertificates } from "node:tls";
import { expect, test, vi } from "vitest";
import { certificateNames, nameSavedCertificate, proxyFromSettings, readSavedNetwork, saveNetwork, shellNetwork, typedCertificates, typedDirect, typedProxy, withSavedNetwork } from "../../src/net/networkFile.js";
import { commandCertificates } from "../../src/sandbox/egress/commandCertificates.js";
import { setMode } from "../../src/mode/mode.js";
import { at } from "../settings/home.js";
import { ownWorkspace } from "../settings/workspace.js";

ownWorkspace();
const proxy = "http://proxy.example.org:9000";
const change = () => ({ workspace: at.project, owner: { userId: "1", username: "owner" }, checkOwner: vi.fn(), proxy, direct: ["internal"], seen: null });

test("the owner can save a proxy and certificate and shell choices take precedence", async () => {
  vi.stubEnv("NODE_EXTRA_CA_CERTS", undefined);
  vi.stubEnv("AMC_NETWORK_FROM_SETTINGS", undefined);
  expect(commandCertificates(at.home)).toEqual({});
  const input = change();
  await saveNetwork({ ...input, certificates: typedCertificates(rootCertificates[0]!) });
  expect(input.checkOwner).toHaveBeenCalled();
  const { settings, problem } = readSavedNetwork(at.project);
  expect(problem).toBeNull();
  expect(certificateNames(at.project, settings.certificate)).toHaveLength(1);
  const env = withSavedNetwork({}, at.project);
  expect(proxyFromSettings(env)).toBe(true);
  expect(env).toMatchObject({ HTTPS_PROXY: proxy, NO_PROXY: "internal" });
  expect(shellNetwork(env).HTTPS_PROXY).toBeUndefined();
  const shell = { HTTPS_PROXY: "http://other", NODE_EXTRA_CA_CERTS: "mine.pem" };
  expect(withSavedNetwork(shell, at.project)).toEqual(shell);
  expect(nameSavedCertificate(at.project)).toBe(true);
  expect(commandCertificates(at.home, "/visible")).toMatchObject({ GIT_SSL_CAINFO: "/visible/certificates.pem", PIP_CERT: "/visible/certificates.pem" });
  expect(readFileSync(join(at.home, "certificates.pem"), "utf8")).toContain("BEGIN CERTIFICATE");
  await expect(saveNetwork(input)).rejects.toMatchObject({ code: "SETTINGS_CHANGED" });
  writeFileSync(env.NODE_EXTRA_CA_CERTS!, "changed");
  expect(readSavedNetwork(at.project)).toMatchObject({ settings: { certificate: null }, problem: expect.stringContaining("certificate file") });
  writeFileSync(join(at.project, ".amc/studio/network.yaml"), "changed");
  expect(readSavedNetwork(at.project)).toMatchObject({ settings: { proxy: null }, problem: expect.stringContaining("signature") });
});

test("a lost session, unsigned mode and agent mode cannot publish settings", async () => {
  await expect(saveNetwork({ ...change(), checkOwner: () => { throw new Error("gone"); } })).rejects.toMatchObject({ code: "NOT_SAVED" });
  vi.stubEnv("AMC_NO_SIGN", "1");
  await expect(saveNetwork(change())).rejects.toMatchObject({ code: "NO_SIGNING" });
  setMode(at.project, "agent");
  await expect(saveNetwork(change())).rejects.toMatchObject({ code: "AGENT_PROCESS" });
  expect(readSavedNetwork(at.project).seen).toBeNull();
});

test("the form normalizes hosts and refuses passwords, global bypass and private material", () => {
  expect(typedProxy(" ")).toBeNull();
  expect(typedProxy("proxy.example.org:9000")).toBe(proxy);
  expect(() => typedProxy("http://user:password@proxy.example.org")).toThrow(/password/);
  expect(() => typedProxy("socks://proxy.example.org")).toThrow(/SOCKS/);
  expect(typedDirect("one, two\none")).toEqual(["one", "two"]);
  expect(() => typedDirect("*")).toThrow(/addresses/);
  expect(() => typedCertificates("-----BEGIN PRIVATE KEY-----")).toThrow(/private key/);
  expect(() => typedCertificates("-----BEGIN CERTIFICATE-----?-----END CERTIFICATE-----")).toThrow(/cannot read/);
});
