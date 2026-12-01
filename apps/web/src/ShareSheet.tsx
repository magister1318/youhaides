import { t as translate } from "./i18n/index.ts";
import type { Project } from "../../../packages/core/src/types.ts";
import * as Dialog from "./Dialog.tsx";
import type { SharedDraft } from "./share.ts";

export function ShareSheet({ share, projects, onClose, onPick }: { share: SharedDraft | null; projects: Project[]; onClose: () => void; onPick: (project: Project) => void }) {
  return <Dialog.Root open={!!share} onOpenChange={(open) => !open && onClose()}>
    <Dialog.Portal>
      <Dialog.Overlay className="overlay" />
      <Dialog.Content className="dialog share-sheet" title={translate("shareSheet.project_to_share_with")} aria-describedby={undefined}>
        <p className="muted small">{share?.title || translate("shareSheet.shared_content")}{share?.files.length ? translate("app.files", { length: share.files.length }) : ""}</p>
        {share?.text && <p className="share-preview">{share.text}</p>}
        <div className="share-projects">
          {projects.map((project) => <button className="btn" key={project.id} onClick={() => onPick(project)}>{project.name}</button>)}
          {!projects.length && <p className="muted small">{translate("shareSheet.create_a_project_then_reopen_the_shared")}</p>}
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
