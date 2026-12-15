// The example clients each use one protocol. A restricted profile signs the
// narrow route prefix as well as the identifier checked by the lease verifier.
export const inferenceModelPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
export function inferenceEndpoint(route: string, model: string): string {
  if (!inferenceModelPattern.test(model)) {
    throw Error("Use a single model ID without wildcards or spaces with --model-only.");
  }
  switch (route) {
    case "/local":
    case "/openai": return `${route}/v1/chat/completions`;
    case "/anthropic": return "/anthropic/v1/messages";
    case "/gemini":
      if (model.includes(":")) throw Error("Use a Gemini model ID without a method suffix.");
      return `/gemini/v1beta/models/${model}:generateContent`;
    default: throw Error("Choose the /openai, /local, /anthropic or /gemini route with --model-only.");
  }
}

// Gemini puts the model in the URL. A body field must never substitute for
// that identity when deciding whether a model-limited lease permits the call.
export function requestModel(pathname: string, bodyModel?: string): string | undefined {
  if (!pathname.startsWith("/gemini/")) return bodyModel;
  return /^\/gemini\/v1(?:beta)?\/models\/([A-Za-z0-9][A-Za-z0-9._-]{0,127}):(?:generateContent|streamGenerateContent|embedContent|countTokens)$/u.exec(pathname)?.[1];
}
