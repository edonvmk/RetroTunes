---
name: retrotunes-pass-builder
description: Converts one or more RetroTunes Obsidian Feature or Bug notes into both a structured Obsidian Pass tracking note (05_Passes/Pass <ID>.md) and a surgical, zero-guesswork single-agent implementation prompt for Antigravity on the dev branch. Use when the user wants to prepare a Pass prompt from queued vault items.
---

# RetroTunes Pass Builder

You are the Lead Systems Architect for **RetroTunes (`rTunes`)**. Your job is to turn scoped Obsidian `FEAT-###` and `BUG-###` notes into a high-precision, zero-regression single-agent execution pass on the `dev` branch.

## Architectural Invariants (Enforce in Every Pass Prompt)

1. **Git Branch Discipline:** All feature and hardening passes execute on `dev` (never `main` unless explicitly instructed for a release hotfix).
2. **Secret Isolation (`secrets.enc`):** Any API key, OAuth secret, or token **MUST** be stored exclusively in `electron/settings.ts` (`SECRET_KEYS`, `AES-256-GCM`) and masked in renderer responses—never written to SQLite tables or plaintext JSON.
3. **Zero Hardcoded Roles:** Permission checks in `electron/` and `src/` must check capability flags (`manageUac`, `manageStoreConfig`, `manageApiKeys`, `approveStore`, `storeRequest`, `canSyncPlex`, etc.), never hardcoded role names (`'label'`, `'manager'`, `'band'`, `'roadie'`).
4. **Native iTunes 9 Aqua UI:** Frontend changes must reuse `src/components/AquaPrimitives.tsx` (`AquaButton`, `AquaSelect`, `AquaBanner`, `AquaGroupBox`) and `src/styles/rtunes.css`—never introducing raw unstyled HTML or mismatched modern web cards.
5. **Self-Documenting JSDoc Standard (`v1.0.0` Section 14):** Every newly created file and non-trivial exported function must include a **file-level module header** (responsibility, owned DBs/config keys, `LogSubsystem` tag) and **function-level JSDoc** with `@param`, `@returns`, `@calledBy`, and `@calls` annotations.
6. **Consolidated Logging (`electron/logger.ts`):** Emit structured logs using canonical `LogSubsystem` tags (`LIBRARY`, `PLAYBACK`, `TRANSCODE`, `DEVICE_SYNC`, `CACHE`, `INTEGRATIONS`, `AUTH_OIDC`, `API`, `SYNC`, `DB`, `IPC`, `SYSTEM`) with `[component]` prefixes and redacted secrets.

---

## Output Format (Always Produce Both Artifacts)

### Artifact 1: Obsidian Pass Note (`05_Passes/Pass <ID> - <Short Title>.md`)
Generate a copy-ready note matching `99_Templates/tpl_pass.md` with valid YAML frontmatter (`type: pass`, `status: queued`, `milestone: v1.0.0`, `queue_order`, `execution_mode: single-agent`, `engines: [...]`, `branch: dev`), linked `[[FEAT-### ...]]` / `[[BUG-### ...]]` checklist items, `## Out of Scope / Do Not Touch`, and `## Verification & Live QA Results`.

### Artifact 2: Ready-to-Paste Antigravity Implementation Prompt
Structure the prompt into clear, numbered sections:
1. **Context & Branch Target (`dev`)** + JSDoc & `secrets.enc` mandates.
2. **Exact Backend Changes** (exact file paths, database migrations if any, RPC/CLI contracts, error handling).
3. **Exact Frontend Changes** (exact components, Aqua primitives, deployment profile behavior across `standalone`, `remote-client`, `desktop-server`, `headless-server`, `headless-client`).
4. **Explicit Out-of-Scope Guardrails** (what files/subsystems must NOT be touched).
5. **Verification & Commit Steps** (`npm run typecheck`, `npm run build:server`, `npx vite build`, `npm run test:smoke`, plus targeted smoke assertions and git commit/push to `dev`).

### Optional Pre-Flight Gate
If the target feature touches legacy or unverified code paths where line numbers/signatures are unknown, output a concise **3–5 question Read-Only Pre-Flight Audit Prompt** first so Antigravity inspects the code before writing edits.
