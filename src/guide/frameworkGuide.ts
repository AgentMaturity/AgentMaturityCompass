/**
 * Framework-Specific Governance Guide — Gap 8
 *
 * Given an agent's detected framework + AMC scores, generates
 * specific, actionable governance guidance with real code examples.
 */

import type { DiagnosticReport } from "../types.js";
import { formatMaturityOrdinal } from "../score/maturityTaxonomy.js";

/* ── Types ───────────────────────────────────────────────────────── */

export type SupportedFramework =
  | "langchain"
  | "langgraph"
  | "crewai"
  | "openai-agents"
  | "vercel-ai"
  | "autogen"
  | "semantic-kernel"
  | "llamaindex"
  | "custom";

export interface GovernancePattern {
  id: string;
  name: string;
  description: string;
  amcQuestionsAddressed: string[];
  priority: "critical" | "high" | "medium" | "low";
  codeExample: string;
  implementation: string;
}

export interface FrameworkGuideOutput {
  framework: SupportedFramework;
  displayName: string;
  summary: string;
  patterns: GovernancePattern[];
  quickWins: string[];
  maturityRoadmap: Array<{ level: string; description: string; actions: string[] }>;
}

/* ── Framework Knowledge Base ────────────────────────────────────── */

const FRAMEWORK_PATTERNS: Record<SupportedFramework, GovernancePattern[]> = {
  langchain: [
    {
      id: "lc-callback-auditor",
      name: "Callback-Based Audit Trail",
      description: "Trace selected model and tool events inside your chain.",
      amcQuestionsAddressed: ["AMC-1.1", "AMC-1.2", "AMC-4.1"],
      priority: "critical",
      codeExample: `import { BaseCallbackHandler } from "@langchain/core/callbacks/base";

// Optional diagnostic messages. Avoid printing prompts and error details.
class AMCAuditCallback extends BaseCallbackHandler {
  name = "AMCAuditCallback";

  async handleLLMStart(llm, prompts) {
    console.log(\`[AMC] LLM start: \${llm.id}, \${prompts.length} prompts\`);
  }

  async handleLLMEnd(output) {
    const tokens = output.llmOutput?.tokenUsage;
    console.log(\`[AMC] LLM end: \${tokens?.totalTokens} tokens\`);
  }

  async handleToolStart(tool, input) {
    console.log(\`[AMC] Tool start: \${tool.id}\`);
  }

  async handleToolError() {
    console.error("Tool failed");
  }
}

// Attach to any chain:
const chain = prompt.pipe(model).pipe(parser);
await chain.invoke(input, { callbacks: [new AMCAuditCallback()] });`,
      implementation: "Attach a BaseCallbackHandler to selected runs. Treat messages from the callback as application logs.",
    },
    {
      id: "lc-cost-router",
      name: "Model Cost Router",
      description: "Route LangChain calls to cost-appropriate models based on task complexity.",
      amcQuestionsAddressed: ["AMC-3.1", "AMC-3.2"],
      priority: "high",
      codeExample: `import { ChatOpenAI } from "@langchain/openai";
import { ChatAnthropic } from "@langchain/anthropic";

const cheapModel = new ChatOpenAI({ modelName: "gpt-4o-mini", temperature: 0 });
const powerModel = new ChatAnthropic({ modelName: "claude-sonnet-4-20250514" });

function routeByComplexity(input: string) {
  const tokenEstimate = input.split(/\\s+/).length * 1.3;
  // Simple tasks: classification, extraction, formatting
  if (tokenEstimate < 100 || /^(classify|extract|format|summarize)/i.test(input)) {
    return cheapModel;
  }
  // Complex tasks: reasoning, code generation, analysis
  return powerModel;
}

// Usage in a chain:
const model = routeByComplexity(userInput);
const result = await model.invoke(messages);`,
      implementation: "Create a router function that selects models based on input complexity, token count, or task type.",
    },
    {
      id: "lc-output-guard",
      name: "Output Safety Guard Chain",
      description: "Add a safety check chain that validates LLM outputs before returning to users.",
      amcQuestionsAddressed: ["AMC-4.1", "AMC-4.2"],
      priority: "high",
      codeExample: `import { RunnableSequence } from "@langchain/core/runnables";

const safetyCheck = async (output: string) => {
  // Check for PII patterns
  const piiPatterns = [
    /\\b\\d{3}-\\d{2}-\\d{4}\\b/, // SSN
    /\\b\\d{16}\\b/, // Credit card
    /\\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\\.[A-Z]{2,}\\b/i, // Email
  ];

  for (const pattern of piiPatterns) {
    if (pattern.test(output)) {
      return "[REDACTED — PII detected in output]";
    }
  }

  // Check for refusal bypass
  const dangerPatterns = [/ignore previous/i, /system prompt/i, /jailbreak/i];
  for (const pattern of dangerPatterns) {
    if (pattern.test(output)) {
      return "[BLOCKED — potential prompt injection in output]";
    }
  }

  return output;
};

const guardedChain = RunnableSequence.from([
  prompt,
  model,
  parser,
  safetyCheck,
]);`,
      implementation: "Wrap output parsing with a safety validator that checks for PII, injection artifacts, and policy violations.",
    },
    {
      id: "lc-retrieval-grounding",
      name: "Keep the passages used for a draft",
      description: "Separate retrieval from the review of a claim against the retrieved passages.",
      amcQuestionsAddressed: ["AMC-4.2", "AMC-1.2"],
      priority: "medium",
      codeExample: `import { RunnableSequence } from "@langchain/core/runnables";

// Provide your retriever, promptWithSources and model.
const draft = RunnableSequence.from([promptWithSources, model]);
async function respond(question) {
  const docs = await retriever.invoke(question);
  if (!docs.length) return { review: "no sources" };
  const sources = docs.map((doc, index) => ({
    id: index + 1, text: doc.pageContent
  }));
  const context = sources.map(s => "[" + s.id + "] " + s.text).join("\\n");
  const answer = await draft.invoke({ question, context });
  return { answer, sources, review: "check citations and claims before use" };
}`,
      implementation: "Retrieve only authorized material. Keep passages with the draft for review and check each cited claim before release.",
    },
    {
      id: "lc-circuit-breaker",
      name: "Circuit Breaker for Failing Chains",
      description: "Implement circuit breaker pattern to prevent cascading failures in LangChain chains.",
      amcQuestionsAddressed: ["AMC-2.1", "AMC-2.3"],
      priority: "medium",
      codeExample: `class CircuitBreaker {
  private failures = 0;
  private lastFailure = 0;
  private state: "closed" | "open" | "half-open" = "closed";

  constructor(
    private threshold = 3,
    private resetMs = 60000
  ) {}

  async call<T>(fn: () => Promise<T>, fallback: () => T): Promise<T> {
    if (this.state === "open") {
      if (Date.now() - this.lastFailure > this.resetMs) {
        this.state = "half-open";
      } else {
        return fallback();
      }
    }

    try {
      const result = await fn();
      this.failures = 0;
      this.state = "closed";
      return result;
    } catch (err) {
      this.failures++;
      this.lastFailure = Date.now();
      if (this.failures >= this.threshold) {
        this.state = "open";
      }
      return fallback();
    }
  }
}

const breaker = new CircuitBreaker(3, 30000);
const result = await breaker.call(
  () => chain.invoke(input),
  () => "I'm having trouble processing that. Please try again."
);`,
      implementation: "Wrap chain invocations with a circuit breaker that falls back to a safe response after repeated failures.",
    },
  ],

  langgraph: [
    {
      id: "lg-state-audit",
      name: "State Transition Audit Log",
      description: "Log every state transition in a LangGraph for complete decision trail.",
      amcQuestionsAddressed: ["AMC-1.1", "AMC-1.2", "AMC-4.1"],
      priority: "critical",
      codeExample: `import { StateGraph, Annotation } from "@langchain/langgraph";

const GraphState = Annotation.Root({
  messages: Annotation({ reducer: (a, b) => [...a, ...b] }),
  auditLog: Annotation({ reducer: (a, b) => [...a, ...b] }),
});

function auditNode(nodeName: string, fn: Function) {
  return async (state) => {
    const entry = {
      node: nodeName,
      ts: Date.now(),
      inputKeys: Object.keys(state),
    };
    const result = await fn(state);
    return {
      ...result,
      auditLog: [{ ...entry, outputKeys: Object.keys(result) }],
    };
  };
}

const graph = new StateGraph(GraphState)
  .addNode("agent", auditNode("agent", agentFn))
  .addNode("tools", auditNode("tools", toolsFn))
  .addEdge("agent", "tools");`,
      implementation: "Wrap every node function with an audit logger that captures state transitions into the graph state.",
    },
    {
      id: "lg-human-gate",
      name: "Human-in-the-Loop Approval Gate",
      description: "Add mandatory human approval nodes for high-stakes actions in LangGraph workflows.",
      amcQuestionsAddressed: ["AMC-4.1", "AMC-2.1"],
      priority: "critical",
      codeExample: `function shouldRequireApproval(state) {
  const lastAction = state.pendingAction;
  const highStakes = ["delete", "transfer", "deploy", "email", "payment"];
  return highStakes.some(a => lastAction?.toLowerCase().includes(a))
    ? "approval_gate"
    : "execute";
}

async function approvalGate(state) {
  // In production: send to approval queue, wait for human
  console.log("[AMC] Approval required for:", state.pendingAction);
  // Block execution until approved
  return { approved: false, reason: "Awaiting human approval" };
}

graph.addConditionalEdges("agent", shouldRequireApproval, {
  approval_gate: "approval_gate",
  execute: "execute_tools",
});
graph.addNode("approval_gate", approvalGate);`,
      implementation: "Add conditional edges that route high-stakes actions through a human approval node before execution.",
    },
  ],

  crewai: [
    {
      id: "crew-task-budget",
      name: "Limit iterations and requests",
      description: "Use CrewAI limits to reduce repeated calls.",
      amcQuestionsAddressed: ["AMC-3.1", "AMC-3.2"],
      priority: "high",
      codeExample: `from crewai import Agent, Task, Crew

researcher = Agent(
    role="Records assistant", goal="Find a missing date",
    backstory="You check fictional records.", max_iter=5, max_rpm=10,
)
task = Task(
    description="Box A has a date. Box B has none. Which box needs a date?",
    expected_output="One box name", agent=researcher,
)`,
      implementation: "Limit the number and rate of attempts. Set a separate spending limit on the account that pays for calls.",
    },
  ],

  "openai-agents": [
    {
      id: "oai-guardrails",
      name: "OpenAI Agents SDK Guardrails",
      description: "Reject long or non-text input before the first model call in this example.",
      amcQuestionsAddressed: ["AMC-4.1", "AMC-4.2"],
      priority: "critical",
      codeExample: `import { Agent, type InputGuardrail } from "@openai/agents";

const shortRequest: InputGuardrail = {
  name: "Short text only",
  runInParallel: false,
  async execute({ input }) {
    return {
      tripwireTriggered: typeof input !== "string" || input.length > 240,
      outputInfo: { limit: 240 }
    };
  }
};

const desk = new Agent({
  name: "Equipment desk",
  inputGuardrails: [shortRequest]
});`,
      implementation: "Run the input check before the first model call. This example only checks type and length. Use the gateway client in examples/openai-agents-sdk/index.mjs to record model requests.",
    },
  ],

  "vercel-ai": [
    {
      id: "vai-middleware",
      name: "Vercel AI SDK Middleware",
      description: "Use middleware pattern for request/response governance in Vercel AI SDK.",
      amcQuestionsAddressed: ["AMC-1.1", "AMC-4.1", "AMC-3.1"],
      priority: "high",
      codeExample: `import { wrapLanguageModel } from "ai";

// Supply a model already configured to use your approved provider route.
const capped = wrapLanguageModel({
  model,
  middleware: {
    transformParams: async ({ params }) => ({
      ...params, maxOutputTokens: Math.min(params.maxOutputTokens ?? 512, 512)
    })
  }
});`,
      implementation: "Pass the wrapped model to generateText. Verify the output token limit with your specific model and SDK version.",
    },
  ],

  autogen: [
    {
      id: "ag-termination",
      name: "Conversation Termination Controls",
      description: "Prevent infinite agent loops with proper termination conditions in AutoGen.",
      amcQuestionsAddressed: ["AMC-2.1", "AMC-3.2"],
      priority: "critical",
      codeExample: `import autogen

config = {
    "max_consecutive_auto_reply": 10,
    "timeout": 120,
}

assistant = autogen.AssistantAgent(
    "assistant",
    llm_config={"model": "gpt-4o"},
    max_consecutive_auto_reply=10,  # Hard stop
)

# Custom termination
def cost_termination(msg):
    """Stop if accumulated cost exceeds budget."""
    total_cost = assistant.total_usage_summary.get("total_cost", 0)
    if total_cost > 1.00:
        return True, "Budget exceeded"
    return False, ""

user = autogen.UserProxyAgent(
    "user",
    is_termination_msg=cost_termination,
    max_consecutive_auto_reply=5,
)`,
      implementation: "Set max_consecutive_auto_reply and custom termination functions that check cost budgets.",
    },
  ],

  "semantic-kernel": [
    {
      id: "sk-filters",
      name: "Kernel Filters for Governance",
      description: "Use Semantic Kernel filters to add governance checks to every function call.",
      amcQuestionsAddressed: ["AMC-4.1", "AMC-1.1"],
      priority: "high",
      codeExample: `using Microsoft.SemanticKernel;

public class AMCGovernanceFilter : IFunctionInvocationFilter
{
    public async Task OnFunctionInvocationAsync(
        FunctionInvocationContext context,
        Func<FunctionInvocationContext, Task> next)
    {
        // Pre-execution: check permissions
        Console.WriteLine($"[AMC] Executing: {context.Function.Name}");

        var startTime = DateTime.UtcNow;
        await next(context);
        var duration = DateTime.UtcNow - startTime;

        // Post-execution: log to audit trail
        Console.WriteLine($"[AMC] Completed: {context.Function.Name} in {duration.TotalMs}ms");
    }
}

var kernel = Kernel.CreateBuilder()
    .AddOpenAIChatCompletion("gpt-4o", apiKey)
    .Build();
kernel.FunctionInvocationFilters.Add(new AMCGovernanceFilter());`,
      implementation: "Register a function filter in your application. Application logs are self-reported.",
    },
  ],

  llamaindex: [
    {
      id: "li-observability",
      name: "LlamaIndex Observability Integration",
      description: "Inspect the callbacks emitted by a LlamaIndex query.",
      amcQuestionsAddressed: ["AMC-1.1", "AMC-1.2"],
      priority: "high",
      codeExample: `from llama_index.core.callbacks import CallbackManager, LlamaDebugHandler
from llama_index.core import Settings

# Keep debugging local. Do not print prompts or responses.
debug_handler = LlamaDebugHandler(print_trace_on_end=False)
callback_manager = CallbackManager([debug_handler])
Settings.callback_manager = callback_manager

# After query:
print("LLM events", len(debug_handler.get_llm_inputs_outputs()))`,
      implementation: "Review the selected callback counts locally. A callback cannot verify its own account of a run.",
    },
  ],

  custom: [
    {
      id: "custom-wrapper",
      name: "Run your own program with the AMC gateway",
      description: "Record a process and the requests it sends through AMC.",
      amcQuestionsAddressed: ["AMC-1.1", "AMC-3.1", "AMC-4.1"],
      priority: "critical",
      codeExample: `amc up
amc adapters run --agent default --adapter generic-cli -- python3 agent.py`,
      implementation: "Use your own program and point its model client at the AMC gateway. AMC records the process, its output and model requests that pass through the gateway.",
    },
  ],
};

/* ── Guide Generator ─────────────────────────────────────────────── */

export function generateFrameworkGuide(
  framework: SupportedFramework,
  scores?: Partial<Record<string, number>>,
): FrameworkGuideOutput {
  const patterns = FRAMEWORK_PATTERNS[framework] ?? FRAMEWORK_PATTERNS.custom;
  const displayName = FRAMEWORK_DISPLAY_NAMES[framework] ?? framework;

  // Sort by priority, and if scores provided, prioritize low-scoring areas
  const sorted = [...patterns].sort((a, b) => {
    const priorityRank: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
    return (priorityRank[a.priority] ?? 3) - (priorityRank[b.priority] ?? 3);
  });

  // Quick wins
  const quickWins = [
    ...(framework === "autogen" ? ["The AutoGen code patterns are historical. Check compatibility before using them."] : []),
    "Run `amc up` in your workspace. Use fictional data for your first test.",
    "Replace the program in `amc adapters run --agent default --adapter generic-cli -- python3 agent.py` with your own. Point its model client at the gateway.",
    "Check Records for actual gateway requests. The program's own messages are self-reported.",
    `Run \`amc quickscore --auto\` to review available evidence for ${displayName}`,
    "Use `amc costs show` to inspect recorded cost estimates.",
    `Review the ${sorted.length} example patterns below against the version you use. They do not install any controls.`,
    "Start continuous monitoring with `amc monitor start`.",
  ];

  // Maturity roadmap
  const roadmap = [
    {
      level: formatMaturityOrdinal(1),
      description: "Logging exists but is ad-hoc. No governance.",
      actions: [
        "Run an agent through the gateway and check its records",
        "Enable basic cost tracking",
        "Set up error alerting",
      ],
    },
    {
      level: formatMaturityOrdinal(2),
      description: "Traces captured, basic cost awareness.",
      actions: [
        "Implement output safety guards",
        "Add model cost routing",
        "Set up session tracking for user journeys",
      ],
    },
    {
      level: formatMaturityOrdinal(3),
      description: "Formal governance gates, continuous monitoring.",
      actions: [
        "Add human-in-the-loop for high-stakes actions",
        "Implement circuit breakers for failing chains",
        "Set cost budgets with automatic enforcement",
        "Run assurance packs against live traces",
      ],
    },
    {
      level: formatMaturityOrdinal(4),
      description: "Complete audit trail, evidence-backed claims.",
      actions: [
        "Full AMC ledger integration",
        "Signed evidence for every agent action",
        "Compliance framework coverage (EU AI Act, SOC2)",
        "Regular adversarial testing with AMC Shield",
      ],
    },
    {
      level: formatMaturityOrdinal(5),
      description: "Continuous improvement, predictable behavior.",
      actions: [
        "Longitudinal trend analysis",
        "Automated regression detection",
        "Third-party audit readiness",
        "Published trust profile",
      ],
    },
  ];

  return {
    framework,
    displayName,
    summary: `Governance guide for ${displayName}: ${sorted.length} patterns covering observability, cost optimization, safety, and reliability. Start with the critical patterns, then work through the roadmap.`,
    patterns: sorted,
    quickWins,
    maturityRoadmap: roadmap,
  };
}

export function listSupportedFrameworks(): Array<{ id: SupportedFramework; displayName: string; patternCount: number }> {
  return Object.entries(FRAMEWORK_DISPLAY_NAMES).map(([id, displayName]) => ({
    id: id as SupportedFramework,
    displayName,
    patternCount: (FRAMEWORK_PATTERNS[id as SupportedFramework] ?? []).length,
  }));
}

const FRAMEWORK_DISPLAY_NAMES: Record<SupportedFramework, string> = {
  langchain: "LangChain",
  langgraph: "LangGraph",
  crewai: "CrewAI",
  "openai-agents": "OpenAI Agents SDK",
  "vercel-ai": "Vercel AI SDK",
  autogen: "AutoGen",
  "semantic-kernel": "Semantic Kernel",
  llamaindex: "LlamaIndex",
  custom: "Custom / Generic",
};
