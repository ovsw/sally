/**
 * The command Claude runs when a sent-back reply already follows its rules:
 * `node <checkout>/src/cli.ts reply-stands`. It does nothing itself; running
 * it is the signal the stands hook ends the turn on.
 */
export const STANDS_COMMAND = "reply-stands";

/** One command on a shell line that runs it: `node`, the path to cli.ts (quoted or not), then the command and nothing after. */
const STANDS_INVOCATION = new RegExp(`^node\\s+(?:"[^"]*cli\\.ts"|'[^']*cli\\.ts'|\\S*cli\\.ts)\\s+${STANDS_COMMAND}$`);

/**
 * The commands on a shell line that run when everything before them
 * succeeded: the line cut at each `;`, `&&` and line break that stands
 * outside quotes or a comment. A command after `||` runs only when the one
 * before it failed, so it is not given. The text of the line cannot say
 * whether a command failed, so one after `&&` is taken to run: that is the
 * form the sent-back text gives after a false-positive report.
 */
function commandsRun(line: string): string[] {
  const commands: string[] = [];
  let current = "";
  let quote: string | undefined;
  let counts = true;
  const end = (nextCounts: boolean) => {
    if (counts) commands.push(current.trim());
    current = "";
    counts = nextCounts;
  };
  for (let i = 0; i < line.length; i++) {
    const char = line[i]!;
    if (quote) {
      if (char === quote) quote = undefined;
      else if (char === "\\" && quote === '"') current += line[i++];
      current += line[i] ?? "";
    } else if (char === '"' || char === "'") {
      quote = char;
      current += char;
    } else if (char === "\\") {
      current += char + (line[++i] ?? "");
    } else if (char === "#" && (i === 0 || /[\s;&|()]/.test(line[i - 1]!))) {
      // A comment runs to the end of the line; the line break still ends the command.
      while (i + 1 < line.length && line[i + 1] !== "\n") i++;
    } else if (char === ";" || char === "\n") {
      end(true);
    } else if (char === "&" && line[i + 1] === "&") {
      i++;
      end(true);
    } else if (char === "|") {
      if (line[i + 1] === "|") {
        i++;
        end(false);
      } else {
        // A pipe's right side runs whenever its left side does.
        end(counts);
      }
    } else {
      current += char;
    }
  }
  // A quote left open means the line is not what it seems: count nothing after it.
  if (!quote) end(true);
  return commands;
}

/**
 * Whether a shell command line runs Sally's reply-stands command, from any
 * checkout. The line is read one command at a time, so the command's text
 * passed to another program (`echo`, `grep`) does not count: only running it
 * ends the turn.
 */
function runsStandsCommand(command: string): boolean {
  return commandsRun(command).some((part) => STANDS_INVOCATION.test(part));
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
