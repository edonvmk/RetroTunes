# AI Test-Sync & Headless Debug Prompt

Use this prompt whenever landing a feature pass, bugfix, or refactor in RetroTunes:

> Review the diff on the current branch (`dev`) and synchronize all automated and human test artifacts:
> 1. **Keep Tests in Sync:**
>    - Update `scripts/smoke-test.mjs` (`npm run test:smoke`) for fast pass-gate assertions on new RPCs, RBAC rules, or DB migrations.
>    - Update `scripts/full-suite.mjs` (`npm run test:full`) for multi-mode CLI boot, indexing, streaming, OpenSubsonic, and security audits.
>    - Update `docs/testing/HUMAN_QA_CHECKLIST.md` for any new visual, Aqua UI, or physical hardware workflows.
> 2. **Run Headless Verification:**
>    - Execute `npm run typecheck`, `npm run build:server`, `npx vite build`, `npm run test:smoke`, and `npm run test:full`.
>    - Inspect CLI stdout/stderr logs for `uncaughtException`, `unhandledRejection`, SQLite lock errors, or RBAC leaks.
> 3. **Triage & Fix:**
>    - **Directly fix** high-level, obvious, or blocking bugs (crashes, broken IPC/RPCs, stale closures, RBAC 403/401 gaps, build failures).
>    - **Report** low-level or non-blocking edge cases in `docs/testing/BUG_LOG.md` under `[LOW]` without invasive refactors.
