import { t as translate } from "./i18n.ts";
import type { Project, RunnerInfo, Thread } from "./types.ts";
export function projectFolder(project: Project, runnerId: string): string | undefined {
  return project.repoPath ? runnerId === (project.runnerId ?? "local") ? project.repoPath : project.folderMappings?.[runnerId] : undefined;
}
export function moveRefusal(project: Project, thread: Thread, target: RunnerInfo, current: string): string | undefined {
  if (target.id === current) return translate("threadMove.this_is_the_current_pc");
  if (!target.online) return translate("threadMove.the_pc_is_offline");
  if (project.repoPath && !projectFolder(project, target.id)) return translate("threads.the_project_folder_isnt_connected_on_this");
  return undefined;
}
