import type { Command } from "commander";
import { readFileBounded } from "../utils/boundedRead.js";
import { reconcileProjectInvoice } from "./projectInvoice.js";
import { reconcileProjectUsage, savePriceBook } from "./projectPriceBook.js";
const input = (path: string): unknown => JSON.parse(readFileBounded(path, 4 * 1024 * 1024).toString("utf8"));
export function registerProjectPriceCommands(observe: Command) {
  const prices = observe
    .command("prices")
    .description("Record effective-dated project rates and reconcile bounded usage exports");
  prices.command("invoice <statement>").description("Compare a scoped itemized invoice with retained Watch charge receipts")
    .requiredOption("--project <id>").requiredOption("--agent <id>").requiredOption("--session-token-file <path>")
    .option("--fx <file>", "effective-dated conversion rates to USD")
    .action((path, options) => { console.log(JSON.stringify(reconcileProjectInvoice(process.cwd(), path, {
      project: options.project, agent: options.agent, sessionTokenFile: options.sessionTokenFile, fx: options.fx,
    }), null, 2)); });
  prices.command("import <file>").action((file) => {
    console.log(JSON.stringify(savePriceBook(process.cwd(), input(file))));
  });
  prices
    .command("reconcile <file>")
    .requiredOption("--project <id>")
    .requiredOption("--revision <digest>")
    .action((file, opts) => {
      console.log(
        JSON.stringify(reconcileProjectUsage(process.cwd(), opts.revision, opts.project, input(file)), null, 2)
      );
    });
}
