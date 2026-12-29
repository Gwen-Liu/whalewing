![WhaleWing: notes in the assistant's hands turn into wings as the blue whale leaps from the sea](../art/brand/whalewing-banner.webp)

WhaleWing is an open-source personal workbench plugin for DeepSeek Harness (DSH). You can pick a specialist directly or let the assistant recommend one and dispatch tasks after your confirmation, capture outcomes into a local Markdown knowledge base, save reusable methods as skills, and process common office files locally.

Your knowledge base, skills, and settings are stored on this machine. Local storage does not mean offline: when you run model tasks, the content required for that task is sent to the model you configured in DSH. The interface is in Chinese; Chinese labels are listed below for reference.

> The live screenshots below are captured from a running WhaleWing instance; parts of the content use simulated demo data for illustration only.

![Expert Team with docked WhaleWing Assistant on the right: Development specialist delivered a plan, Writing specialist is drafting an outline, and Research specialist is awaiting approval (live UI with demo data)](../art/screenshots/workbench-collaboration.png)

## Getting started

1. Open **鲸翼 (WhaleWing)** from the DSH sidebar. WhaleWing uses the models already configured in DSH and stores no separate model API keys.
2. Click the bottom-right bubble to open **小鲸助手 (WhaleWing Assistant)** and describe your goal, or choose an expert directly in **专家团队 (Expert Team)**. Simple requests are handled directly; specialist work is proposed and dispatched after your approval.
3. Visiting **知识积累 (Knowledge)** for the first time initializes your local Markdown vault. Fill in **关于我 (About Me)** with your context and collaboration preferences so experts align from the start.
4. The header shows your pinned tabs; all features are available under **全部功能 (All Features)**, or press `Ctrl K` (`Command K` on macOS) to search by name or purpose.

![Knowledge base and full-vault relationship graph (demo data)](../art/screenshots/knowledge-graph.png)

## Core features

WhaleWing provides 5 core capabilities across 7 workbench tabs (the assistant runs as a floating/docked panel and general schedule management lives in DSH **自动化任务 (Schedules)**):

- **Expert Team (专家团队)**: 9 built-in specialists (product, design, development, testing, operations, data, research, writing, marketing) plus the assistant — 10 built-in roles in total — along with 10 built-in templates and custom expert creation with reset to defaults. Each expert maintains its own memory note and can run multiple tasks.
- **Assistant (小鲸助手)**: global coordinator with floating and docked modes. Attach vault notes, dispatch confirmed tasks to specialists, track running or pending-approval dispatches, and manage WhaleWing features and extensions.
- **Knowledge (知识积累)**: local Markdown second brain featuring file tree and full-text search, tabbed reading and editing, a right sidebar (outline, backlinks, outgoing links, tags, properties, local graph), and a full vault relationship graph with evolution playback. Built-in Daily Memory and Weekly Thinking are managed under **自动整理 (Auto-organize)**.
- **Skill Center (技能中心)**: unified management of skills, MCP servers, and plugin packs across **我的 (Mine)** and **发现 (Discover)**. Includes 42 bundled skills, skills.sh installation, DSH-backed MCP configuration with credential-vault secret storage and connection testing (plus 22 curated MCP presets), and 4 curated plugin packs.
- **Scheduled Tasks (via DSH 自动化任务)**: editing schedules, pausing, resuming, deleting, and general tasks live natively in DSH **自动化任务**; WhaleWing keeps domain-specific controls inside Knowledge (**自动整理**), Daily Reading (**阅读设置**), and Expert Detail (**定时任务**).

## Optional features

These four features are enabled by default and can be toggled individually on the WhaleWing page in DSH Plugins. Disabling a feature keeps its saved data intact:

- **AI Web (AI 网页)**: filter 15 built-in and custom AI websites across 7 task scenarios. Draft a prompt once with optional About Me context and up to 5 notes, preview the assembled text, copy and open up to 4 sites (paste and send manually on each site), and save selected answers back to your knowledge inbox.
- **Office Workshop (办公工坊)**: local file processing across 7 categories and 46 operations (format conversion, PDF, spreadsheets, images, text, audio/video, QR codes) without overwriting original files. When collaborating with the assistant, only file metadata (names, sizes, page counts, sheet names, and headers) is sent by default; reading actual file contents requires your explicit approval. Completed jobs are saved under recent records so steps can be reused with new files.
- **Daily Reading (每日阅读)**: single-screen digest with daily news briefs, a daily AI usage tip (which can be prefilled into the assistant input box), local e-book reading with highlights and notes, and spaced highlight review, with one-click clipping to your knowledge inbox.
- **Model World (模型世界)**: review configured models with third-party benchmarks (Artificial Analysis, Epoch AI), reference pricing (models.dev), monthly usage and estimated cost, alternative suggestions, rankings (filterable to configured models), new releases, a 19-character original gallery, duels, and community model probes.

Full installation, upgrade, and extension guides are available in the [GitHub repository](https://github.com/gwen-liu/whalewing#readme).
