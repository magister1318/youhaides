import { t as translate } from "./i18n/index.ts";
import { useState } from "react";
import { BookOpen, Library, ListTree, Menu, PanelLeftOpen, PanelRightClose, PanelRightOpen, Settings2 } from "lucide-react";
import { ExportDialog } from "./Backup.tsx";
import { MoreMenu } from './MoreMenu.tsx';
import { IconButton } from "./ui.tsx";
import type { AppWorkspace } from './useAppWorkspace.ts';
import { PhoneIndicator } from "./phone/PhoneSettings.tsx";
type Props = Pick<AppWorkspace,
  | 'state'
  | 'setSettings'
  | 'setAppSettings'
  | 'setSettingsSection'
  | 'setMemory'
  | 'setLibrary'
  | 'chat'
  | 'project'
  | 'panes'
  | 'narrow'
  | 'setPhone'
>;

export function AppHeader({ workspace }: { workspace: Props }) {
  const [exporting, setExporting] = useState(false);
  const {
    state,
    setSettings,
    setAppSettings,
    setSettingsSection,
    setMemory,
    setLibrary,
    chat,
    project,
    panes,
    narrow,
    setPhone,
  } = workspace;
  return (
    <>
      <header className="center-head">
            {exporting && chat && <ExportDialog thread={chat} onClose={() => setExporting(false)} />}
            {narrow ? (
              <IconButton label={translate("appHeader.menu")} onClick={() => setPhone("menu")}>
                <Menu size={18} />
              </IconButton>
            ) : !panes.leftOpen && (
              <IconButton label={translate("appHeader.open_sidebar")} shortcut="Ctrl B" onClick={() => panes.toggle("leftOpen", true)}>
                <PanelLeftOpen size={17} />
              </IconButton>
            )}
            <div className="center-title">
              {project ? (
                <>
                  <h1>{project.name}</h1>
                  {chat && chat.state === "working" && <span className="muted small"><span className="spinner" />{translate("appHeader.coordinator_is_responding")}</span>}
                </>
              ) : (
                <h1>{translate("appHeader.youhaness")}</h1>
              )}
            </div>
            <div className="spacer" />
            <PhoneIndicator onClick={() => { setSettingsSection("phone"); setAppSettings(true); }} />
            {project && (
              <IconButton label={translate("appHeader.library_all_project_files")} onClick={() => setLibrary(true)}>
                <Library size={17} />
              </IconButton>
            )}
            {project && !narrow && (
              <IconButton label={translate("appHeader.project_memory")} onClick={() => setMemory(true)}>
                <BookOpen size={17} />
              </IconButton>
            )}
            {project && !narrow && (
              <IconButton label={translate("appHeader.project_settings")} onClick={() => setSettings(true)}>
                <Settings2 size={17} />
              </IconButton>
            )}
            {project && <MoreMenu items={[
              { label: translate("appHeader.project_memory"), run: () => setMemory(true) },
              { label: translate("appHeader.project_settings"), run: () => setSettings(true) },
              ...(chat ? [{ label: translate("backup.export_chat"), run: () => setExporting(true) }] : []),
            ]} />}
            {project && narrow && (
              <IconButton label={translate("appHeader.threads")} onClick={() => setPhone("list")}>
                <ListTree size={18} />
              </IconButton>
            )}
            {project && !narrow && (
              <IconButton label={panes.rightOpen ? translate("appHeader.close_right_pane") : translate("appHeader.open_right_pane")} shortcut="Ctrl J" onClick={() => panes.toggle("rightOpen")}>
                {panes.rightOpen ? <PanelRightClose size={17} /> : <PanelRightOpen size={17} />}
              </IconButton>
            )}
          </header>
    </>
  );
}
