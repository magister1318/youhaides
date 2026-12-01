# 유하네스 / Youhaness

유하네스는 내 PC의 Codex에서 실행되는 Claude Projects 스타일의 작업 환경입니다. 프로젝트 채팅에서 코디네이터에게 지시하고, 여러 스레드에서 병렬로 작업할 수 있습니다. 앱 데이터는 모두 내 PC에 저장되며 유하랩스로 전송되지 않습니다.

Windows 10 또는 11과 Codex를 사용할 수 있는 ChatGPT 요금제가 필요합니다. 개발에는 Node.js 22 이상이 필요합니다.

**상태** Stage 0, 아직 출시되지 않았습니다. [하네스 안내](docs/HARNESS.md)

## English

Youhaness is a Claude Projects-style harness for Codex on your own PC. It provides project chat, a coordinator, and parallel threads. Your app data stays on your PC and is never sent to Youha Labs.

Requires Windows 10 or 11 and a ChatGPT plan with Codex. Development requires Node.js 22 or later.

**Status** Stage 0, not released yet. [Harness guide](docs/HARNESS.md)

## 개발 / Development

```sh
npm install
npm run dev:mock
# Stop the mock first to use your installed Codex.
npm run dev
```

브라우저에서 [로컬 UI](http://localhost:5173)를 여세요. Open the local UI in your browser.

[Apache-2.0](LICENSE)
