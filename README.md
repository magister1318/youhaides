<p align="center"><img src="apps/web/public/icons/icon-192.png" width="96" alt=""></p>

# 유하네스 · Youhaness · ユハネス

**한국어** · [English](#english) · [日本語](#日本語)

내 PC의 Codex, Antigravity CLI 또는 Claude Code로 돌리는 "프로젝트 채팅 + 작업 스레드" 작업 환경입니다. 프로젝트 채팅에서 코디네이터에게 말하면, 코디네이터가 일을 나눠 작업 스레드 여러 개에 맡기고 동시에 진행합니다. 일하는 도중인 스레드에 바로 지시를 보낼 수 있고, 각 스레드는 체크리스트로 진행 상황을 보여 줍니다.

- **필요한 것**: Windows 10 또는 11 PC, Codex를 쓸 수 있는 ChatGPT 계정 또는 Antigravity CLI나 Claude Code 계정. 백업이나 휴대폰 연결을 쓰려면 GitHub 계정.
- **비용**: 유하네스는 무료(Apache-2.0)입니다. AI 사용량과 과금은 선택한 서비스의 계정과 요금제에 따릅니다.
- **내 데이터**: 대화와 파일은 PC에 저장되며 요청과 첨부 자료는 선택한 AI 서비스에 전송됩니다. **유하랩스는 아무것도 받지 않습니다.** 선택한 백업은 내 GitHub 비공개 저장소에 올라갑니다. 휴대폰을 연결하면 내 PC와 휴대폰이 암호화해서 데이터를 주고받습니다.

### 1.6.0 업데이트

- **Claude 모델 고르기**: Claude Code 프로젝트에서 Opus 5.6, Fable 5.2, Sonnet, Haiku 5.5와 추론 강도를 고를 수 있습니다. 프로젝트 설정에서 프로젝트 채팅과 작업 스레드의 기본값을, 입력창에서 스레드마다 다르게 정합니다. 바꾸지 않으면 전과 같이 Sonnet으로 실행합니다. 고른 모델을 쓸 수 없을 때는 멈추지 않고 Sonnet이 이어서 답하며, 대화에 그 사실을 알립니다.
- **어디서나 같은 상태 이름**: 목록, 상태 보드, 대화에서 **결정 필요**, **승인 필요**, **작업 중**, **검토 대기**, **실패**, **완료**로 똑같이 보입니다.
- **다시 시도**: 실패한 작업이 상태 보드 맨 위에 이유와 함께 나옵니다. 버튼을 누르면 마지막 지시를 다시 쓰지 않아도 이어서 합니다.

### 1.5.2 업데이트

"프로젝트에서 항상 허용"이 이어 붙인 명령까지 살핍니다. `git status`를 허용했다고 `git status && 다른 명령`이 그냥 통과하지 않습니다. 모두 허용한 명령이면 묻지 않고, 처음 보는 명령이 섞였을 때만 묻습니다. 버튼 한 번으로 남은 명령을 함께 허용할 수 있고, 이미 저장한 허용은 그대로 씁니다. PR 댓글이나 다른 스레드의 보고가 사용자의 말처럼 꾸며져도 스레드가 구별할 수 있게 했습니다.

### 1.5.1 업데이트

안정화 판입니다. 대화 저장소를 열지 못하면 빈 앱으로 시작하지 않고 파일을 그대로 둔 채 이유를 알립니다. 설정 파일이 손상되면 원본을 옆에 보관하고 기본 설정으로 시작합니다. 다른 프로그램이 잠근 파일을 열어도 앱이 멈추지 않습니다. 한글 이름의 새 파일이 있어도 변경 탭이 열리고, 첨부를 나중에 고쳤어도 백업을 되살릴 수 있습니다. GitHub에서 이미 지워진 연결 브랜치 때문에 휴대폰 연결이 멈추던 문제도 고쳤습니다.

### 1.5.0 업데이트

예약을 새로 만들었습니다. 한 번·매일·평일·매주·매월 규칙과 시간대를 고를 수 있고, 서머타임과 월말을 계산해 다음 세 번의 실행 시각을 미리 보여 줍니다. 이전 실행이 끝나지 않았으면 다음 회차를 건너뛰고 기록합니다. 사이드바의 **예약**에서 실행 기록과 확인이 필요한 예약을 봅니다. Claude Code 작업이 백그라운드 명령 때문에 끝나지 않던 문제도 고쳤습니다.

### 1.4.0 업데이트

프로젝트별 완료함과 5초 되돌리기, 진행 목차의 갱신 시각, 대화별 파일 찾기와 동영상 조작을 추가했습니다. 휴대폰에서는 메시지를 눌러 동작을 열고 화면 키보드의 Enter로 줄을 바꿉니다.

### 설치

1. [Releases](https://github.com/magister1318/youhaides/releases/latest)에서 `Youhaness-setup-<버전>.exe`를 받아 실행합니다.
2. 코드 서명을 하지 않아 Windows가 **"Windows의 PC 보호"** 창을 띄울 수 있습니다. **추가 정보**를 누른 뒤 **실행**을 누르세요. 받은 파일이 맞는지는 Releases에 함께 올린 `.sha256` 파일로 확인할 수 있습니다.

   ![SmartScreen 경고 넘기기: ① 추가 정보 → ② 실행](docs/images/smartscreen.png)
3. 첫 실행 안내 또는 새 프로젝트의 **프로젝트 AI**에서 엔진을 선택합니다. 기존 프로젝트와 기본 선택은 Codex입니다. 프로젝트 채팅과 작업 스레드는 같은 엔진을 사용합니다.
   - **Codex**를 고르면 앱에서 설치 상태를 확인하고 ChatGPT에 로그인합니다.
   - **Claude Code**는 별도 설치 후 터미널에서 `claude auth login`으로 로그인하세요. 처음에는 Sonnet으로 실행되고(프로젝트 채팅은 낮은 추론 강도, 작업 스레드는 높은 강도), 프로젝트 설정이나 입력창에서 Opus 5.6 같은 다른 모델로 바꿀 수 있습니다. CLI가 제공하는 경우 사이드바에서 5시간·주간 사용량을 확인할 수 있습니다.
   - **Antigravity CLI**는 별도 설치합니다. 터미널에서 `agy login`으로 로그인한 뒤 유하네스를 다시 시작하세요. `agy acp`를 지원하는 버전이 PATH에 필요합니다. CLI 기본 모델과 권한 설정을 사용하며 Codex 전용 샌드박스와 외부 MCP 설정은 적용되지 않습니다.

### 백업과 다른 PC로 옮기기

설정 › 백업에서 GitHub를 연결하면 하루 한 번(그리고 "지금 백업"을 누를 때) 내 비공개 저장소 `youhaness-backup`에 올립니다. 첨부 파일은 기본으로 빼고 올립니다. 새 PC에서는 처음 안내의 "GitHub에서 불러오기"로 그대로 가져옵니다. 형식은 [docs/BACKUP.md](docs/BACKUP.md)에 있습니다.

### 휴대폰 연결

PC에서 유하네스를 켜 두고 **설정 → 휴대폰**에서 연결하면 밖에서도 작업을 보고 지시와 승인을 보낼 수 있습니다. 내 GitHub 계정에 비공개 신호 저장소가 필요합니다. 모바일 데이터에서는 보통 GitHub를 거치는 **데이터 연결**을 사용합니다. [연결 방법](docs/PHONE.md)

### 하네스 명세

유하네스가 따르는 "프로젝트·스레드 방식"은 [docs/HARNESS.md](docs/HARNESS.md)에 사용자 말로 적어 두었습니다. 동작을 바꿀 때는 이 문서를 먼저 고칩니다.

---

## English

**1.6.0** lets you pick the Claude model in Claude Code projects: Opus 5.6, Fable 5.2, Sonnet or Haiku 5.5, with a reasoning effort. Set defaults in project settings or choose per thread in the message box; if you change nothing it keeps using Sonnet. When the chosen model cannot be used, Sonnet carries on and the chat says so. A thread now has the same status name everywhere (Decision needed, Approval needed, Working, In review, Failed, Done). Failed work appears at the top of the status board with the reason, and **Try again** sends the last instruction once more.

**1.5.2** checks every command in a joined line. Allowing `git status` in a project no longer lets `git status && something` through on its own. If each command is already allowed, nothing is asked; if one is new, a single click allows what is missing. Saved permissions keep working. Pull request comments and thread reports can no longer imitate a message from you.

**1.5.1** is a stability release. If saved conversations cannot be opened, Youhaness leaves the file as it is and says why instead of starting empty. Damaged settings are kept beside a fresh default file. A file locked by another program no longer stops the app, the Changes tab opens with file names that are not plain ASCII, and backups restore even if an attachment was edited after it was sent. A connection branch already gone from GitHub no longer holds up phone connections.

**1.5.0** rebuilds schedules: once, daily, weekday, weekly and monthly rules with a time zone, daylight-saving and month-end handling, a preview of the next three runs, overlap protection and a run history under **Schedules** in the sidebar. It also fixes Claude Code turns that never ended while a background command ran.

**1.4.0** adds a per-project completion inbox with five-second undo, checklist timestamps, thread file search and video controls. On touch screens, tap a message for actions and use Enter for a new line.

Youhaness is a "project chat + task threads" workspace that runs on **Codex, Antigravity CLI or Claude Code** on your PC. You talk to a coordinator in the project chat; it splits the work into task threads that run in parallel. You can steer a thread while it is working, and each thread shows its progress as a checklist.

- **You need**: a Windows 10 or 11 PC and a ChatGPT account with Codex access or access to Antigravity CLI or Claude Code. Phone connection and backup require a GitHub account.
- **Cost**: Youhaness is free (Apache-2.0). AI usage and billing depend on the service you choose.
- **Your data**: Your PC stores chats and files. Requests and attachments go to your chosen AI service. **Youha Labs receives nothing.** Optional backups go to a private repository in your GitHub account. Your PC and phone exchange encrypted data.

### Install

1. Download `Youhaness-setup-<version>.exe` from [Releases](https://github.com/magister1318/youhaides/releases/latest) and run it.
2. The installer is not code-signed, so Windows may show **"Windows protected your PC"**. Click **More info**, then **Run anyway**. You can check the file against the `.sha256` file published with each release.

   ![Getting past SmartScreen: 1 More info, 2 Run anyway](docs/images/smartscreen.png)

   The window appears in your Windows language. This picture is from Korean Windows: ① is **More info**, ② is **Run anyway**.
3. Choose **Project AI** during setup or when creating a project. Project chat and workers share one engine. Existing projects keep Codex, the default.
   - For **Codex**, check installation and sign into ChatGPT in the app.
   - Install **Claude Code** and run `claude auth login`. It starts with Sonnet (low effort in project chat, high effort in workers); choose another model such as Opus 5.6 in project settings or the message box. The sidebar shows five-hour and weekly usage when reported by the CLI.
   - Install **Antigravity CLI** separately, put a version supporting `agy acp` on PATH, run `agy login` in a terminal and restart Youhaness. The CLI uses its own default model and permissions. Codex sandbox and external MCP settings do not apply.

### Backup and moving to another PC

Connect GitHub in Settings › Backup. Youhaness backs up once a day (and when you press "Back up now") to your private repository `youhaness-backup`, without attachments by default. On a new PC, choose "Bring in from GitHub" in the first-run guide. The format is described in [docs/BACKUP.md](docs/BACKUP.md).

### Connect a phone

Keep Youhaness running on your PC and pair from **Settings → Phone** to check work, send instructions and handle approvals from anywhere. Phone connection uses a private signal repository in your GitHub account. On mobile data, the phone usually uses the **Data connection** through GitHub. [Setup guide (Korean)](docs/PHONE.md)

### Harness specification

The project-and-thread behaviour Youhaness follows is written down in plain words in [docs/HARNESS.md](docs/HARNESS.md). When the behaviour changes, that document changes first.

---

## 日本語

**1.6.0** では、Claude Code のプロジェクトで Opus 5.6、Fable 5.2、Sonnet、Haiku 5.5 と推論強度を選べます。プロジェクト設定で既定値を、入力欄でスレッドごとの設定を変えられ、変更しなければこれまでどおり Sonnet で動きます。選んだモデルが使えないときは Sonnet が続けて回答し、会話でお知らせします。スレッドの状態は、どの画面でも同じ名前（決定が必要、承認が必要など）で表示されます。失敗した作業は理由とともにステータスボードの一番上に表示され、**もう一度試す** で最後の指示をもう一度送れます。

**1.5.2** では、つないだコマンドを一つずつ確認します。`git status` を許可しただけで `git status && 別のコマンド` が通ることはありません。すべて許可済みなら確認せず、初めてのコマンドが含まれるときだけ確認し、1回のクリックで残りをまとめて許可できます。保存済みの許可はそのまま使えます。PRのコメントやほかのスレッドの報告が、利用者のメッセージに見せかけることもできなくなりました。

**1.5.1** は安定化版です。保存された会話を開けないときは、空の状態で始めずにファイルを残したまま理由を表示します。設定ファイルが破損した場合は元のファイルを保管し、初期設定で起動します。ほかのプログラムがロックしたファイルを開いてもアプリは止まりません。日本語名の新しいファイルがあっても変更タブが開き、送信後に編集した添付ファイルを含むバックアップも復元できます。GitHubですでに削除された接続用ブランチのためにスマートフォンの接続が止まる問題も修正しました。

**1.5.0** ではスケジュールを作り直しました。1回・毎日・平日・毎週・毎月の規則とタイムゾーンを選べ、夏時間と月末を計算して次の3回を表示します。前回の実行が終わっていなければ次の回を記録して飛ばします。サイドバーの **スケジュール** で実行履歴と確認が必要なものを見られます。バックグラウンドのコマンドがあると Claude Code の作業が終わらない問題も修正しました。

**1.4.0** ではプロジェクトごとの完了一覧と5秒間の取り消し、進捗の更新時刻、スレッド内ファイル検索と動画操作を追加しました。スマホではメッセージをタップして操作を表示し、Enterで改行できます。

ユハネスは、自分の PC の **Codex、Antigravity CLI または Claude Code** で動く「プロジェクトチャット＋作業スレッド」型のワークスペースです。プロジェクトチャットでコーディネーターに話しかけると、仕事を複数の作業スレッドに分けて同時に進めます。作業中のスレッドにもその場で指示を送れ、各スレッドはチェックリストで進み具合を表示します。

- **必要なもの**: Windows 10 または 11 の PC、Codex が使える ChatGPT アカウントまたは Antigravity CLI や Claude Code のアカウント。バックアップやスマートフォン接続には GitHub アカウントが必要です。
- **費用**: ユハネスは無料（Apache-2.0）です。AI の利用枠と料金は選択したサービスの契約に従います。
- **データ**: 会話とファイルは PC に保存され、依頼と添付資料は選択した AI サービスに送信されます。**Youha Labsには何も送られません。** バックアップを有効にすると、ご自身のGitHubの非公開リポジトリに保存されます。スマートフォンを接続すると、PCとスマートフォンの間で暗号化したデータをやり取りします。

### インストール

1. [Releases](https://github.com/magister1318/youhaides/releases/latest) から `Youhaness-setup-<バージョン>.exe` をダウンロードして実行します。
2. コード署名をしていないため、**「Windows によって PC が保護されました」** と表示されることがあります。**詳細情報** を押してから **実行** を押してください。ファイルが正しいかは、各リリースに載せている `.sha256` ファイルで確認できます。

   ![SmartScreen の警告を進める: ① 詳細情報 → ② 実行](docs/images/smartscreen.png)

   画面は Windows の言語で表示されます。この画像は韓国語版 Windows のものです。① が **詳細情報**、② が **実行** です。
3. 初回ガイドまたは新規作成時に **プロジェクトの AI** を選びます。チャットと作業スレッドは同じ AI を使用します。既存のプロジェクトと既定の選択は Codex です。
   - **Codex** はアプリでインストールを確認し、ChatGPT にログインします。
   - **Claude Code** をインストールし、`claude auth login` でログインしてください。最初は Sonnet で実行し（チャットは低、作業スレッドは高）、プロジェクト設定や入力欄で Opus 5.6 などに変更できます。CLI が提供する場合、5 時間と週間の使用量を表示します。
   - **Antigravity CLI** は `agy acp` 対応版を別途インストールして PATH に追加し、ターミナルで `agy login` を実行してからユハネスを再起動してください。CLI の既定モデルと権限が適用されます。Codex のサンドボックスと外部 MCP 設定は適用されません。

### バックアップと別の PC への移行

設定 › バックアップ で GitHub を接続すると、1 日 1 回（と「今すぐバックアップ」を押したとき）、非公開リポジトリ `youhaness-backup` に保存します。添付ファイルは初期設定では含めません。新しい PC では、初回ガイドの「GitHub から取り込む」でそのまま移せます。形式は [docs/BACKUP.md](docs/BACKUP.md) にあります。

### スマートフォンを接続

PCでユハネスを起動し、**設定 → スマートフォン**から接続すると、外出先でも進行状況を確認し、指示や承認を送れます。ご自身のGitHubアカウントに非公開のシグナル用リポジトリが必要です。モバイルデータ通信では、通常はGitHubを経由する**データ接続**を使います。[接続ガイド（韓国語）](docs/PHONE.md)

### ハーネス仕様

ユハネスが従う「プロジェクトとスレッドの動き方」は [docs/HARNESS.md](docs/HARNESS.md) にまとめています。動きを変えるときは、まずこの文書を変えます。

---

## 개발 / Development

Node.js 22+.

```sh
npm install
npm run dev:mock   # mock Codex
npm run dev        # your installed CLI (stop the mock first)
```

The core prints a local URL with a per-launch access token. Open it once: it sets a session cookie and redirects to the clean URL. Scripts can send the token as an `Authorization: Bearer` header.

**상태 / Status**: 1.0 (Windows) · macOS coming · [Apache-2.0](LICENSE) · © 2026 Youha Labs (유하랩스)
