# Yakitori's Umbrel App Store

![Yakitori's App Store — plug-in tools for your AI agent, self-hosted on Umbrel](assets/hero.png)

Self-hosted apps for people and AI agents on [umbrelOS](https://umbrel.com/).

## Add to Umbrel

1. Open the **App Store** on your Umbrel.
2. Click the **`···`** menu in the top-right corner and choose **Community App Stores**.
3. Paste this repository URL and click **Add**:

```text
https://github.com/Oni-giri/yakitoris-app-store
```

## Included Apps

| App | ID | Category | Port | Arch | Summary |
| --- | --- | --- | --- | --- | --- |
| [Act-CI](https://github.com/Oni-giri/act-ci) | `yakitori-act-ci` | Developer | `8755` | `amd64`, `arm64` | Self-hosted GitHub Actions CI powered by `nektos/act` with isolated DinD, REST API, and MCP server |
| [Aldine](https://github.com/trahloff/Aldine) | `yakitori-aldine` | Files | `8480` (HTTPS) | `amd64`, `arm64` | Collaborative LaTeX editor with git branches, Zotero, a sandboxed TeX Live compiler, and a built-in MCP server |
| [Anki Sync Hub](https://github.com/Oni-giri/anki-sync-hub) | `yakitori-anki-sync-hub` | Automation | `8723` | `amd64`, `arm64` | Private Anki sync service with a browser admin UI, REST API, and scoped MCP server |
| [AnkiBase](https://github.com/Macro002/AnkiBase) | `yakitori-ankibase` | Files | `8796` (HTTPS) | `amd64` | Self-hosted Anki web app with real FSRS/SM-2 study, Quizlet modes, dictionary search, and optional AI reading stories; connects to Anki Sync Hub or AnkiWeb |
| [ARTEX](https://github.com/BaaRai/ARTEX) | `yakitori-artex` | Developer | `8787` | `amd64` | Autonomous multi-agent penetration testing platform with evidence-bound findings |
| [BrowserPier](https://github.com/Oni-giri/browser-pier) | `yakitori-browserpier` | Developer | `7436` (`+7438` WebRTC) | `amd64` | Persistent Chromium browser profiles your AI agents can borrow via CDP, REST, or MCP |
| [Chartbrew](https://github.com/chartbrew/chartbrew) | `yakitori-chartbrew` | Developer | `4018` (HTTPS) | `amd64`, `arm64` | Live dashboards and reports from SQL/NoSQL databases and APIs, with an AI assistant, Data API, and MCP server |
| [ChartDB](https://github.com/chartdb/chartdb) | `yakitori-chartdb` | Developer | `8754` (HTTPS) | `amd64`, `arm64` | Browser-based ER database diagram editor with Smart Query, SQL DDL, and DBML import/export |
| [Conatus](https://github.com/nojusmorkunas/conatus) | `yakitori-conatus` | Files | `4399` (HTTPS) | `amd64`, `arm64` | Self-hosted task manager for projects, recurring work, collaboration, iCal feeds, REST API, and MCP server |
| [DailyHub](https://github.com/baselhusam/daily-hub) | `yakitori-daily-hub` | Files | `8771` | `amd64`, `arm64` | Personal command center for projects, tasks, and daily habits, with a built-in MCP server |
| [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) | `yakitori-deepseek-harness` | AI | `8734` | `amd64`, `arm64` | DeepSeek's open-source agent harness in your browser with local workspace storage |
| [Doop](https://github.com/kgoedecke/doop) | `yakitori-doop` | Files | `4400` | `amd64` | Multiplayer real-time design canvas for humans and AI agents with built-in MCP |
| [EdenText](https://github.com/stffnb/edentext) | `yakitori-edentext` | Files | `8748` (HTTPS) | `amd64`, `arm64` | Local-first browser word processor for `.docx` and `.odt` with optional AI and dictation proxies |
| [GlitchTip](https://gitlab.com/glitchtip/glitchtip-backend) | `yakitori-glitchtip` | Developer | `8476` (HTTPS) | `amd64`, `arm64` | Sentry-compatible error tracking, performance, OTLP logs, and uptime monitoring with a built-in MCP server |
| [GoModel](https://github.com/ENTERPILOT/GoModel) | `yakitori-gomodel` | AI | `8772` (HTTPS) | `amd64`, `arm64` | High-performance Go AI gateway and MCP proxy for 39 providers with response caching, budgets, request logs, and an admin dashboard |
| [HuggingFace Downloader](https://github.com/bodaay/HuggingFaceModelDownloader) | `yakitori-hfdownloader` | AI | `8761` (HTTPS) | `amd64`, `arm64` | Web UI to download Hugging Face models and datasets to your Umbrel or any drive, with resume, GGUF quant picker, and repo analyzer |
| [Infisical](https://github.com/Infisical/infisical) | `yakitori-infisical` | Developer | `8311` (HTTPS) | `amd64`, `arm64` | Self-hosted secrets, internal PKI, KMS, and machine/agent credential vault |
| [It's a Plan](https://github.com/croffasia/itsaplan) | `yakitori-itsaplan` | Files | `8743` (HTTPS) | `amd64`, `arm64` | Self-hosted issue tracker, docs, boards, and workflows for teams and AI agents |
| [Keeper.sh](https://github.com/ridafkih/keeper.sh) | `yakitori-keeper` | Automation | `8792` (HTTPS) | `amd64`, `arm64` | Sync Google, Outlook, iCloud, Fastmail, CalDAV, and ICS calendars into each other, with iCal feeds, a REST API, and MCP for agents |
| [Langfuse](https://github.com/langfuse/langfuse) | `yakitori-langfuse` | AI | `8776` (HTTPS) | `amd64`, `arm64` | Open-source AI engineering platform for LLM/agent tracing (OTel), prompts, datasets, evals, an AI Gateway, and a built-in MCP server |
| [Mailflare](https://github.com/hieunc229/mailflare) | `yakitori-mailflare` | Social | `8794` (HTTPS) | `amd64`, `arm64` | Self-hosted custom-domain email, calendar (CalDAV/CardDAV), Drive, booking, JMAP, and MCP workspace, ready to pair with Cloudflare Email Routing and Sending |
| [Maple Proxy](https://github.com/MaplePrivacyLabs/Maple/tree/master/proxy) | `yakitori-maple-proxy` | AI | `8768` | `amd64`, `arm64` | OpenAI-compatible endpoint for Maple's end-to-end encrypted models, with the Maple key from clients, saved encrypted on the Umbrel, or read from Infisical, and an access token for agents |
| [Maxun](https://github.com/getmaxun/maxun) | `yakitori-maxun` | Developer | `8767` (HTTPS) | `amd64`, `arm64` | No-code and AI web scraping, crawling, and extraction robots with a REST API, SDKs, and MCP server |
| [MCPHub](https://github.com/samanhappy/mcphub) | `yakitori-mcphub` | AI | `8782` (HTTPS) | `amd64`, `arm64` | MCP gateway and dashboard grouping local `npx`/`uvx` and remote MCP servers behind one bearer-key or OAuth-protected endpoint, with a server market and per-key access control |
| [MCPJungle](https://github.com/mcpjungle/MCPJungle) | `yakitori-mcpjungle` | AI | `8781` (HTTPS) | `amd64`, `arm64` | Self-hosted MCP gateway unifying remote HTTP/SSE/OAuth and local `npx`/`uvx` stdio MCP servers behind one endpoint with Tool Groups |
| [mcpspan](https://github.com/mcpspan/mcpspan) | `yakitori-mcpspan` | Developer | `6270` (HTTPS) | `amd64`, `arm64` | Self-hosted analytics for MCP servers: tool calls by client, latency, failures, sessions, releases, alerts, and a read-only MCP server |
| [n8n 3](https://github.com/n8n-io/n8n) | `yakitori-n8n` | Automation | `8779` (HTTPS) | `amd64`, `arm64` | Workflow automation platform (v3) with external JS/Python task runners, Public REST API, and built-in MCP server |
| [Octop](https://github.com/TencentCloud/Octop) | `yakitori-octop` | AI | `8105` | `amd64`, `arm64` | Multi-user, multi-agent AI assistant with web dashboard, IM channels, RAG, and cron |
| [Open Archiver](https://github.com/LogicLabs-OU/OpenArchiver) | `yakitori-open-archiver` | Files | `8784` (HTTPS) | `amd64`, `arm64` | Legally compliant self-hosted email archiving with AES-256 encryption, full-text search, and Apache Tika OCR |
| [OpenPencil](https://github.com/open-pencil/open-pencil) | `yakitori-openpencil` | Developer | `8795` (HTTPS) | `amd64`, `arm64` | Open-source, AI-native Figma-compatible design editor with Cloud workspaces, `.fig` version history, real-time collaboration, and built-in MCP server |
| [OpenTodo](https://github.com/OpenTodoApp/OpenTodo) | `yakitori-opentodo` | Files | `8774` (HTTPS) | `amd64`, `arm64` | Local-first self-hosted task manager with SQLite, CalDAV, REST API, E2EE, and built-in MCP |
| [Oxynote](https://github.com/oxynote/oxynote) | `yakitori-oxynote` | Developer | `8766` (HTTPS) | `amd64`, `arm64` | Engineering wiki with live Prometheus/Loki/SQL charts and logs, reviewable page drafts, and MCP for agents |
| [Registreasy](https://github.com/dellarb/registreasy) | `yakitori-registreasy` | Developer | `8778` (HTTPS) | `amd64`, `arm64` | Lightweight self-hosted Docker/OCI image registry (CNCF Distribution v3) with web inventory, guarded tag deletes, and offline GC |
| [Taskhouse](https://github.com/spro1/taskhouse) | `yakitori-taskhouse` | Developer | `8769` | `amd64`, `arm64` | Lightweight self-hosted issue tracker with sprints, TQL search, workflows, REST API, and built-in MCP server |
| [tirreno](https://github.com/tirrenotechnologies/tirreno) | `yakitori-tirreno` | Developer | `8585` | `amd64`, `arm64` | In-application security: event ingest over an API key, risk scoring, review queue, and audit trail |
| [wuFlow](https://github.com/pwurbs/wuflow) | `yakitori-wuflow` | Developer | `8775` (HTTPS) | `amd64`, `arm64` | Lean, security-first self-hosted issue tracker with Kanban board, backlog, releases, and daily planner |

## Notes

- **`manifestVersion: 2` / `2.0` apps** (`yakitori-act-ci`, `yakitori-aldine`, `yakitori-anki-sync-hub`, `yakitori-ankibase`, `yakitori-browserpier`, `yakitori-chartbrew`, `yakitori-chartdb`, `yakitori-conatus`, `yakitori-daily-hub`, `yakitori-doop`, `yakitori-edentext`, `yakitori-glitchtip`, `yakitori-gomodel`, `yakitori-hfdownloader`, `yakitori-infisical`, `yakitori-itsaplan`, `yakitori-keeper`, `yakitori-langfuse`, `yakitori-mailflare`, `yakitori-maple-proxy`, `yakitori-maxun`, `yakitori-mcphub`, `yakitori-mcpjungle`, `yakitori-mcpspan`, `yakitori-n8n`, `yakitori-open-archiver`, `yakitori-openpencil`, `yakitori-opentodo`, `yakitori-oxynote`, `yakitori-registreasy`, `yakitori-taskhouse`, `yakitori-tirreno`, `yakitori-wuflow`) require **umbrelOS 2.0 or newer**.
- **Image pinning:** Application and infrastructure images are pinned to release tags and `@sha256:...` digests for reproducible installs and updates.
