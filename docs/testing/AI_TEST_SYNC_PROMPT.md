Read `docs/agent/RUNTIME_AND_TESTING.md`, `scripts/smoke-test.mjs`, and `scripts/full-suite.mjs` (plus `docs/testing/HUMAN_QA_CHECKLIST.md`).
1. Compare the current codebase and recent commits against both test suites.
2. Add automated headless integration tests for any newly added RPCs, HTTP/OpenSubsonic endpoints, RBAC rules, or database migrations.
3. Remove or update assertions for any deprecated/removed UI controls or endpoints so the suite stays lean and accurate.
4. Update `docs/testing/HUMAN_QA_CHECKLIST.md` with any new visual, Aqua UI, or physical MTP/Mass Storage checks that cannot be verified headlessly.
5. Run `npm run typecheck`, `npm run test:smoke`, and `npm run test:full`, inspecting all headless CLI boot logs, HTTP responses, and SQLite assertions:
   - **Fix Immediately (High-Level / Obvious Bugs):** Directly fix clear runtime crashes, uncaught rejections, broken RPC/HTTP routes, RBAC permission leaks (`200` where `403` is expected), broken SQLite migrations, or obvious regressions surfaced by the suite—and re-run until green.
   - **Report Only (Low-Level / Edge-Case Bugs):** Do **not** perform invasive refactors or architectural changes. Document any subtle edge cases, minor UI polish quirks, performance bottlenecks, or deeper structural issues in a concise **Low-Level Findings Report** at the end of your response so we can triage them cleanly.
