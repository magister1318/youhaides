# ADE for Codex

ADE(Agent Development Environment)는 프로젝트 채팅에서 Codex 작업을 나누고 여러 PC에서 진행 상황을 확인하는 환경입니다. 코디네이터는 작업 스레드를 만들고 보고를 받습니다. 사람은 각 스레드에 지시하고 명령·파일 변경 승인과 결정 카드에 응답할 수 있습니다. 코드 작업은 PC의 git worktree에서 진행합니다.

기본 구성은 **Cloudflare 허브 + 웹/PWA + PC 러너**입니다. 모델 실행은 PC의 `codex app-server`가 담당하며 Codex와 ChatGPT 로그인 정보는 PC에 남습니다. 허브 로그인은 별개입니다. 로컬 core 서버와 Vite로 실행하는 개발 경로도 유지합니다.

## 구조

Worker는 웹 정적 파일을 제공하고 API와 WebSocket을 하나의 `Hub` Durable Object로 보냅니다. SQLite에는 프로젝트, 스레드, 메시지, 프로젝트 메모리, 설정, 세션과 전달 대기열을 저장합니다. R2에는 첨부·결과물·공용 파일·썸네일 사본을 저장하며 파일 목록과 용량 예약은 SQLite에 둡니다. R2 바인딩이 없으면 SQLite 파일 저장소를 사용합니다.

Store는 변경 행과 삭제만 묶어서 저장합니다. 허브 시작 시 전체 메시지 기록 대신 최근 기록과 복구에 필요한 메시지를 읽습니다. 첫 화면에는 프로젝트 채팅당 최근 60개, 작업 스레드당 최근 150개를 제공하고 이전 기록은 페이지로 읽습니다.

WebSocket은 hibernation API를 사용합니다. PC가 연결되어 있어도 유휴 상태에는 잠들 수 있고 실행 중인 턴이나 준비·복사 작업이 있을 때만 메모리를 유지합니다. 중요한 상태는 메모리에만 두지 않습니다. 입력 대기열, 승인, 오프라인 승인 답변, 업로드 진행 정보와 알림 보류는 저장소에서 복구하고 소켓 attachment로 러너 연결을 다시 구성합니다. 예약·복구 점검은 alarm으로 실행합니다.

사용자 입력은 현재 턴이 끝나기를 기다립니다. 코디네이터와 시스템 지시는 진행 중인 턴을 steer할 수 있습니다. PC가 꺼져 있으면 입력을 저장하고 재연결 시 전달합니다. 수신 여부가 불명확한 전달은 Codex 기록과 대조합니다.

```text
packages/core/src/
  orchestrator.ts       기존 공개 API를 유지하는 조합 루트
  orchestrator/         runners, threads, turns, approvals, uploads, files,
                        integrations, recovery, notifications, tools, state,
                        context, shared
  codex/                app-server 프로세스, JSON-RPC와 프로토콜
  store*.ts, host*.ts    증분 저장소와 PC/원격 호스트
packages/runner/        PC 연결, RPC 브리지와 재연결
apps/hub/src/
  hub.ts                Durable Object 조합 루트
  hub/                  lifecycle, sessions, routes, pages, runners,
                        notifications, context, shared
  sql.ts                SQLite/R2 저장과 마이그레이션
  export.ts             페이지 기반 백업 읽기
apps/web/src/
  App.tsx               배치와 상태 라우팅
  useAppWorkspace.ts    선택·알림·키보드·공유·대화상자 상태
  Sidebar.tsx, ThreadList.tsx, ThreadPane.tsx, AppHeader.tsx
  CommandPalette.tsx, AppDialogs.tsx, ProjectSettings.tsx, MoreMenu.tsx
  styles/index.css      영역별 CSS를 원래 순서로 import, mobile.css가 마지막
apps/desktop/           Tauri 셸, 러너 번들, Node 리소스와 릴리스 스크립트
apps/site/              소개 페이지와 데스크톱 다운로드 배포
docs/DESIGN.md          저장·복구·전달 설계
```

## 첨부와 저장 한도

허브 모드에서는 PC가 꺼져 있어도 첨부를 먼저 허브에 올립니다. 큰 파일은 4MiB 조각으로 전송하며 파일당 500MiB, 메시지당 합계 1GiB까지입니다. 전달 시 필요한 파일을 PC로 가져옵니다. 클라우드 프로젝트의 작업 결과와 공용 파일도 허브에 사본을 유지합니다. PC 폴더 프로젝트의 결과는 해당 PC가 필요할 수 있습니다.

기본 저장 예산은 **8,000,000,000바이트**이며 설정에서 1GB~9.5GB(십진 단위)로 조정합니다. 진행 중 예약 용량도 검사합니다. 정리는 PC 사본이 확인된 30일 이상 지난 첨부, 보관·삭제된 스레드 출력과 원본이 사라진 썸네일을 대상으로 하며 대기 지시에 필요한 파일은 보호합니다. 정리된 파일은 PC가 연결되어 있으면 PC에서 읽을 수 있습니다. 예산은 ADE의 제한이며 공급자의 무료 사용을 보장하지 않습니다.

## 로그인과 클라이언트

허브 최초 설정에는 `SETUP_CODE`가 필요합니다. 이후 비밀번호와 세션 쿠키로 로그인합니다. 설정에서 TOTP 2단계 인증, 로그인 기기 조회·해제를 지원합니다. Google 로그인은 `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` 설정이 있어야 사용할 수 있습니다. 세션은 90일 기준으로 갱신하고 사용 시각·만료 갱신 쓰기는 하루에 한 번으로 제한합니다.

러너가 표시하는 코드를 허브의 **PC 추가**에 입력해 연결합니다. 설정과 토큰은 `ADE_DATA_DIR`(기본 `~/.ade`)의 `runner.json`에 저장합니다. Tauri 데스크톱 앱은 허브 창, 백그라운드 러너와 트레이를 제공합니다. Windows 설치 프로그램에는 러너와 고정 버전 Node가 포함됩니다. 포함된 Node가 없을 때만 시스템 Node를 사용하며 Codex는 별도로 설치해야 합니다. [desktop README](apps/desktop/README.md)를 참고하세요.

웹은 설치 가능한 PWA이며 상태 보드, 모바일 단일 창 전환, 텍스트·파일 공유 대상, 파일 미리보기·이미지 마크업, 저장된 프롬프트, 알림과 조용한 시간·하루 요약을 지원합니다. 푸시는 허브 알림을 다시 조회하도록 깨우는 방식입니다. 네트워크가 없을 때는 재연결 안내를 제공하며 작업 화면 전체를 오프라인 캐시하지는 않습니다.

## 로컬 개발

소스 개발에는 Node.js 22+, npm과 git이 필요합니다. 실제 모델을 사용할 PC에는 Codex CLI도 설치합니다. 코드의 `TESTED_CODEX_VERSION`은 0.164.0입니다.

```bash
npm.cmd install
npm.cmd run build -w @ade/web
# apps/hub/.dev.vars에 SETUP_CODE=개발용코드 설정
npm.cmd run dev -w @ade/hub
```

`http://127.0.0.1:8787`에서 최초 설정을 진행합니다. `wrangler dev`는 Vite 소스가 아니라 **apps/web/dist**를 제공합니다. UI 확인 전에 변경된 웹을 반드시 `npm.cmd run build -w @ade/web`로 다시 빌드하세요. 로컬 Wrangler 상태는 `.wrangler/`에 보관됩니다.

별도 터미널에서 모의 러너를 실행하고 연결 코드를 허브에 입력합니다. 다음 환경 변수 표기는 POSIX 셸 기준입니다.

```bash
ADE_DATA_DIR=<dir> npx tsx packages/runner/src/main.ts --mock --hub http://127.0.0.1:8787 --name TESTPC
```

PowerShell에서는 `$env:ADE_DATA_DIR="<dir>"`를 설정한 다음 `npm.cmd exec -- tsx packages/runner/src/main.ts --mock --hub http://127.0.0.1:8787 --name TESTPC`를 실행합니다. `--mock`은 app-server만 대체하므로 실제 파일 작업에는 개발용 폴더를 사용합니다.

모의 입력은 지시어를 한 줄씩 순서대로 처리합니다.

| 지시어 | 동작 |
| --- | --- |
| `/say <text>` | 에이전트 메시지 스트리밍 |
| `/tool <name> <json args>` | ADE 동적 도구 호출 |
| `/cmd <command>` | 명령 승인 요청과 모의 실행 결과 |
| `/ask` | MCP 입력 양식 요청 |
| `/edit <path>` | 파일 변경 승인과 모의 diff |
| `/hold` | 추가 입력이 올 때까지 턴 유지 |
| `/fail <message>` | 실패로 턴 종료 |

허브 없이 실행하려면 `npm.cmd run dev:mock`(core :4517 + Vite :5173), 실제 Codex는 `npm.cmd run dev`를 사용합니다. core/runner는 `ADE_DATA_DIR`, `ADE_CODEX_BIN`, `ADE_DEBUG=1`을 사용합니다. 로컬 core 포트는 `ADE_PORT`, 모델 기본값은 `ADE_MODEL`로 지정합니다. 러너의 허브 주소는 `--hub` 또는 `ADE_HUB`로 지정합니다.

## 검증과 배포

```bash
npm.cmd run typecheck
npm.cmd test
npm.cmd run build -w @ade/web
npm.cmd run check        # 위 세 단계를 순서대로 실행
```

루트 검증은 각 워크스페이스의 스크립트를 실행합니다. core/runner/hub/web 테스트와 desktop의 Node 번들 준비 테스트를 포함하며 desktop JS 테스트도 TypeScript `checkJs`로 검사합니다. desktop 테스트에는 Bash와 `sha256sum`이 필요합니다(Windows는 Git Bash 경로 사용). 정적 소개 사이트에는 별도 타입·테스트 스크립트가 없습니다. 모델 호출 테스트는 모의 app-server를 사용합니다.

허브 배포는 Cloudflare 인증과 Wrangler 설정의 Durable Object·R2를 준비하고 `SETUP_CODE`를 secret으로 설정한 뒤 실행합니다.

```bash
npm.cmd run deploy:hub   # 웹 빌드 후 Wrangler 배포
```

배포는 수동으로 수행하며 GitHub Actions를 사용하지 않기로 했습니다. Windows 데스크톱 릴리스는 [apps/desktop/release.sh](apps/desktop/release.sh)로 Linux에서 cross-build하고 `apps/site`에 설치 프로그램과 `download/latest.json`을 배포합니다. Node 다운로드와 캐시의 SHA-256을 모두 검증합니다. Rust/cargo-xwin/NSIS/LLVM 도구와 Cloudflare 토큰 등 준비 사항은 [desktop README](apps/desktop/README.md)에 있습니다.

## 백업 아카이브 v1

설정의 백업은 브라우저에서 JSZip으로 ZIP을 만듭니다. 가져오기는 아직 구현되어 있지 않습니다.

```text
manifest.json              format: "ade-backup", version: 1, at(ms), attachments,
                           consistency, attachmentScope
projects.jsonl
threads.jsonl
decisions.jsonl
prompts.jsonl
settings.jsonl
messages/<threadId>.jsonl   메시지를 sequence 순서로 기록
files.jsonl                key, mime, size, mtime
attachments/<key>          첨부 포함 선택 시 허브 사본
missing-files.json         내보내는 중 사라진 파일 key 목록
```

JSONL은 한 줄에 JSON 객체 하나입니다. 첨부를 제외해도 파일 목록은 남으며 PC에만 있는 파일은 포함하지 않습니다. `u/`, `t/`, `s/` 사본이 대상이고 썸네일은 제외합니다. 인증 세션당 하나의 내보내기 임대를 허용하고 페이지는 최대 100행입니다. 메시지는 시작 당시 마지막 sequence로 상한을 고정하고 나머지는 페이지를 읽는 시점의 값입니다. 전체 DB의 동일 시점 스냅샷은 아닙니다. 완료·취소하면 임대를 해제하며 사용이 끊기면 마지막 갱신에서 10분 후 만료됩니다.

설정은 `orch.notifications`, `orch.storage.budget`만 내보냅니다. 인증 관련 설정, 세션, 토큰, MCP 설정과 프로젝트 메모리는 이 형식의 대상이 아닙니다. 대화·첨부에 직접 적은 내용은 보존됩니다. 브라우저가 ZIP과 첨부를 모으므로 큰 백업은 메모리를 사용합니다. 스레드 메뉴의 Markdown 내보내기는 대화 본문과 첨부·결과물 링크를 제공합니다.

## 운영 비용

유휴 연결은 hibernation과 자동 ping 응답으로 상주 시간을 줄입니다. 실행 중 작업과 잦은 예약·PR 점검은 허브를 깨웁니다. SQLite 변경 행만 쓰고 메시지 변경을 묶으며 세션 정보도 쓰기 빈도를 제한합니다. R2의 용량과 읽기·쓰기 요청도 관리해야 합니다. 저장 예산과 정리는 이를 돕지만 공급자 전체 사용량이나 요금 상한을 강제하지 않습니다. 설정의 허브 사용량은 운영 상태를 확인하는 용도입니다.

세부 구현은 [DESIGN.md](docs/DESIGN.md)를 참고하세요.
