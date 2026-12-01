import type { Orchestrator } from "./orchestrator.ts";
import type { UiCommand, UiEvent } from "./types.ts";

/**
 * Runs one command from a page. Reads and results only the asking page needs go to `reply`;
 * everything else reaches every page through the orchestrator's events.
 * Used by the local UI server and the hub alike.
 */
export async function handleCommand(orch: Orchestrator, cmd: UiCommand, reply: (e: UiEvent) => void): Promise<void> {
  switch (cmd.type) {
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
      return reply({ type: "notice", message: "업데이트를 받는 중입니다. 끝나면 ADE가 다시 시작되며 잠시 연결이 끊깁니다." });
    case "reorderProjects":
      orch.reorderProjects(cmd.ids);
      return;
    case "moveProject":
      await orch.moveProject(cmd.projectId, cmd);
      return reply({ type: "notice", message: "프로젝트 위치를 바꿨습니다. 코디네이터는 새 위치에서 다시 시작하고, 이미 있던 스레드는 원래 위치에서 계속합니다." });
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
      return reply({ type: "notice", message: "PC에 로그인 결과를 넘겼습니다." });
    case "mcpLogin":
      return reply({ type: "mcpLogin", runnerId: cmd.runnerId, name: cmd.name, url: await orch.mcpLogin(cmd.runnerId, cmd.name) });
    case "mergeThread":
      return reply({ type: "notice", message: await orch.mergeThread(cmd.threadId) });
    case "createPullRequest":
      return reply({ type: "notice", message: await orch.createPullRequest(cmd.threadId) });
    case "login":
      await orch.login(cmd.method, cmd.runnerId);
      return;
    case "createProject":
      await orch.createProject(cmd);
      return;
    case "deleteProject":
      orch.deleteProject(cmd.projectId);
      return;
    case "send":
    case "spawnThread":
      try {
        if (cmd.type === "send") await orch.sendUserMessage(cmd.threadId, cmd.text, cmd.uploads, cmd.clientId);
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
    case "pairRunner":
    case "renameRunner":
    case "removeRunner":
      throw new Error("PC 추가와 삭제는 허브에서만 할 수 있습니다.");
  }
}
