# 유하네스 / Youhaness

유하네스는 내 PC의 Codex에서 실행되는 Claude Projects 스타일의 작업 환경입니다. 프로젝트 채팅에서 코디네이터에게 지시하고, 여러 스레드에서 병렬로 작업할 수 있습니다. 앱 데이터는 내 PC에 저장됩니다. 원하면 내 비공개 GitHub 저장소로 [백업 및 복원](docs/BACKUP.md)할 수 있습니다. 유하랩스에는 전송되지 않습니다.

Windows 10 또는 11과 Codex를 사용할 수 있는 ChatGPT 요금제가 필요합니다. 개발에는 Node.js 22 이상이 필요합니다.

**상태** Stage 1, 0.2.0 출시 준비 중입니다. [하네스 안내](docs/HARNESS.md)

## English

Youhaness is a Claude Projects-style harness for Codex on your own PC. It provides project chat, a coordinator, and parallel threads. Your app data stays on your PC. You can [back it up and restore it](docs/BACKUP.md) using your own private GitHub repository. Youha Labs receives none of it.

Requires Windows 10 or 11 and a ChatGPT plan with Codex. Development requires Node.js 22 or later.

**Status** Stage 1, preparing the 0.2.0 release. [Harness guide](docs/HARNESS.md)

## 개발 / Development

```sh
npm install
npm run dev:mock
# Stop the mock first to use your installed Codex.
npm run dev
```

브라우저에서 core가 출력한 주소를 여세요. 접속하면 세션 쿠키가 설정되고 주소에서 토큰이 지워집니다.

Open the URL printed by the core. It sets a session cookie and redirects to the clean URL. If you set `YOUHANESS_TOKEN` yourself, open `http://127.0.0.1:5173/` with that token in the `token` query, or send it as an Authorization bearer value for scripts. Use a new random 32-byte base64url value for each launch.

[Apache-2.0](LICENSE)
