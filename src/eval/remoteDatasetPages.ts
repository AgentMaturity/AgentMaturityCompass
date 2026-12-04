import { existsSync } from "node:fs";
import type { Command } from "commander";
import { checkScopedEgress } from "../residency/checkEgress.js";
import { readPrivateTokenFile } from "../setup/nativeApprovalIdentity.js";
import { sha256Hex } from "../utils/hash.js";
import { datasetFile, readDatasetRevision } from "./datasetRevisions.js";
import {
  prepareDatasetPageImport,
  type PageImportOptions,
} from "./datasetPageImport.js";

interface RemoteOptions extends PageImportOptions {
  manifestSha256: string;
  bearerFile?: string;
}

function manifestAddress(input: string) {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error("Invalid dataset manifest address.");
  }
  const localHTTP =
    url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    (!localHTTP && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname.endsWith("/")
  ) {
    throw new Error(
      "Use an HTTPS manifest file address without user info, query or fragment. HTTP is available on literal loopback."
    );
  }
  return url;
}

async function fetchBytes(
  workspace: string,
  url: URL,
  limit: number,
  bearer: string | undefined,
  signal: AbortSignal
) {
  checkScopedEgress(workspace, "storage", url.href, {
    purpose: "dataset-import",
    dataClasses: null,
    agentId: "system",
  });
  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        Accept: "application/json",
        ...(bearer ? { Authorization: "Bearer " + bearer } : {}),
      },
      redirect: "manual",
      signal,
    });
  } catch {
    throw new Error("Dataset source transport unavailable.");
  }
  try {
    if (
      response.status === 404 ||
      response.status === 410 ||
      response.status === 429 ||
      response.status >= 500
    )
      return null;
    if (response.status !== 200)
      throw new Error(
        `Dataset source refused the request (HTTP ${response.status}).`
      );
    if (!response.body) throw new Error("Dataset source returned no content.");
    const declared = response.headers.get("content-length");
    if (
      declared !== null &&
      (!/^\d+$/.test(declared) || Number(declared) > limit)
    ) {
      throw new Error("Dataset response exceeds its byte limit.");
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > limit)
          throw new Error("Dataset response exceeds its byte limit.");
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks, total);
  } finally {
    await response.body?.cancel().catch(() => {});
  }
}

/** Retrieve only the pinned manifest and same-directory pages. Partial work is held in memory. */
export async function pullDatasetPages(
  workspace: string,
  name: string,
  address: string,
  opts: RemoteOptions
) {
  const url = manifestAddress(address);
  if (!/^[a-f0-9]{64}$/.test(opts.manifestSha256))
    throw new Error("Supply the independently expected manifest SHA-256.");
  const initialHead = existsSync(datasetFile(workspace, name))
    ? readDatasetRevision(workspace, name).revision
    : null;
  const token =
    opts.bearerFile === undefined
      ? undefined
      : readPrivateTokenFile(opts.bearerFile, "Dataset source bearer");
  if (token !== undefined && !/^[A-Za-z0-9._~+/-]+=*$/.test(token))
    throw new Error("Invalid source bearer format.");
  const signal = AbortSignal.timeout(60_000);
  const manifest = await fetchBytes(workspace, url, 32 * 1024, token, signal);
  if (!manifest) throw new Error("Pinned dataset manifest is unavailable.");
  if (sha256Hex(manifest) !== opts.manifestSha256)
    throw new Error("Dataset manifest differs from its expected digest.");
  const plan = prepareDatasetPageImport(
    workspace,
    name,
    manifest,
    opts,
    initialHead
  );
  const pages = new Map<number, Buffer>();
  for (let index = plan.first; index < plan.end; index++) {
    const page = plan.manifest.pages[index]!;
    const bytes = await fetchBytes(
      workspace,
      new URL(page.file, url),
      page.bytes,
      token,
      signal
    );
    if (!bytes) break;
    if (bytes.length !== page.bytes || sha256Hex(bytes) !== page.sha256)
      throw new Error(
        `Dataset page ${index + 1} differs from its pinned bytes.`
      );
    pages.set(index, bytes);
  }
  return plan.consume((index) => pages.get(index) ?? null);
}

export function registerRemoteDatasetPull(dataset: Command) {
  dataset
    .command("pull <name>")
    .description(
      "Import pinned example pages from an explicitly selected HTTP source"
    )
    .requiredOption("--manifest-url <url>")
    .requiredOption("--manifest-sha256 <digest>")
    .option("--bearer-file <path>", "owner-private source access token")
    .option("--source-id <id>")
    .option("--input-key <field>")
    .option("--expected-key <field>")
    .option("--max-pages <count>")
    .option("--cursor <token>")
    .option("--if-revision <digest>")
    .option("--create-only")
    .option("--dry-run")
    .action(async (name, opts) => {
      const result = await pullDatasetPages(
        process.cwd(),
        name,
        opts.manifestUrl,
        {
          ...opts,
          expectedHead: opts.ifRevision,
          maxPages:
            opts.maxPages === undefined ? undefined : Number(opts.maxPages),
        }
      );
      console.log(JSON.stringify(result, null, 2));
      if (result.status === "waiting-for-page") process.exitCode = 2;
    });
}
