import type { DynamicToolSpec } from "./codex/protocol.ts";
import type { ThreadKind } from "./types.ts";

function tool(name: string, description: string, properties: Record<string, unknown>, required: string[] = []): DynamicToolSpec {
  return {
    type: "function",
    name,
    description,
    inputSchema: { type: "object", properties, required, additionalProperties: false },
  };
}

const str = (description: string) => ({ type: "string", description });

const memoryTools: DynamicToolSpec[] = [
  tool("memory_read", "Read project memory. Without a name, lists every memory file with its first line.", {
    name: str("Memory file name (kebab-case) to read. Omit to list."),
  }),
  tool("memory_write", "Create or replace one project memory file (markdown, one subject per file, under 8KB).", {
    name: str("kebab-case file name, e.g. user-preferences"),
    content: str("Full markdown content. Start with a one-line summary."),
  }, ["name", "content"]),
  tool("memory_delete", "Delete a project memory file that turned out to be wrong.", { name: str("File name") }, ["name"]),
];

const sharedTools: DynamicToolSpec[] = [
  tool("message_thread", "Send a message to another thread of this project. If it is working, the message reaches it mid-turn. Coordinator forwards include the person's current attachments and up to eight images automatically.", {
    threadId: str("Target thread id, from list_threads"),
    text: str("The message"),
  }, ["threadId", "text"]),
  tool("list_threads", "List the project's threads with id, title, state and checklist.", {}),
  tool("read_thread", "Read the latest messages of a thread.", {
    threadId: str("Thread id"),
    limit: { type: "integer", description: "How many recent messages (default 20)" },
  }, ["threadId"]),
  tool("request_decision", "Show the person a decision card: one question, 2-4 options, one recommended. Their choice (or their answer in words) arrives later as a <decision> message.", {
    question: str("The question, about twelve words, in the person's language"),
    context: str("Background the person needs to choose, a few sentences"),
    options: {
      type: "array", minItems: 2, maxItems: 4,
      items: { type: "object", properties: { label: str("Option name, a few words"), consequence: str("One sentence: what happens if chosen") }, required: ["label", "consequence"], additionalProperties: false },
    },
    recommended: { type: "integer", description: "0-based index of the recommended option" },
    reason: str("Why you recommend it, one sentence"),
  }, ["question", "options"]),
  tool("close_decision", "Close a decision card you posted: when the person answered its question in words (chose = the option you go with) or it no longer needs an answer (no chose: the card is withdrawn).", {
    decisionId: str("The card's id (dec_...)"),
    chose: { type: "integer", description: "0-based option index the person's words picked; omit to withdraw" },
  }, ["decisionId"]),
  tool("rename_thread", "Rename a thread. A title names one goal with its verb in 3-6 words, in the person's language and natural word order (Korean: \"사파리 내보내기 버튼 고치기\"). Threads rename themselves when their title does not follow this or the goal changes.", {
    title: str("The new title"),
    threadId: str("Another thread's id (coordinator); omit for your own thread"),
  }, ["title"]),
];

export const coordinatorTools: DynamicToolSpec[] = [
  tool("spawn_thread", "Start a new worker thread for one task. It starts immediately and has every tool (web, shell, files, browser).", {
    title: str("Thread title: names the goal with its verb, 3-6 words, in the person's language and word order (Korean: verb last, e.g. \"보고서 표 고치기\")"),
    task: { type: "string", maxLength: 600, description: "One to three sentences the thread needs beyond the person's message: context from earlier in the chat, constraints, what done means. Never restate the request or plan the work; Youhaness sends the person's message with it and the thread plans itself." },
    kind: { type: "string", enum: ["code", "research"], description: "code: changes files in the project (gets its own git worktree). research: searching, reading, writing documents, using the browser." },
    model: str("Optional model id for this thread, only if the person asked for one"),
    effort: str("Optional reasoning effort (low, medium, high, xhigh, ...), only if the person asked"),
  }, ["title", "task", "kind"]),
  tool("create_routine", "Make recurring work: a new thread starts with this task on a schedule. Use it when the person asks for something to happen regularly (every morning, each Monday, the last day of the month, once next Friday). Give calendar for clock times and days; everyHours with firstRun only for plain intervals.", {
    title: str("Title of each run's thread: the goal with its verb, 3-6 words, in the person's language (at most 80 characters)"),
    task: str("Self-contained brief each run gets: what to do, where results go, what done means (at most 4000 characters)"),
    kind: { type: "string", enum: ["code", "research"], description: "code: changes files in the project. research: everything else." },
    calendar: {
      type: "object",
      description: "Calendar rule. A time skipped by daylight saving runs at the next valid minute; a repeated time runs once.",
      properties: {
        kind: { type: "string", enum: ["once", "daily", "weekdays", "weekly", "monthly"] },
        zone: str("IANA time zone of the person, e.g. Europe/Berlin; omit to use this PC's zone"),
        time: str("HH:mm, 24-hour"),
        date: str("once: YYYY-MM-DD"),
        days: { type: "array", items: { type: "integer" }, description: "weekly: weekdays, 0 = Sunday ... 6 = Saturday" },
        day: { type: "integer", description: "monthly: day 1-31, 0 = last day of the month" },
        months: { type: "array", items: { type: "integer" }, description: "Optional: only these months, 1-12" },
        until: str("Optional last day, YYYY-MM-DD, inclusive"),
      },
      required: ["kind", "time"],
      additionalProperties: false,
    },
    everyHours: { type: "number", description: "Without calendar: hours between runs, at least 0.25" },
    firstRun: str("Without calendar: the first run, ISO 8601 with the person's UTC offset, e.g. 2026-10-30T09:00:00+09:00 (run `date` if you need the time)"),
  }, ["title", "task", "kind"]),
  tool("list_routines", "List the project's recurring work with id, schedule (calendar or everyHours), status and next run.", {}),
  tool("delete_routine", "Delete a recurring work item the person no longer wants.", { routineId: str("The routine's id (rtn_...)") }, ["routineId"]),
  tool("interrupt_thread", "Stop the turn a thread is running right now. The thread keeps its history and can be messaged again.", {
    threadId: str("Thread id"),
  }, ["threadId"]),
  ...sharedTools,
  ...memoryTools,
];

export const workerTools: DynamicToolSpec[] = [
  tool("update_checklist", "Replace your progress checklist. First line is a short header, then one step per line starting with ✓, ✱ or ○.", {
    text: str("The whole checklist"),
  }, ["text"]),
  tool("report_to_coordinator", "Tell the coordinator about a result or blocker. Keep it to a few sentences. Attach the files you made (reports, documents, images) with `files`; the person gets cards that open them.", {
    text: str("The report"),
    files: { type: "array", items: { type: "string" }, maxItems: 10, description: "Paths of files you made, relative to your folder (or absolute inside it)" },
  }, ["text"]),
  tool("attach_files", "Attach files from your folder to your reply in this turn; the person gets cards that open them, and they go in the project library. Use it whenever a reply hands over a file.", {
    files: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 10, description: "Paths relative to your folder (or absolute inside it)" },
  }, ["files"]),
  tool("start_new_thread", "Start a new thread in this project that carries on from here, when the person asks for a new or separate thread (e.g. the next episode, a fresh start, a side task). It appears in the project chat and the person can open it from your thread. With closeThisThread, your thread is marked done and archived once this turn ends.", {
    title: str("New thread title: names the goal with its verb, 3-6 words, in the person's language and word order (Korean: verb last)"),
    task: str("Self-contained brief for the new thread: goal, what is already decided or made here (file paths, memory names), constraints, what done means. The person's own request is attached for you."),
    kind: { type: "string", enum: ["code", "research"], description: "code: changes files in the project (gets its own git worktree). research: searching, reading, writing documents, using the browser. Default: like this thread." },
    closeThisThread: { type: "boolean", description: "true when the person asked to close or finish this thread" },
  }, ["title", "task"]),
  tool("wake_me_later", "Be woken later with a note, instead of waiting: to check on CI, a deploy, a long job, or something the person said will happen. End your turn after calling it. Calling again replaces the earlier wakeup.", {
    minutes: { type: "number", description: "Minutes from now, 1 to 10080" },
    note: str("What to do when you wake, for yourself"),
  }, ["minutes", "note"]),
  tool("watch_pr", "After you open a GitHub pull request, call this with its address: new CI failures and review comments wake you as <pr-event> messages so you can fix them. The watch ends when the PR is merged or closed.", {
    url: str("https://github.com/<owner>/<repo>/pull/<number>"),
  }, ["url"]),
  tool("set_state", "Set your thread state shown in the thread list.", {
    state: { type: "string", enum: ["working", "blocked", "review", "done"], description: "review: finished, and the person should look at the result before it counts as done (code to merge, a draft to approve)" },
  }, ["state"]),
  ...sharedTools,
  ...memoryTools,
];

export function toolsFor(kind: ThreadKind): DynamicToolSpec[] {
  return kind === "coordinator" ? coordinatorTools : workerTools;
}
