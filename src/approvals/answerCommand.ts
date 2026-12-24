/** The terminal around `amc approvals`: who may use it, the sign-in, and the keyboard. The questions are in answerLoop.ts. */
import { createInterface } from "node:readline";
import inquirer from "inquirer";
import { usersConfigPath } from "../auth/authApi.js";
import { ownerCodeReader } from "../auth/ownerProofCli.js";
import { maskedPrompt } from "../cli/initPassphrase.js";
import { readApprovalAnswer } from "../setup/nativeApprovalAnswer.js";
import { processRunning, readStudioState, studioProbeBase } from "../studio/studioState.js";
import { pathExists } from "../utils/fs.js";
import { interactiveOperator, operatorRefusalText } from "../vault/operatorContext.js";
import { answerWaiting } from "./answerLoop.js";
import { NativeApprovalLoginError, signInToAnswer, type AnswerSignIn } from "./nativeApprovalLogin.js";

const TRIES = 3;

async function signIn(workspace: string): Promise<AnswerSignIn | null> {
  process.stdout.write("Sign in to answer. AMC keeps this sign-in only until you stop.\n");
  const ask = inquirer.createPromptModule({ input: process.stdin, output: process.stderr });
  for (let tries = 1; tries <= TRIES; tries += 1) {
    const { name } = await ask<{ name: string }>([{ type: "input", name: "name", message: "Your name:" }]);
    if (!name.trim()) return null;
    try { return await signInToAnswer(workspace, name.trim(), () => maskedPrompt("Your password", () => true), ownerCodeReader()); }
    catch (error) {
      const code = error instanceof NativeApprovalLoginError ? error.code : "";
      process.stderr.write(`${code === "LOGIN_REFUSED" || code === "PASSWORD_INVALID" ? "The name or the password is wrong."
        : code === "OWNER_CHECK" ? "The code is wrong, or this account has no authenticator yet. Link one on the page first."
        : error instanceof NativeApprovalLoginError ? error.message : "AMC could not sign you in here."}\n`);
    }
  }
  return null;
}

/** The page of Approvals, or null while AMC is not running in this folder. */
function pageAddress(workspace: string): string | null {
  try {
    const state = readStudioState(workspace);
    return state === null || !processRunning(state.pid) ? null : `${studioProbeBase(workspace, { host: state.host, port: state.apiPort })}/console/approvals`;
  } catch { return null; }
}

export async function answerHere(workspace: string, watch: boolean): Promise<void> {
  const gate = interactiveOperator({ workspace });
  if (!gate.ok) {
    process.stderr.write(`Only a person at a terminal can answer here. AMC refused because ${operatorRefusalText(gate)}.\nSee every command: amc approvals --help\n`);
    process.exitCode = 1;
    return;
  }
  const person = pathExists(usersConfigPath(workspace)) ? await signIn(workspace) : null;
  if (person === null && pathExists(usersConfigPath(workspace))) { process.exitCode = 1; return; }
  const stop = new AbortController();
  const terminal = createInterface({ input: process.stdin, output: process.stdout, terminal: true, historySize: 0, prompt: "" });
  terminal.on("SIGINT", () => stop.abort()); terminal.once("close", () => stop.abort());
  const question = (prompt: string, signal: AbortSignal): Promise<string | null> => new Promise(done => {
    if (signal.aborted || stop.signal.aborted) { done(null); return; }
    signal.addEventListener("abort", () => done(null), { once: true });
    terminal.question(prompt, { signal }, done);
  });
  try {
    await answerWaiting({ workspace, signIn: person, page: pageAddress(workspace), watch, io: {
      log: line => { process.stdout.write(`${line}\n`); }, words: question, stop: stop.signal,
      letter: (prompt, signal, letters) => readApprovalAnswer({ terminal, input: process.stdin, output: process.stdout, question }, prompt, signal, letters)
    } });
  } catch (error) {
    process.stderr.write(`${error instanceof NativeApprovalLoginError ? error.message : "AMC could not read what waits here. Look at the state of this folder: amc status"}\n`);
    process.exitCode = 1;
  } finally { terminal.close(); person?.end(); }
}
