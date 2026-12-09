# Testing

Rules for writing and reviewing tests in this repo. Short and enforceable; if a rule can't be checked in review, it doesn't belong here.

## The one rubric

A test is useful iff it **fails when user-relevant behavior regresses**. "It exercises the code" is not the bar. Every rule below follows from that.

## Hard rules

- **Never guard an assertion with `if (el)` / `if (present)`.** Every assertion must fail loudly when the element, value, or state is missing. An `if` without an `else` that contains the assertion means the test passes vacuously. Find the element with a non-null assertion or an explicit `expect(el).toBeTruthy()` _before_ interacting, and let it throw if absent.
- **Stub the boundary the component actually uses.** When mounting Vue components, stub child components with the same props/slot contract they really consume. Example: `BaseWizardPage` renders content via its `#content` slot; a `<div><slot/></div>` stub renders nothing and silently neuters every interaction assertion. `ButtonsComponent` takes its buttons via props, not slots.
- **Assert behavior, not bookkeeping.** No `expect(mockFn).toHaveBeenCalledWith(x)` as a test's core assertion when `x` is a value the test itself supplied. No asserting on log strings as the only oracle. Check state, output, emitted events with payloads, or persisted effects.
- **Never restate source literals.** `expect(State.Login).toBe("Login")` fails only when the author edits both sides. Delete it.
- **Deletion and backup paths get real assertions.** Delete payloads, error-type contracts, retry/rate-limit behavior, progress counters. Never enshrine observed buggy behavior — flag it and fix it instead.
- **Prefer real boundaries over mocks:** real SQLite (better-sqlite3) and real temp dirs for storage, real AST/fixture parsing for X API payloads (`testdata/` captures), `account_x`-style fixture-driven integration tests for the X pipeline. Mock at process/network/Electron boundaries, never the module under test.
- **Shared stubs live in `test_util.ts`** (renderer) or `__tests__/fixtures/` (main process). Do not copy-paste `createMock*ViewModel` factories into individual test files.
- **One assertion style, one job.** A test's name should state the behavior; if you can't name it, it isn't pinning anything.

## Verification bar

Before merging a new or rewritten test, **break the source once** and watch the test fail (one mutation is enough), then revert. A test that stays green under a real mutation is decoration.

## Locating things

- Tests live next to source (`*.test.ts`) or in `__tests__/`.
- Test data: `testdata/` (X captures, migration fixtures) — never hand-invent API payloads when a capture exists.
- Run: `npm test` (or `npx vitest run <path>`). The suite also type-checks tests (`tsconfig.test.json`).
- Coverage is configured (`v8`) but not enforced in CI; don't rely on the number, rely on the rubric.

## When deleting tests

Deleting a test is legitimate when it restates source, asserts only mock plumbing, or can never fail. It is NOT legitimate to delete a failing test to go green. If a test fails and you don't understand why, that's a bug report, not cleanup.
