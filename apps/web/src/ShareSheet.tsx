import type { Project } from "../../../packages/core/src/types.ts";
import * as Dialog from "./Dialog.tsx";
import type { SharedDraft } from "./share.ts";

export function ShareSheet({ share, projects, onClose, onPick }: { share: SharedDraft | null; projects: Project[]; onClose: () => void; onPick: (project: Project) => void }) {
  return <Dialog.Root open={!!share} onOpenChange={(open) => !open && onClose()}>
    <Dialog.Portal>
      <Dialog.Overlay className="overlay" />
      <Dialog.Content className="dialog share-sheet" title="공유할 프로젝트" aria-describedby={undefined}>
        <p className="muted small">{share?.title || "공유한 내용"}{share?.files.length ? ` · 파일 ${share.files.length}개` : ""}</p>
        {share?.text && <p className="share-preview">{share.text}</p>}
        <div className="share-projects">
          {projects.map((project) => <button className="btn" key={project.id} onClick={() => onPick(project)}>{project.name}</button>)}
          {!projects.length && <p className="muted small">프로젝트를 만든 뒤 공유한 내용을 다시 여세요. 이 기기에 보관되어 있습니다.</p>}
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
