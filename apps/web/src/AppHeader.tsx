import { BookOpen, Library, ListTree, Menu, PanelLeftOpen, PanelRightClose, PanelRightOpen, Settings2 } from "lucide-react";
import { MoreMenu } from './MoreMenu.tsx';
import { IconButton } from "./ui.tsx";
import type { AppWorkspace } from './useAppWorkspace.ts';
type Props = Pick<AppWorkspace,
  | 'state'
  | 'setSettings'
  | 'setMemory'
  | 'setLibrary'
  | 'setChatMove'
  | 'setChatExport'
  | 'chat'
  | 'project'
  | 'panes'
  | 'narrow'
  | 'setPhone'
>;

export function AppHeader({ workspace }: { workspace: Props }) {
  const {
    state,
    setSettings,
    setMemory,
    setLibrary,
    setChatMove,
    setChatExport,
    chat,
    project,
    panes,
    narrow,
    setPhone,
  } = workspace;
  return (
    <>
      <header className="center-head">
            {narrow ? (
              <IconButton label="메뉴" onClick={() => setPhone("menu")}>
                <Menu size={18} />
              </IconButton>
            ) : !panes.leftOpen && (
              <IconButton label="사이드바 열기" shortcut="Ctrl B" onClick={() => panes.toggle("leftOpen", true)}>
                <PanelLeftOpen size={17} />
              </IconButton>
            )}
            <div className="center-title">
              {project ? (
                <>
                  <h1>{project.name}</h1>
                  {chat && chat.state === "working" && <span className="muted small"><span className="spinner" /> 코디네이터 응답 중</span>}
                </>
              ) : (
                <h1>ADE</h1>
              )}
            </div>
            <div className="spacer" />
            {project && (
              <IconButton label="라이브러리 (프로젝트의 모든 파일)" onClick={() => setLibrary(true)}>
                <Library size={17} />
              </IconButton>
            )}
            {project && !narrow && (
              <IconButton label="프로젝트 메모리" onClick={() => setMemory(true)}>
                <BookOpen size={17} />
              </IconButton>
            )}
            {project && !narrow && (
              <IconButton label="프로젝트 설정" onClick={() => setSettings(true)}>
                <Settings2 size={17} />
              </IconButton>
            )}
            {project && <MoreMenu items={[
              ...(state.hub && chat ? [{ label: "대화 내보내기", run: () => setChatExport(true) }, { label: "다른 PC로 옮기기", run: () => setChatMove(true) }] : []),
              { label: "프로젝트 메모리", run: () => setMemory(true) },
              { label: "프로젝트 설정", run: () => setSettings(true) },
            ]} />}
            {project && narrow && (
              <IconButton label="스레드 목록" onClick={() => setPhone("list")}>
                <ListTree size={18} />
              </IconButton>
            )}
            {project && !narrow && (
              <IconButton label={panes.rightOpen ? "오른쪽 창 닫기" : "오른쪽 창 열기"} shortcut="Ctrl J" onClick={() => panes.toggle("rightOpen")}>
                {panes.rightOpen ? <PanelRightClose size={17} /> : <PanelRightOpen size={17} />}
              </IconButton>
            )}
          </header>
    </>
  );
}
