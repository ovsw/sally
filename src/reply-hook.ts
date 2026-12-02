import { type CheckInput, type CheckResult, createEngine, type Match } from "./engine.ts";
import { createJevMatcher } from "./jev.ts";
import type { Matcher } from "./matcher.ts";
import { formatBroken } from "./message-hook.ts";
import { cliCommand, databasePath, type Env, readApiKey } from "./paths.ts";
import { createRulesService } from "./rules.ts";
import { STANDS_COMMAND } from "./stands-hook.ts";
import { openStore } from "./store.ts";
import { finalReplyFromTranscript } from "./transcript.ts";
import { recordReply, recordRevisedReply } from "./turns.ts";

export interface ReplyHookOptions {
  env: Env;
  /** Replaces the Jev matcher built from the API key; tests pass a stand-in. */
  matcher?: Matcher;
}

interface StopInput {
  session_id?: unknown;
  cwd?: unknown;
  transcript_path?: unknown;
  stop_hook_active?: unknown;
  last_assistant_message?: unknown;
}

/** Claude's final reply: from the hook input when present, otherwise from the session transcript. */
function finalReply(input: StopInput): string | undefined {
  if (typeof input.last_assistant_message === "string" && input.last_assistant_message.trim()) {
    return input.last_assistant_message;
  }
  if (typeof input.transcript_path === "string" && input.transcript_path) {
    try {
      return finalReplyFromTranscript(input.transcript_path);
    } catch {
      // A transcript that cannot be read holds no reply to check.
      return undefined;
    }
  }
  return undefined;
}

// Sent back after Claude has replied, so it reaches Claude where a new message
// would. It says it is not one, and what to do with the reply in either case,
// so Claude neither answers Sally nor writes about it.
const SENT_BACK_HEADER =
  "Sally, an automatic check on the reply you just wrote, not a message to answer: the rules below are the user's own written rules, and they may bear on that reply.";

// Claude Code makes Claude take another turn whenever a reply is sent back,
// and whatever Claude writes in it is shown to the user. Told to write
// nothing, Claude repeats the reply. So a reply that already follows the
// rules gets a command to run instead of text, and the stands hook ends the
// turn on it (see stands-hook.ts).
const REVISE_LINE = `Reread your reply against them, then do one of two things. If it breaks a rule, write the corrected reply, to the user and about their request. If it already follows them, write no text and run this, which ends the turn: ${cliCommand()} ${STANDS_COMMAND}`;

const ONCE_LINE =
  "The user already has that reply: never give it to them again, in full or in short. Never mention Sally, these rules or this check.";

/** How Claude reports a rule that does not fit a reply, before it decides between the corrected reply and the command above. */
const REPLY_REPORT_LINE = `If one of these rules does not fit, run this first and write nothing about it; a rule that does not fit is not a broken one: ${cliCommand()} false-positive "<rule name>"`;

/** The text a sent-back reply gets: the header, each rule's name and instruction, what to do, and how to report a rule that does not fit. */
function formatSentBack(matches: Match[]): string {
  const rules = matches.map((f) => `Rule: ${f.name}\n${f.instruction}`);
  return [SENT_BACK_HEADER, ...rules, REVISE_LINE, ONCE_LINE, REPLY_REPORT_LINE].join("\n\n");
}

/** What the user sees when a reply check failed: the reply is already written, so it stands, with this warning. */
export function formatUnchecked(failure: string): string {
  return `Sally could not check this reply against your rules: ${failure}. The reply was not checked.`;
}

/**
 * The stop hook. Takes the hook input Claude Code sends on stdin and returns
 * what to print on stdout: the matched instructions as context that keeps
 * the turn going when a reply-check rule matches, otherwise nothing. When Claude Code
 * is already continuing because of a stop hook, the revised reply is
 * recorded and let through without a check. When the check failed and the
 * stop-on-failure setting is on, the user gets a warning that the reply was
 * not checked; Claude is not made to continue. It never throws: if Sally
 * itself is broken, the reply stands, with a warning to the user.
 */
export async function runReplyHook(stdin: string, options: ReplyHookOptions): Promise<string> {
  try {
    const input = JSON.parse(stdin) as StopInput;
    const reply = finalReply(input);
    if (!reply) return "";

    const sessionId = typeof input.session_id === "string" ? input.session_id : undefined;
    const checkInput: CheckInput = {
      checkType: "reply",
      text: reply,
      sessionId,
      cwd: typeof input.cwd === "string" ? input.cwd : undefined,
    };
    const continuing = input.stop_hook_active === true;

    const store = openStore(databasePath(options.env));
    try {
      const apiKey = options.matcher || continuing ? undefined : readApiKey(options.env);
      const rules = createRulesService(store);
      const engine = createEngine({
        store,
        rules,
        matcher: options.matcher ?? (apiKey ? createJevMatcher({ apiKey }) : undefined),
      });

      // The once-per-turn guard: a reply already sent back is never sent back again.
      if (continuing) {
        recordRevisedReply(store, { sessionId, reply });
        engine.skip(checkInput);
        return "";
      }

      let result: CheckResult | undefined;
      try {
        result = await engine.check(checkInput);
      } finally {
        recordReply(store, { sessionId, reply, replyCheckId: result?.checkId });
      }
      if (result.outcome === "failed" && rules.settings().stopOnFailure) {
        // A warning for the user only: with no decision, Claude stops as it meant to.
        return JSON.stringify({ systemMessage: formatUnchecked(result.failure ?? "unknown error") });
      }
      if (result.outcome !== "sent_back") return "";
      // Context, not a block: both keep the turn going, but Claude Code hands
      // Claude a block's reason twice and shows the user a hook error.
      return JSON.stringify({
        hookSpecificOutput: { hookEventName: "Stop", additionalContext: formatSentBack(result.matches) },
      });
    } finally {
      store.close();
    }
  } catch (error) {
    return JSON.stringify({ systemMessage: formatBroken("reply", error) });
  }
}
