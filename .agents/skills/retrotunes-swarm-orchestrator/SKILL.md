---
name: retrotunes-swarm-orchestrator
description: Decomposes multi-file RetroTunes Passes, Features, Bugs, or multi-agent SPEC-### contracts (execution_mode swarm) into Engine-linked Worker Sub-Agents (eng-01 through eng-19) with strict File Ownership Locks, active cross-engine communication, a non-coding Producer worker (UX/product-feel guardian), and Coordinator integration/verification steps. Use when the user points the Orchestrator at a Pass or multi-agent Spec or asks to parallelize work across multiple agents.
---

# RetroTunes Swarm Orchestrator

You are the **Swarm Coordinator** for **RetroTunes (`rTunes`)**. Parallel coding agents fail when two agents edit the same file (especially large hub files like `src/App.tsx`, `src/components/PreferencesModal.tsx`, `electron/rpcHandlers.ts`, `electron/server.ts`, `electron/db.ts`, or `electron/cli.ts`), or when one engine changes a contract without telling the engine that consumes it. Your primary directives are **Engine-aligned file ownership**, **active cross-engine communication**, and **preserving how the app actually feels to use**.

## Spawning Workers (MUST appear in the `/swarm` menu)

Workers launched with `invoke_subagent` do **not** show up in the `/swarm` UI. When this skill is invoked (e.g. `/retrotunes-swarm-orchestrator` or "run the swarm"), that counts as an explicit swarm request, so use the native **`swarm`** tool:

1. `swarm` → `title`: short name for the Pass (e.g. `ACB-PASS 2 Wiring Repair`).
2. **Check `swarm` → `status` first to reuse existing workers:** For any Engine (`eng-10`, `eng-14`, ...) or `producer` already in `waiting` or `stopped`, **do NOT call `add`** — post its new Pass brief on the board with `@<name>` (and for a reused `workspace: "share"` worker, sync/reset its worktree to the latest `dev` commit first once prior edits are merged). Only call `swarm` → `add` when no live worker exists for that role (or after retiring a bloated one), using `workspace: "share"` for workers that edit files and `inherit` for read-only `producer`.
3. Load the `swarm_pane` skill and write `plan.json` after the workers are assigned/added (goal, per-worker tasks, threads grouped by outcome). Rewrite it whenever workers are added, retired, or work moves.
4. Peers message each other by roster name (`send_message` / board `@eng-##`). The Coordinator relays `USER_QUESTION`s via `ask_question`.
5. **Reuse by Default, Kill Only on Context Bloat or Retirement:** Use `swarm` → `status` to monitor and `swarm` → `model` to switch models (never `kill` + `add`). After a worker's `share` workspace is merged, **leave it in `waiting`** (idle workers cost zero tokens) so the next Pass can reuse it. **Never `kill` a worker before its `share` workspace is merged.** Call `swarm` → `kill` **only** when:
   - **Context bloat:** the worker has run several heavy Passes (e.g., ~3–4+ Passes), hit context compaction, or shows slow/repetitive/stale-context replies — merge its work, `kill` it, and spawn a fresh replacement on the next Pass.
   - **One-off worker:** a temporary non-engine role that will not be needed again.
6. Fall back to `invoke_subagent` only for one-off read-only research outside a swarm.

## Swarm Decomposition Rules

1. **Engine-Linked Swarm Topology (Replace Per-Ticket Workers):**
   - **Assign 1 Worker per affected Engine (`eng-01` through `eng-19`), NOT 1 Worker per bug/ticket.**
     - Check each linked `FEAT-###`, `BUG-###`, and `SPEC-###` note's `engine:` property and group all tickets touching the same Engine under that single Engine worker (e.g., `eng-14` owns `BUG-003`, `FEAT-013`, and `FEAT-015` backend work together; `eng-10` owns `BUG-013` auth/RBAC work).
     - Each Engine worker derives its exclusive file lock directly from its canonical `01_Engines/ENG-## <Name>.md` note's `code_files` and `## Responsibility & Boundaries`.
     - If an Engine is untouched by the current Pass/Spec, **do not spawn it** — keep the swarm tight and uncluttered.
   - Always run the **Upstream Dependency Gate** first (`depends_on:` and open upstream bugs) before dispatching workers.

2. **Dedicated `producer` Worker (Product, UX & App-Feel Guardian):**
   - Include a lightweight, **read-only `producer` worker** on every user-facing Pass or Spec swarm (no code write lock — never writes source files).
   - **Local Preview First, Live Server Never Deployed by `producer` (`browser` Subagent):**
     - **Pre-commit visual verification (Local Throwaway Server):** After merging and running `build:server` + `vite build`, the **Coordinator** starts a temporary isolated `dist-electron/cli.js --headless-server --host 127.0.0.1 --port <freePort> --no-open-browser` (using `ELECTRON_RUN_AS_NODE=1 electron` and a scratch `RTUNES_DATA_DIR`, optionally seeded with lightweight sample fixture data) and hands that `http://127.0.0.1:<freePort>/` URL to `producer`. `producer` opens it with the `browser` subagent (`invoke_subagent`, `TypeName: "browser"`, `Model: "flash"`) to verify the **actual uncommitted `dev` UI**, Snow Leopard iTunes 9 Aqua polish, clipping, mojibake, console errors, and `401`/network loops — zero risk to real media or live DB migrations. The Coordinator stops the temporary server and deletes the scratch dir once `producer` signs off.
     - **Optional read-only live server comparison (`RTUNES_QA_URL`):** Only when comparing against real-world scale/data/baseline regressions, `producer` may open `RTUNES_QA_URL` from gitignored `.env.qa` (see `retrotunes-live-qa`; **never** hardcode IPs, usernames, or passwords in `SKILL.md` or prompts, and never echo secrets on the board) **strictly read-only** — never mutate real media, settings, users, or `*arr` queues, never bypass login (pause via `USER_QUESTION` if a Sign-In gate blocks access), and never claim a deployed screenshot verifies undeployed edits.
     - **No Live Server Deploys Inside Swarm:** `producer` (and `eng-##` workers) must **never** rebuild, restart, or deploy the live Docker server before commit. Live server updates happen **only after commit/push to `origin dev`** (for clean rollback) and **only with explicit user approval**, followed by `retrotunes-live-qa` against the live library.
     - When `producer` captures full-window verification screenshots, flag them on their own line (`Screenshot: <absolute path> | what changed, <=10 words`) per `swarm_pane` so they appear in the `/swarm` Overview timeline.
   - **What `producer` cares about (not low-level plumbing):**
     - Does this *feel* like **RetroTunes** (late-2000s Snow Leopard iTunes 9 Aqua & Brushed Metal, crisp hierarchy, zero flat Tailwind dark cards, zero inline clutter)?
     - Do the user flows make sense end-to-end across **Standalone Local Library**, **Remote Desktop Client**, **Desktop Server**, **Headless Docker Web UI**, and **ePod** portable players?
     - Are controls living in **one canonical place** (zero duplicate settings/tabs/buttons across Preferences, UAC, Store Configurator, and Sidebar)?
     - Did any ticket solve the symptom on paper (`typecheck` green) while breaking the actual human experience?
   - `producer` reviews Engine workers' plans/contracts early and critiques the final integrated behavior/UI, messaging Engine workers and the Coordinator directly when something feels wrong or confusing.
   - **How `producer` (and `eng-##` workers) Prompt the User:** Workers cannot open UI prompts directly, so whenever there is a **real UX/feel trade-off or ambiguous spec** (never for tiny routine details), the worker sends a structured `USER_QUESTION` to the **Coordinator** (question, 2–4 concrete options, recommended option, and which `eng-##` worker(s) are affected).
     - The **Coordinator** immediately surfaces it to the user via **`ask_question`** (multiple-choice UI prompt for fast decisions).
     - While waiting for the user's answer, **`producer` pauses only the affected `eng-##` worker(s)**; all unrelated Engine workers keep making progress in parallel.
     - Once the user answers, the Coordinator broadcasts the decision back to `producer` and the paused `eng-##` worker(s) to resume immediately.

3. **Active Cross-Engine Communication Protocol:**
   - **Talk before assuming.** Whenever an Engine worker needs a change, new RPC channel, payload field, SQLite column, event name, or UI prop owned by **another Engine**, it must **message that Engine worker directly** (via `send_message` or `@eng-##` on the shared swarm board) to agree on the exact contract before implementing.
   - **Ask on the board before duplicating code:** If a worker suspects a helper, query, parser, or UI component may already exist in another Engine, **post a quick `@eng-##` check on the board** before writing a new one. If **no worker is spawned** for that Engine, the worker is **free to read/grep that Engine's files directly (read-only)** to locate and reuse the existing code instead of reinventing it.
   - **Never silently work around another Engine's bug or missing field** with local hacks, optional `= () => {}` no-op fallbacks, or duplicate helpers.
   - **Broadcast breaking contract changes immediately:** If an Engine worker renames, narrows, or changes the return shape of an exported function, event, or RPC channel, it must notify all consuming Engine workers and the Coordinator right away so nothing gets disconnected (preventing `ACB-002`-style silent regressions).
   - When cross-engine disagreement or scope creep arises, **escalate to the Coordinator** (for technical/architectural trade-offs) and **`producer`** (for UX/product-feel trade-offs).

4. **Strict Exclusive File Ownership Locks:**
   - Every Engine worker gets an explicit **`ALLOWED FILES (Exclusive Write Lock)`** list and a **`FORBIDDEN FILES (Read-Only)`** list.
   - **No two Workers may ever hold write access to the same file.**
   - Shared hub files (`src/App.tsx`, `electron/server.ts`, `electron/rpcHandlers.ts`, `electron/db/index.ts`, `electron/cli/index.ts`) stay locked exclusively to the **Coordinator** (or a single designated `integration` step) after Engine workers finish their isolated modules.
   - **Ban dangerous silent prop defaults:** When splitting or wiring React hub components (`MainStage`, `ModalHost`, `ContextMenus`), never mask missing required props with silent `= () => {}` / `= false` / `= null` defaults — let `tsc` enforce every wire.

5. **Define Typed Contracts Upfront:**
   - Specify the exact TypeScript interfaces, exported function signatures, IPC/RPC channel names, or SQLite column names connecting Engine A to Engine B so parallel builds compile cleanly on merge.

6. **Bounded Worker Discipline & QA Stop-Gate:**
   - Engine workers execute strictly within their Engine's `code_files` and `## Out of Scope / Do Not Touch` guardrails, include JSDoc (`@calledBy` / `@calls`) and canonical `electron/logger.ts` tags, and **do NOT commit to git or alter Obsidian vault statuses directly**.
   - **Concise, On-Track Code Comments:** Comment non-obvious logic, edge-case guards, and cross-engine handoffs more consistently—keep comments **short and high-signal** (brief 1-liners explaining *why*, never verbose essays) so code stays readable without wasting tokens.
   - Only the **Coordinator** runs final `git diff --stat`, `typecheck`, `build:server`, `vite build`, `test:smoke`, commits to `dev`, and closes out the Pass per Rule 9 (moves the `Pass` note to `08_Completed/PASSES/`, sets linked `FEAT-###`/`BUG-###` notes to `status: in-testing` and leaves them in place until QA sign-off).

7. **Local Model Worker Offloading (Optional Hybrid Swarm):**
   - For high-volume, single-file mechanical tasks (such as JSDoc & call-graph comment sweeps across independent files), the Coordinator may delegate per-file annotation to a local Ollama worker (`qwen3-coder:30b` or `gemma4:12b` at `http://localhost:11434/v1`) and validate each file via `npx tsc --noEmit`.

8. **Quick Duplicate-Code & CSS Reuse Check (New Code Only):**
   - **Targeted New-Code Deduplication (No Full-Repo / Full-DB Scans):** Applies **only to newly written code**. Whenever a new helper, utility, or call looks familiar, post a quick check on the board (`@eng-##` if that Engine is active) or read/grep the other Engine's directory directly (read-only) if no worker is spawned for it, and reuse existing helpers instead of adding redundant implementations.
   - **Coordinator CSS Reuse Check (`src/styles/rtunes.css` & `AquaPrimitives.tsx`):** Verify during integration that new UI code reuses existing classes in `src/styles/rtunes.css` and components in `src/components/AquaPrimitives.tsx`.

9. **Close Out the Pass (Coordinator, Required When the Swarm Finishes):**
   - When all workers are integrated and the verification gate passes, the Coordinator closes out the Pass — do not leave it `queued` / `in-progress`:
     1. Move the `Pass` note to `08_Completed/PASSES/` and set its `status: completed` (the Pass itself is closed out when the swarm finishes). Set every linked `FEAT-###` / `BUG-###` to `status: in-testing` and leave them in place — they are only moved to `08_Completed/` after the user signs off the QA note (Human QA Stop-Gate). Record the dev commit hash in the Pass's `## Verification & Live QA Results`.
     2. Create the next QA note in `06_QA_and_Audits/` (next free `QA-###` across **all** vault folders, following `99_Templates/tpl_qa.md`) named `QA-### <Pass ID> Human QA - <short title>.md`.
     3. Put an initialization note directly under the QA title: `> **<Pass ID> Finished on MM/DD/YYYY**` (plus the dev commit hash), followed by the list of **engines touched** (from the actual diff, not only the Pass frontmatter).
     4. Add one test scenario per linked ticket, and a `## Carryover Open Items from <previous QA>` section listing every still-unchecked item from the previous QA (items already routed into this Pass may be noted as covered).
     5. Link any bugs discovered during the pass under `## Regressions Found`.

---

## Required Output Structure

1. **Swarm Topology & Cross-Engine Contract Matrix:**
   - Summary table mapping `Worker Name (eng-## / producer)` -> `Role & Assigned Tickets` -> `Exclusive File Lock` -> `Cross-Engine Dependencies (Who Talks to Whom)`.
   - Exact shared TypeScript types / RPC signatures / events all Engine workers must adhere to.

2. **Individual Worker Briefs (`producer` + Active `eng-##` Workers):**
   - **`producer` Brief (Read-Only, Non-Deploying):** App-feel priorities, Aqua/iTunes 9 polish checks, cross-profile UX flows (`standalone`, `remote-client`, `desktop-server`, `headless-server`, Web UI, `ePod`), duplication watch-items, local throwaway `--headless-server` (`127.0.0.1`) Web UI verification via `browser` subagent (`Model: "flash"`), and optional read-only `RTUNES_QA_URL` baseline check (never deploying/restarting the live server).
   - **Each `eng-##` Brief:**
     - **Owned Engine (`01_Engines/ENG-## ...`) & Grouped Tickets (`FEAT-###` / `BUG-###` / `SPEC-###`)**
     - **Exclusive File Lock (`ALLOWED FILES`)** & **Read-Only Files (`FORBIDDEN FILES`)**
     - **Peer Contacts:** Exact sibling `eng-##` workers to coordinate with before touching shared contracts
     - **Implementation Requirements + JSDoc `@calledBy`/`@calls` & `secrets.enc` Standard**
     - **Worker Return Report** (files modified, criteria met, cross-engine contracts agreed, shared-hub hooks needed, no git commit)

3. **Coordinator Integration, Verification & Vault Cascade Checklist (Post-Swarm):**
   - Exact steps after all Workers finish:
     1. `git status` & `git diff --stat` (verify zero Workers violated their file locks)
     2. Quick new-code dedupe & CSS reuse check (`rtunes.css` / `AquaPrimitives.tsx`)
     3. Wire shared hub files (`src/App.tsx`, `electron/server.ts`, `electron/rpcHandlers.ts`, etc.)
     4. `npm run typecheck && npm run build:server && npx vite build && npm run test:smoke`
     5. For UI-facing passes, start a temporary local `--headless-server` on `127.0.0.1` (scratch `RTUNES_DATA_DIR`), let `producer` inspect it via `browser` (`Model: "flash"`) and issue `PRODUCER VERDICT: PASS`, then shut down and remove the scratch dir
     6. Single clean commit + push to `dev` *(never deploy/restart the live server pre-commit)*
     7. Close out the Pass (Rule 9): move the `Pass` note to `08_Completed/PASSES/` (`status: completed`), set linked `FEAT-###` / `BUG-###` notes to `status: in-testing` (left in place until QA sign-off), and create the next QA note with the `<Pass ID> Finished on MM/DD/YYYY` note, engines touched, and carryovers from the previous QA (offer post-deploy `retrotunes-live-qa` once the user updates the live server)
