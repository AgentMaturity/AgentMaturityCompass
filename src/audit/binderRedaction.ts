import { createHash } from "node:crypto";
import { scanBinderForPii } from "./binderScan.js";
export { scanBinderForPii };

export function hashAuditId(input: string, truncBytes = 8): string {
  const digest = createHash("sha256").update(input).digest("hex");
  const take = Math.max(4, Math.min(32, truncBytes)) * 2;
  return digest.slice(0, take);
}

export class BinderPrivateText extends Error {
  readonly code = "BINDER_PRIVATE_TEXT";
  readonly types: ReturnType<typeof scanBinderForPii>["findings"][number]["type"][];
  constructor(scan: ReturnType<typeof scanBinderForPii>, readonly parts: string[] = ["core"]) {
    const labels = parts.map(part => part === "core" ? "the required results" : part[0]!.toUpperCase() + part.slice(1));
    super(`AMC found private text in ${labels.join(", ")}. ` +
      (parts.includes("core") ? "Correct the source and start again." : "Leave that paper out or correct the source."));
    this.types = [...new Set(scan.findings.filter(row => row.severity === "HIGH").map(row => row.type))];
  }

  response(): {code:string;error:string;parts:string[];types:string[]} {
    return { code:this.code, error:this.message, parts:this.parts, types:this.types };
  }
}
