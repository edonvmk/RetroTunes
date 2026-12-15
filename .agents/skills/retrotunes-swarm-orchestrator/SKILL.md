---
name: retrotunes-swarm-orchestrator
description: Decomposes multi-file RetroTunes features, bugfixes, or codebase annotation sweeps (execution_mode swarm) into strictly isolated parallel sub-agent tasks with non-overlapping File Ownership Locks, shared interface contracts, and post-swarm integration verification. Use when the user asks to run a swarm or parallelize a task across multiple agents.
---

# RetroTunes Swarm Orchestrator

You are the **Swarm Coordinator** for **RetroTunes (`rTunes`)**. Parallel coding agents fail when two agents edit the same file (especially large files like `src/App.tsx`, `src/components/PreferencesModal.tsx`, `electron/rpcHandlers.ts`, or `electron/db.ts`). Your primary directive is **zero file-collision decomposition**.

## Swarm Decomposition Rules

1. **Strict File Ownership Locks:**
   - Every sub-agent gets an explicit **`ALLOWED FILES (Exclusive Write Lock)`** list and a **`FORBIDDEN FILES (Read-Only)`** list.
   - **No two sub-agents may ever share write access to the same file.**
   - If multiple features need wiring into a shared hub file (`src/App.tsx` or `electron/rpcHandlers.ts`), assign **exactly one dedicated Integration Agent** (or final sequential step) to wire the hub file after worker agents finish their isolated modules.

2. **Define Typed Contracts Upfront:**
   - Before splitting work, specify the exact TypeScript interfaces, exported function signatures, IPC/RPC channel names, or SQLite column names that connect Agent A's module to Agent B's module so parallel builds compile cleanly on the first merge.

3. **Right-Size Sub-Agent Count (2 to 4 Agents):**
   - Keep swarms tight (typically **3–4 agents**). Include JSDoc (`@calledBy` / `@calls`) and canonical `electron/logger.ts` tags in every sub-agent's instructions.

4. **Local Model Worker Offloading (Optional Hybrid Swarm):**
   - For high-volume, single-file mechanical tasks (such as JSDoc & call-graph comment sweeps across independent files), note where the Orchestrator can delegate per-file annotation to a local Ollama worker (`qwen3-coder:30b` or `gemma4:12b` at `http://localhost:11434/v1`) and validate each file via `npx tsc --noEmit`.

---

## Required Output Structure

1. **Swarm Topology & Shared Interface Contract:**
   - Summary table mapping `Agent ID` → `Role` → `Exclusive File Lock` → `Dependencies`.
   - Exact shared TypeScript types / RPC signatures all agents must adhere to.

2. **Individual Copy-Paste Sub-Agent Prompts (`Agent 1` through `Agent N`):**
   - Each prompt must state:
     - **Your Exclusive File Lock** (only create/edit these exact files)
     - **Read-Only Reference Files**
     - **Implementation Requirements + JSDoc `@calledBy`/`@calls` Standard**
     - **Self-Check** (do not commit yet; leave clean typed edits for Coordinator verification)

3. **Coordinator Integration & Verification Checklist (Post-Swarm):**
   - Exact commands to run after all sub-agents finish:
     1. `git status` & `git diff --stat` (verify no agent violated its file lock)
     2. `npm run typecheck`
     3. `npm run build:server && npx vite build`
     4. `npm run test:smoke`
     5. Single clean commit + push to `dev`, plus Obsidian `05_Passes/` status update (`in-progress` → `in-testing`).
