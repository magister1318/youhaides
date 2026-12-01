import type { Project, RunnerInfo, Thread } from "./types.ts";
export function projectFolder(project: Project, runnerId: string): string | undefined {
  return project.repoPath ? runnerId === (project.runnerId ?? "local") ? project.repoPath : project.folderMappings?.[runnerId] : undefined;
}
export function moveRefusal(project: Project, thread: Thread, target: RunnerInfo, current: string): string | undefined {
  if (target.id === current) return "지금 사용하는 PC입니다.";
  if (!target.online) return "PC가 꺼져 있습니다.";
  if (project.repoPath && !projectFolder(project, target.id)) return "이 PC에 프로젝트 폴더가 연결되지 않았습니다.";
  return undefined;
}
