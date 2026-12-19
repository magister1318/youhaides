import { t as translate } from "./i18n.ts";
import type { Orchestrator } from "./orchestrator.ts";
import type { UiCommand, UiEvent } from "./types.ts";

/**
 * Runs one command from a page. Reads and results only the asking page needs go to `reply`;
 * everything else reaches every page through the orchestrator's events.
 */
export async function handleCommand(orch: Orchestrator, cmd: UiCommand, reply: (e: UiEvent) => void): Promise<void> {
  switch (cmd.type) {
    case "testNotification":
      orch.emit("testNotification");
      return;
    case "setLanguage":
      return orch.setLanguage(cmd.language, cmd.system);
    case "systemLanguage":
      return orch.setSystemLanguage(cmd.system);
    case "finishOnboarding":
      return orch.finishOnboarding();
    case "setNotifications":
      return orch.setNotifications(cmd.kind, cmd.enabled);
    case "checkCodex":
      return orch.checkCodex?.();
    case "refreshAccount":
      await orch.refreshAccount(cmd.runnerId);
      return;
    case "loadMoveInfo":
      return reply({ type: "moveInfo", info: await orch.threadMoveInfo(cmd.threadId) });
    case "moveThread":
      await orch.requestThreadMove(cmd.threadId, cmd.runnerId, cmd.afterTurn, cmd.acceptLocalChanges);
      return;
    case "cancelThreadMove":
      orch.cancelThreadMove(cmd.threadId);
      return;
    case "mapProjectFolder":
      await orch.mapProjectFolder(cmd.projectId, cmd.runnerId, cmd.path);
      return;
    case "loadFileHistory":
      return reply({ type: "fileHistory", threadId: cmd.threadId, beforeId: cmd.beforeId, ...orch.fileHistory(cmd.threadId, cmd.beforeId, cmd.limit) });
    case "updatePendingInput":
      try { orch.updatePendingInput(cmd.threadId, cmd.inputId, cmd.action, cmd.text); }
      catch (err) {
        const thread = orch.store.thread(cmd.threadId);
        if (thread) reply({ type: "thread", thread });
        reply({ type: "error", message: err instanceof Error ? err.message : String(err) });
      }
      return;
    case "pinThread":
      orch.pinThread(cmd.threadId, cmd.pinned);
      return;
    case "savePrompt":
      orch.savePrompt(cmd);
      return;
    case "deletePrompt":
      orch.deletePrompt(cmd.id);
      return;
    case "reorderPrompts":
      orch.reorderPrompts(cmd.ids);
      return;
    case "loadHistory":
      return reply({ type: "history", threadId: cmd.threadId, ...orch.history(cmd.threadId, cmd.before ?? cmd.beforeId, cmd.limit) });
    case "loadReview":
      return reply({ type: "review", review: await orch.review(cmd.threadId) });
    case "loadLibrary":
      return reply({ type: "library", projectId: cmd.projectId, items: await orch.library(cmd.projectId) });
    case "deleteShared":
      await orch.deleteShared(cmd.projectId, cmd.path);
      return reply({ type: "library", projectId: cmd.projectId, items: await orch.library(cmd.projectId) });
    case "search":
      return reply({ type: "searchResults", q: cmd.q, hits: orch.search(cmd.q) });
    case "loadMemory":
      return reply({ type: "memory", projectId: cmd.projectId, files: orch.memoryFiles(cmd.projectId) });
    case "writeMemory":
    case "deleteMemory":
      if (cmd.type === "writeMemory") orch.writeMemory(cmd.projectId, cmd.name, cmd.content);
      else orch.deleteMemory(cmd.projectId, cmd.name);
      return reply({ type: "memory", projectId: cmd.projectId, files: orch.memoryFiles(cmd.projectId) });
    case "listFolders":
      return reply({ type: "folders", runnerId: cmd.runnerId, listing: await orch.listFolders(cmd.runnerId, cmd.path) });
    case "pickFolder":
      return reply({ type: "folderPicked", runnerId: cmd.runnerId, path: await orch.pickFolder(cmd.runnerId) });
    case "refreshCodex":
      return reply({ type: "notice", message: await orch.refreshCodex(cmd.runnerId) });
    case "updateApp":
      await orch.updateApp(cmd.runnerId);
      return reply({ type: "notice", message: translate("commands.downloading_an_update_youhaness_will_restart_and") });
    case "reorderProjects":
      orch.reorderProjects(cmd.ids);
      return;
    case "moveProject":
      await orch.moveProject(cmd.projectId, cmd);
      return reply({ type: "notice", message: translate("commands.project_location_changed_the_coordinator_will_restart") });
    case "diagnose":
      return reply({ type: "diagnostics", runnerId: cmd.runnerId, report: await orch.diagnostics(cmd.runnerId) });
    case "loadMcp":
      return reply({ type: "mcp", ...(await orch.mcpState()) });
    case "saveMcp":
    case "removeMcp":
      if (cmd.type === "saveMcp") await orch.saveMcp(cmd.server, cmd);
      else await orch.removeMcp(cmd.name);
      return reply({ type: "mcp", ...(await orch.mcpState()) });
    case "finishLogin":
      await orch.finishLogin(cmd.runnerId, cmd.url);
      return reply({ type: "notice", message: translate("commands.passed_the_sign_in_result_to_the") });
    case "mcpLogin":
      return reply({ type: "mcpLogin", runnerId: cmd.runnerId, name: cmd.name, url: await orch.mcpLogin(cmd.runnerId, cmd.name) });
    case "mergeThread":
      return reply({ type: "notice", message: await orch.mergeThread(cmd.threadId) });
    case "createPullRequest":
      return reply({ type: "notice", message: await orch.createPullRequest(cmd.threadId) });
    case "login":
      await orch.login(cmd.method, cmd.runnerId);
      return;
    case "createProject": {
      const project = await orch.createProject(cmd);
      if (cmd.requestId) reply({ type: "projectCreated", requestId: cmd.requestId, project });
      return;
    }
    case "deleteProject":
      orch.deleteProject(cmd.projectId);
      return;
    case "send":
    case "spawnThread":
      try {
        if (cmd.type === "send") await orch.sendUserMessage(cmd.threadId, cmd.text, cmd.uploads, cmd.clientId, cmd.steer === true);
        else await orch.spawnFromUser(cmd.projectId, cmd.text, cmd.uploads, cmd.clientId);
      } catch (err) {
        if (!cmd.clientId) throw err;
        reply({ type: "sendFailed", clientId: cmd.clientId, message: err instanceof Error ? err.message : String(err) });
      }
      return;
    case "setThreadModel":
      orch.setThreadModel(cmd.threadId, cmd.model, cmd.effort);
      return;
    case "interrupt":
      await orch.interrupt(cmd.threadId);
      return;
    case "resolveApproval":
      orch.resolveApproval(cmd.id, cmd.decision, cmd.note, cmd.content);
      return;
    case "chooseDecision":
      await orch.chooseDecision(cmd.id, cmd.choice);
      return;
    case "answerDecision":
      await orch.answerDecision(cmd.id, cmd.text);
      return;
    case "seeCompletions":
      if (Array.isArray(cmd.items) && typeof cmd.seen === "boolean") {
        for (const item of cmd.items) if (item) orch.seeCompletion(item.threadId, item.at, cmd.seen);
      }
      return;
    case "setThreadState":
      orch.setThreadState(cmd.threadId, cmd.state);
      return;
    case "renameThread":
      orch.renameThread(cmd.threadId, cmd.title);
      return;
    case "setAlwaysAllow":
      orch.setAlwaysAllow(cmd.threadId, cmd.on);
      return;
    case "forkThread":
      await orch.forkThread(cmd.threadId, cmd.messageId ? { messageId: cmd.messageId, before: !!cmd.before } : undefined);
      return;
    case "cancelWake":
      orch.cancelWake(cmd.threadId);
      return;
    case "watchPr":
      orch.watchPr(cmd.threadId, cmd.url);
      return;
    case "runRoutine":
      await orch.runRoutine(cmd.projectId, cmd.routineId);
      return;
    case "deleteThread":
      orch.deleteThread(cmd.threadId);
      return;
    case "archiveThread":
      orch.archiveThread(cmd.threadId, cmd.archived);
      return;
    case "resumeThread":
      await orch.resumeThread(cmd.threadId);
      return;
    case "updateProject":
      orch.updateProject(cmd.projectId, cmd);
      return;
  }
}
