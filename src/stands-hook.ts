/**
 * The command Claude runs when a sent-back reply already follows its rules:
 * `node <checkout>/src/cli.ts reply-stands`. It does nothing itself; running
 * it is the signal the stands hook ends the turn on.
 */
export const STANDS_COMMAND = "reply-stands";

/** Whether a shell command line runs Sally's reply-stands command, from any checkout. */
function runsStandsCommand(command: string): boolean {
  return new RegExp(`cli\\.ts["']?\\s+${STANDS_COMMAND}(?![\\w-])`).test(command);
}

/**
 * The post-tool-use hook. Claude Code makes Claude take another turn whenever
 * a reply is sent back, and shows the user whatever Claude writes in it, so a
 * reply that already follows its rules cannot simply be left alone: Claude
 * runs the reply-stands command instead of writing, and this hook ends the
 * turn there, before Claude can write anything. Takes the hook input Claude
 * Code sends on stdin and returns what to print on stdout: the order to stop
 * after that command, nothing after any other. It opens no database.
 */
export function runStandsHook(stdin: string): string {
  try {
    const input = JSON.parse(stdin) as { tool_input?: { command?: unknown } };
    const command = input.tool_input?.command;
    if (typeof command !== "string" || !runsStandsCommand(command)) return "";
    // An empty stop reason: the user is shown no note about the check.
    return JSON.stringify({ continue: false, stopReason: "", suppressOutput: true });
  } catch {
    return "";
  }
}
