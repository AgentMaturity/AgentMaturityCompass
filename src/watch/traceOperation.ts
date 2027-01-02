// Explicit GenAI operations only. "chain" also covers LangSmith's OpenTelemetry exporter.
// Do not inspect names, messages or tool arguments to enrich a strict project receipt.
export function declaredOperationKind(value: unknown) {
  switch (value) {
    case "chat":
    case "generate_content":
    case "text_completion": return "LLM";
    case "invoke_agent": return "AGENT";
    case "execute_tool": return "TOOL";
    case "embeddings": return "EMBEDDING";
    case "chain": return "CHAIN";
    default: return undefined;
  }
}
