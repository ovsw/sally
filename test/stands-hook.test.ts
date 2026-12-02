import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLI_PATH, cliCommand } from "../src/paths.ts";
import { runReplyHook } from "../src/reply-hook.ts";
import { runStandsHook } from "../src/stands-hook.ts";
import { createSandbox, type Sandbox } from "./support/sandbox.ts";
import { standInMatcher } from "./support/stand-in-matcher.ts";

let sandbox: Sandbox;
beforeEach(() => {
  sandbox = createSandbox();
});
afterEach(() => sandbox.cleanup());

/** The input Claude Code sends the post-tool-use hook after a shell command. */
const afterCommand = (command: string): string =>
  JSON.stringify({ session_id: "session-1", hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: { command } });

const END_TURN = { continue: false, stopReason: "", suppressOutput: true };

describe("a sent-back reply that already follows its rules", () => {
  it("ends the turn, with no note for the user, on the command the sent-back text gives", async () => {
    sandbox.liveRule({ name: "Local link", checkType: "reply", conditions: ["The reply reports a visual change."] });
    const sentBack = await runReplyHook(
      JSON.stringify({ session_id: "session-1", stop_hook_active: false, last_assistant_message: "Done: http://localhost:3000/" }),
      { env: sandbox.env, matcher: standInMatcher({ "The reply reports a visual change.": 0.9 }) },
    );
    const text: string = JSON.parse(sentBack).hookSpecificOutput.additionalContext;
    const command = /which ends the turn: (.+)$/m.exec(text)![1]!;

    expect(command).toBe(`${cliCommand()} reply-stands`);
    expect(JSON.parse(runStandsHook(afterCommand(command)))).toEqual(END_TURN);
    // Nothing more is recorded: the reply stands as it was written.
    expect(sandbox.query("SELECT reply, revised_reply FROM turns")).toEqual([
      { reply: "Done: http://localhost:3000/", revised_reply: null },
    ]);
  });

  it("ends the turn when the command follows a false-positive report on the same line", () => {
    const command = `${cliCommand()} false-positive "Local link" && ${cliCommand()} reply-stands`;

    expect(JSON.parse(runStandsHook(afterCommand(command)))).toEqual(END_TURN);
  });

  it("ends the turn when the command runs after another on the same line or the next", () => {
    for (const command of [
      `cd /tmp; ${cliCommand()} reply-stands`,
      `echo 'a; b' && ${cliCommand()} reply-stands`,
      `true\n${cliCommand()} reply-stands`,
      "node /tmp/sally/src/cli.ts reply-stands",
      `echo x | ${cliCommand()} reply-stands`,
      `echo ok # a note\n${cliCommand()} reply-stands`,
      `echo 'a # b'; ${cliCommand()} reply-stands`,
    ]) {
      expect(JSON.parse(runStandsHook(afterCommand(command)))).toEqual(END_TURN);
    }
  });

  it("lets every other command go on, the false-positive report among them", () => {
    for (const command of [
      "pnpm test",
      `${cliCommand()} false-positive "Local link"`,
      `${cliCommand()} rules list`,
      "grep -rn reply-stands src",
      `echo '${cliCommand()} reply-stands'`,
      `echo 'cli.ts reply-stands'`,
      `grep -n "cli.ts reply-stands" README.md`,
      `echo "done; ${cliCommand()} reply-stands"`,
      "echo 'before; node /tmp/cli.ts reply-stands; after'",
      'echo "before && node /tmp/cli.ts reply-stands"',
      `true || ${cliCommand()} reply-stands`,
      `echo ok # example; ${cliCommand()} reply-stands`,
      `true || echo x | ${cliCommand()} reply-stands`,
      `${cliCommand()} reply-stands-later`,
    ]) {
      expect(runStandsHook(afterCommand(command))).toBe("");
    }
  });

  it("does nothing on input it cannot read", () => {
    expect(runStandsHook("not json")).toBe("");
    expect(runStandsHook(JSON.stringify({ tool_name: "Read", tool_input: { file_path: "/x" } }))).toBe("");
  });

  it("runs from the command line: the command prints nothing, and the hook answers it", () => {
    const run = (args: string[], input = "") =>
      spawnSync("node", [CLI_PATH, ...args], { input, encoding: "utf8", env: sandbox.childEnv() });

    const stands = run(["reply-stands"]);
    expect(stands).toMatchObject({ status: 0, stdout: "", stderr: "" });

    const hook = run(["hook", "stands"], afterCommand(`${cliCommand()} reply-stands`));
    expect(hook.status).toBe(0);
    expect(JSON.parse(hook.stdout)).toEqual(END_TURN);
    expect(run(["hook", "stands"], afterCommand("ls")).stdout).toBe("");
  });
});
