# ADE 설계

ADE는 프로젝트 코디네이터와 작업 스레드를 Codex app-server의 thread/turn에 연결합니다. 웹은 상태와 카드, 메시지, 파일을 표시하고 실제 모델과 로컬 도구는 PC에서 실행합니다. 기본 배포는 한 사용자의 허브와 여러 PC 러너이며 로컬 core 서버 경로도 유지합니다.

## 실행 구조

```text
React 웹/PWA 또는 Tauri의 허브 창
  ├─ 정적 파일 → Worker assets (apps/web/dist)
  └─ API / 페이지 WebSocket
       ↓
Worker → Hub Durable Object (이름: main)
  ├─ Orchestrator: 프로젝트, 전달, 승인, 작업·복구
  ├─ SQLite: 도메인 행, 메시지, 메모리, 인증, 대기열, 파일 메타데이터
  ├─ R2: 첨부·출력·공용 파일·썸네일 사본
  └─ 러너 WebSocket / JSON-RPC
       ↓
PC Runner → Codex app-server (stdio JSON-RPC)
          → LocalHost: 폴더, git/worktree, 파일 전송
```

`apps/hub/src/index.ts`가 API·소켓·파일 경로를 허브로 보내고 나머지는 assets로 제공합니다. 허브에는 Codex 프로세스나 ChatGPT OAuth 자격 증명을 두지 않습니다. 각 PC가 app-server와 Codex 인증을 소유합니다. 데스크톱 앱은 같은 허브 UI를 열면서 러너를 백그라운드에서 실행합니다.

## 모듈 경계

`packages/core/src/orchestrator.ts`는 생성자, 내부 상태와 기존 메서드·이벤트 API를 유지하는 조합 루트입니다. `orchestrator/`의 함수는 모듈별 `Pick<OrchestratorContext, ...>`를 받아 필요한 상태와 작업만 사용합니다. 루트가 getter/setter와 메서드 어댑터로 이를 연결합니다. 구현 함수는 루트 클래스를 import하지 않으며 상속 체인을 추가하지 않습니다.

| 모듈 | 책임 |
| --- | --- |
| `runners.ts` | PC 연결·재연결, 실행 턴 대조, 계정·모델 정보 |
| `threads.ts` | 프로젝트·스레드 생성/삭제, 이름·고정·보관, fork, PC 이동 |
| `turns.ts` | 사용자 메시지, 대기열 변경·배출, start/steer와 Codex thread 준비 |
| `approvals.ts` | 승인 트랜잭션, 항상 허용, 결정 응답과 서버 요청 |
| `uploads.ts` | 첨부 저장, 조각 업로드와 PC로 가져오기 |
| `files.ts` | 파일 조회·사본·공용 파일·출력, 저장 예산·정리 |
| `integrations.ts` | 검토·merge/PR, MCP, 진단과 프로젝트 메모리 |
| `recovery.ts` | tick, 정체 복구, 예약·반복 작업과 PR 감시 |
| `notifications.ts` | Codex 알림·item 처리, 코디네이터 보호·대체 위임 |
| `tools.ts` | ADE 동적 도구 디스패치 |
| `state.ts` | 스냅샷·기록·프롬프트, 메시지/상태 이벤트와 중복 처리 |
| `shared.ts`, `context.ts` | 공통 타입·상수·변환과 내부 capability 계약 |

허브도 `hub.ts`를 Durable Object 조합 루트로 두고 `hub/lifecycle.ts`, `sessions.ts`, `routes.ts`, `pages.ts`, `runners.ts`, `notifications.ts`로 나눕니다. `routes.ts`는 기존 순서의 인증·파일/저장소·백업 라우팅을 담당합니다. 데이터 읽기와 파일 스트리밍은 `export.ts`, `serve-file.ts`, `uploads-http.ts`, SQLite/R2 구현은 `sql.ts`에 있습니다.

웹의 `App.tsx`는 배치를 구성하고 `useAppWorkspace.ts`의 상태를 각 영역에 연결합니다. Sidebar, ThreadList, ThreadPane, AppHeader, CommandPalette, AppDialogs, ProjectSettings와 MoreMenu는 별도 파일입니다. `styles.css` → `styles/index.css`에서 기존 CSS의 연속 구간을 순서대로 import하고 `mobile.css`를 마지막에 적용합니다. 뒤쪽 override를 앞쪽 영역에 합치지 않아 cascade를 보존합니다.

## 저장과 지연 메시지 로딩

Store는 프로젝트·스레드·결정·프롬프트의 작은 행과 메시지 인덱스를 관리합니다. `touch()`는 작은 행의 직렬화된 값과 비교하고 메시지는 명시적으로 dirty 표시합니다. 변경은 200ms 단위로 묶을 수 있으며 `flush()`는 upsert/delete delta를 backend의 원자적 저장에 전달합니다. 입력 접수나 승인 응답처럼 내구성이 필요한 경계에서는 즉시 flush합니다.

허브의 `SqlBackend`는 전체 대화를 다시 쓰지 않습니다. 시작 시 각 스레드의 최근 메시지, partial·진행 중 activity·마지막 사용자 입력·마지막 완성 응답을 복구용으로 읽습니다. 전체 메시지 수, 검색, 과거 기록과 첨부 메시지 탐색은 SQL을 사용합니다. 첫 UI snapshot에는 채팅 60개/작업 스레드 150개를 포함하고 이전 기록은 페이지 요청으로 가져옵니다. paged backend의 메모리 기록도 저장 후 제한합니다.

로컬 core의 `store-node.ts`는 Node SQLite backend와 기존 JSON 데이터 이행을 제공하며 파일과 메모리는 PC의 ADE 데이터 디렉터리를 사용합니다. 허브 프로젝트 메모리는 `SqlMemory`를 통해 SQLite에 저장해 PC 간 공유합니다.

## Hibernation과 재연결

허브의 PC·페이지 소켓은 `acceptWebSocket`으로 등록합니다. PC ID와 hello, 페이지의 세션 식별 정보는 소켓 attachment에 직렬화합니다. 러너 ping/pong은 런타임 자동 응답으로 처리해 유휴 연결마다 허브를 깨우지 않습니다.

RPC peer, Promise, Set과 타이머는 임시 실행 정보입니다. 잃으면 안 되는 상태는 저장소에 둡니다. 입력과 전달 marker는 스레드 행에, 대기 승인과 최근 도구 결과는 설정에, 오프라인 승인 답변은 `runner_responses`에 저장합니다. 페어링·실패 횟수·OAuth state·푸시 알림·업로드와 예약 용량도 SQLite에 있습니다. wake와 routine·PR 정보는 스레드/프로젝트 행에 남습니다.

생성자는 저장된 상태와 살아 있는 소켓으로 연결을 구성하고 PC의 실행 턴을 대조합니다. 승인 대기와 오프라인 지시는 잠들 수 있습니다. 활성 턴과 준비·파일 복사 Promise가 있는 동안만 `keepAwake()`가 interval로 상주를 유지합니다. 작업이 끝나면 interval을 해제하고 다음 예약·복구·정리·알림 시점은 alarm으로 계획합니다. 페이지가 열려 있을 때의 사용량 갱신도 alarm에 포함됩니다.

## 전달과 복구

1. 메시지와 `pendingInputs`의 입력 ID·내용을 저장한 뒤 flush합니다. UI client ID로 접수 중복을 검사합니다.
2. PC가 없으면 입력을 유지합니다. 클라우드 프로젝트는 사용 가능한 PC를 선택할 수 있고 폴더 프로젝트는 지정된 PC/폴더를 사용합니다.
3. 스레드별 drain으로 전달을 직렬화합니다. 사용자 지시는 턴 종료를 기다리고 코디네이터·시스템 지시는 steer할 수 있습니다.
4. 필요한 파일과 worktree/폴더를 준비하고 Codex thread를 start/resume합니다. 활성 턴에는 `expectedTurnId`로 steer하고 턴이 이미 끝났다면 start로 이어갑니다.
5. 전달 marker와 Codex 기록을 대조해 응답이 유실된 start/steer를 중복 수행하지 않도록 합니다. 수신 여부가 확인되지 않으면 대기열을 유지합니다.
6. 알림으로 메시지·activity·상태를 갱신하고 UI 이벤트를 보냅니다. 장시간 실행 도구를 고려하면서 무응답 턴을 점검하고 잃어버린 준비 상태도 복구합니다.

코디네이터는 read-only 정책과 제한된 도구 설정으로 위임에 집중합니다. 금지된 작업 item을 감지하면 턴을 중단하고 요청을 작업 스레드로 넘기는 보호 경로가 있습니다. 동적 도구는 스레드 생성·메시지·체크리스트·상태·결정·메모리·예약 등을 연결합니다. `commands.ts`는 기존 UI 명령을 Orchestrator API에 연결합니다.

PC 이동은 기존 대화를 보존하면서 새 Codex 세션에 제한된 최근 문맥과 첨부를 넘깁니다. 폴더 프로젝트는 대상 PC의 폴더 매핑이 필요합니다. 이전 PC의 작업 사본 변경을 복사하지 않습니다. 실행 중 이동 예약과 대기 입력은 스레드에 저장합니다.

## 파일과 저장 예산

FileStore는 `u/<projectId>/<file>`(업로드), `t/<threadId>/<path>`(출력), `s/<projectId>/<path>`(공용 파일), `thumb/...` 키를 사용합니다. R2에는 바이트를, SQLite에는 인덱스·용량 합계·예약·PC 사본 확인·정리 표시를 둡니다. R2가 없으면 `SqlFiles`가 바이트도 SQLite 조각으로 저장합니다. 기존 SQLite 파일의 R2 이행은 저장된 journal을 사용합니다.

업로드는 PC 연결 전에 허브에 조각과 진행 정보를 저장하고 전달할 때 PC로 가져옵니다. 원본당 최대 500MiB, 메시지당 1GiB, 조각은 4MiB입니다. 파일 응답은 범위 요청을 지원하고 경로 검사는 프로젝트/스레드/공용 루트 안의 파일만 제공하도록 합니다.

기본 예산은 십진 8GB, 설정 범위는 1~9.5GB입니다. 예약도 합산해 검사합니다. 예산이 부족하면 정리 후 다시 검사하고 부족하면 바이트를 받기 전에 거절합니다. 주기 정리는 사용량이 80% 이상이고 마지막 정리에서 하루가 지났을 때 수행합니다. PC 사본이 확인된 오래된 첨부, 보관/삭제된 스레드 출력과 불필요한 썸네일을 정리하고 대기 입력·handover가 참조하는 파일은 보호합니다. 정리된 업로드는 연결된 PC의 사본으로 읽을 수 있습니다.

## 인증과 PC 실행 환경

최초 비밀번호 설정은 `SETUP_CODE`로 보호합니다. 비밀번호는 salt와 PBKDF2-SHA256, 세션 ID와 PC 토큰은 SHA-256 해시로 저장합니다. 세션 쿠키는 HttpOnly/Secure/SameSite=Strict이며 90일 세션의 만료·사용 정보 쓰기는 하루 한 번으로 제한합니다. 페이지 소켓도 세션을 검사합니다.

TOTP 등록·해제, 신뢰 기기, 개별 세션 취소와 다른 세션 로그아웃을 지원합니다. 선택 설정인 Google OAuth의 state와 추가 TOTP 대기도 저장합니다. 로그인 실패 기록은 SQLite에서 제한합니다. cookie 목록은 요청 객체에 연결해 병렬 요청끼리 섞이지 않게 합니다.

러너는 허브에서 승인된 페어링 코드로 토큰을 받아 `runner.json`에 보관합니다. Windows 데스크톱 리소스에는 `runner.mjs`, 고정 Node 실행 파일과 라이선스가 있습니다. 릴리스 스크립트는 `node-runtime.json`의 SHA-256을 다운로드와 캐시에 모두 검사합니다. 런타임이 없을 때만 PATH의 Node로 대체하며 손상된 번들을 조용히 대체하지 않습니다.

## PWA와 알림

manifest에는 독립 창 실행, 상태 보드·새 지시·확인 필요 항목 바로가기와 텍스트/파일 공유 대상이 있습니다. service worker는 공유 파일을 Cache Storage에 저장하고 페이지에서 프로젝트를 고르게 합니다. navigation의 네트워크 실패에는 자동 재연결 안내를 제공하며 일반 작업 화면을 오프라인 복제하지 않습니다.

완료·실패·승인·결정 등은 페이지 알림과 Web Push로 전달합니다. 푸시에는 본문을 넣지 않고 service worker가 인증된 API에서 알림을 읽습니다. 조용한 시간과 하루 요약은 저장된 IANA 시간대와 alarm을 사용합니다. 보류 알림·발송 상태와 digest는 저장소에 남고 최근 30회의 digest를 유지합니다.

## 백업 v1과 한계

`export.ts`는 세션별 내구성 임대와 최대 100행 페이지를 제공합니다. 메시지 상한 sequence는 시작 시 고정하고 다른 행은 읽는 시점의 값을 사용합니다. 임대는 완료/취소 시 해제하고 사용이 끊기면 마지막 갱신 후 10분에 만료됩니다. 허브는 전체 내보내기를 메모리에 보관하지 않습니다.

`backup.ts`는 `manifest.json`(`format: "ade-backup"`, `version: 1`, 생성 시각, 첨부 포함 여부와 일관성/사본 범위), 프로젝트·스레드·결정·프롬프트·허용 설정 JSONL, `messages/<threadId>.jsonl`, `files.jsonl`, 선택한 `attachments/<key>`, `missing-files.json`을 ZIP으로 구성합니다. 원본 메시지 URL과 출력 참조를 보존합니다. 설정은 알림과 저장 예산만 포함하고 인증 정보·MCP 설정·프로젝트 메모리는 대상이 아닙니다. 첨부는 허브 u/t/s 사본이며 PC 전용 파일과 썸네일은 제외합니다. 전체 DB 스냅샷이나 복원 기능은 제공하지 않습니다. ZIP 조립은 브라우저 메모리를 사용합니다.

## 개발·검증·운영

개발은 `apps/hub/.dev.vars`의 `SETUP_CODE`와 `npm.cmd run dev -w @ade/hub`를 사용합니다. Wrangler는 `apps/web/dist`를 제공하므로 UI 확인 전에 `npm.cmd run build -w @ade/web`를 실행합니다. 모의 PC는 `ADE_DATA_DIR=<dir> npx tsx packages/runner/src/main.ts --mock --hub http://127.0.0.1:8787 --name TESTPC`로 연결합니다(POSIX 환경 변수 표기). `/say`, `/tool`, `/cmd`, `/ask`, `/edit`, `/hold`, `/fail`은 [README](../README.md)에 정리되어 있습니다.

`npm.cmd run check`는 워크스페이스 타입 검사, core/runner/hub/web/desktop 테스트와 웹 빌드를 순서대로 실행합니다. 허브 배포는 `npm.cmd run deploy:hub`, 데스크톱 배포는 `apps/desktop/release.sh`로 수행합니다. GitHub Actions를 쓰지 않는 수동 배포 정책입니다.

운영 비용은 유휴 hibernation, 활성 턴·준비 작업의 상주 시간, alarm 빈도, SQLite 읽기/행 쓰기와 R2 바이트·요청 수에 영향을 받습니다. 증분 저장·지연 메시지 로딩·세션 쓰기 제한·저장 예산으로 이를 줄입니다. 앱의 예산과 사용량 표시는 Cloudflare 계정 전체의 과금 상한이 아닙니다.
