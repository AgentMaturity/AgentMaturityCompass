/**
 * Services with a tool program of their own, so that nobody has to look up an address. An entry fills in the form and does
 * nothing else: the look at the tools, the sign-in, the password and the yes come as for every other one. Each address was
 * read on the service's own page (`page`) on the day `looked`. Slack and Figma are missing, because their services let in only
 * programs that are registered with them.
 */
export interface ReadyServer {
  readonly id: string; readonly name: string;
  /** What it is good for, and what it wants, in one sentence each. */
  readonly what: string; readonly wants: string;
  readonly url: string;
  /** The headers that get a key. Empty for a service with a sign-in, or without either. */
  readonly keys: readonly string[];
  readonly page: string; readonly looked: string;
}
const SIGN_IN = "You sign in with your account there.", OPEN = "Needs no account.";
export const READY_SERVERS: readonly ReadyServer[] = [
  { id: "notion", name: "Notion", what: "Finds, reads and writes your pages.", wants: SIGN_IN, url: "https://mcp.notion.com/mcp", keys: [], page: "https://developers.notion.com/docs/get-started-with-mcp", looked: "2026-12-24" },
  { id: "linear", name: "Linear", what: "Finds and changes your tickets and projects.", wants: SIGN_IN, url: "https://mcp.linear.app/mcp", keys: [], page: "https://linear.app/docs/mcp", looked: "2026-12-24" },
  { id: "github", name: "GitHub", what: "Works with your code, tickets and pull requests.", wants: "It wants a key: a personal access token from your GitHub settings.", url: "https://api.githubcopilot.com/mcp/", keys: ["Authorization"], page: "https://github.com/github/github-mcp-server", looked: "2026-12-24" },
  { id: "sentry", name: "Sentry", what: "Finds the errors of your programs.", wants: SIGN_IN, url: "https://mcp.sentry.dev/mcp", keys: [], page: "https://mcp.sentry.dev/", looked: "2026-12-24" },
  { id: "stripe", name: "Stripe", what: "Works with payments, customers and invoices.", wants: SIGN_IN, url: "https://mcp.stripe.com", keys: [], page: "https://docs.stripe.com/mcp", looked: "2026-12-24" },
  { id: "microsoft-learn", name: "Microsoft Learn", what: "Searches the manuals of Microsoft.", wants: OPEN, url: "https://learn.microsoft.com/api/mcp", keys: [], page: "https://learn.microsoft.com/en-us/training/support/mcp", looked: "2026-12-24" },
  { id: "deepwiki", name: "DeepWiki", what: "Explains public projects on GitHub.", wants: OPEN, url: "https://mcp.deepwiki.com/mcp", keys: [], page: "https://docs.devin.ai/work-with-devin/deepwiki-mcp", looked: "2026-12-24" }
];
export const readyServer = (id: string): ReadyServer | undefined => READY_SERVERS.find(one => one.id === id);
export const READY_WORDS = "These services belong to other companies. AMC only knows their address. What you allow here goes to them.";
