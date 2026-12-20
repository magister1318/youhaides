# Youhaness backup format and restore

Settings → Backup can save a ZIP, import a ZIP, or use your own private GitHub repository. The default repository is `youhaness-backup`. Youhaness opens or creates it under the connected user's account and checks ownership and visibility before writing. Use a dedicated repository. If more than one PC backs up to it, the latest successful commit is the current restore point, and earlier snapshots are in Git history.

Connecting first tries the GitHub CLI's existing sign-in. The app reads its credential in memory. A desktop build with the public OAuth client ID `YOUHANESS_GITHUB_CLIENT_ID` can also show GitHub's device sign-in. With the client ID left empty, use `gh auth login`. A credential issued by device sign-in is saved to `~/.youhaness/secrets/github.json` with user-only access. Disconnect removes that file and stops the daily job. It leaves the GitHub account and repository under your control.

With daily backup enabled, Youhaness checks at startup and hourly while running. It attempts a backup once a day and skips a commit when the snapshot has the same contents. **Back up now** checks immediately. GitHub writes use the Git Data API, reuse unchanged blobs, and update the default branch without forcing it. A branch change triggers one retry. The PC label defaults to `PC 1` and is editable.

## Layout (format version 2; version 1 still restores)

Version 2 (1.5.0) adds calendar rules, revisions and run history to `routines.json` and run records to thread JSON. Restore checks calendar rules again and caps run history; see [SCHEDULES.md](SCHEDULES.md).

```text
youhaness-backup.json
settings.json
saved-prompts.json
routines.json
projects/
  <projectId>/
    project.json
    decisions.json
    threads/
      <threadId>.json
      <threadId>.jsonl
    memory/
      <topic>.md
    attachments/
      <file>
    outputs/
      <threadId>/<relativePath>
```

- The manifest contains the format and app versions, UTC creation time, PC label, project names and thread counts. Each member has its byte length and Git blob SHA-1. The manifest lists missing or oversized files when file inclusion is enabled.
- Project JSON keeps instructions and settings. A linked folder path is a hint. Thread JSON keeps state and checklists. Each JSONL row is one message, earliest first. Decisions and routine definitions are grouped by their project. Memory files are copied byte for byte.
- Settings exclude credentials, MCP configurations, cached tool responses, and the local GitHub connection. Codex sessions, queued work, Git worktrees, shared folders, and project source trees stay on their original PC.
- Attachments and outputs referenced by messages are optional. The per-file limit is configurable up to 50 MiB. The archive has a 512 MiB uncompressed limit. The ZIP uses the same files as GitHub.
- Chat text, project instructions, memory, and optional files are your content. They can contain sensitive material you entered. Use a private repository and keep exported ZIPs where you want them.

Restore previews the current GitHub commit before import. ZIP import validates the same manifest and contents. Projects already present are skipped and listed, and imports retain their IDs. A folder hint is used when it points to an existing folder on this PC. Otherwise the project displays **Folder needs reconnecting** in project settings. Existing app preferences take precedence on a PC that already set them. The importer checks member paths and contents, stages files locally, and imports the rows in one database transaction.
