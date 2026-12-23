# PLAN: folded callouts and export cleanup (batch-export)

> Branch: `fix/inline-fences-and-export-cleanup` (from `main`) · Date: 2026-12-23 · Status: Planned. Nothing is implemented or tested yet.
>
> The finished QA audit plan is preserved in git history.

## Summary

| # | Problem | Severity | Evidence |
|---|---|---|---|
| 1 | After a line such as ` ```code``` `, folded callouts can stay folded in the PDF | Medium: missing content | Reproduced (text step only) |
| 2 | A failed start leaves a print container and a temp folder behind | Low | Code reading |
| 3 | A failed E2E run is not retried | Low: CI only | Run history |

## Findings

### 1. `unfoldCallouts` reads inline code as an opening fence (`src/render/preprocess.ts:8`, `:20-39`)

**Exists:** yes. `> [!note]- X` alone becomes `> [!note] X`. With ` ```code``` ` on the line above, it is left unchanged.

**Cause:** `FENCE` checks only the start of the line. In CommonMark the info string of a backtick fence cannot contain a backtick, so this line is a paragraph with inline code, and Obsidian renders it that way. Tilde fences have no such rule. Native TikZ already handles this in `src/shared/scan.ts`.

**Effect:** callout headers are skipped until the next bare fence line, or to the end of the note if there is none. A real code block further down then has its opening line ignored and its closing line taken as the end.

**Still to confirm:** whether the callout's body is really missing from the PDF. `AGENTS.md` notes that Obsidian's print CSS opens callouts, which may hide this bug in practice. Export one note by hand before choosing the release-note wording. The parser is wrong either way.

### 2. Setup runs outside the `try` (`src/exporter.ts:91-107`)

**Exists:** yes, from reading. The component, the print container and the scratch folder are created at lines 91-98, `mkdir` for the output folder runs at line 99, and the `try` starts at line 107.

**Cause:** the cleanup is in a `finally` that is not active yet. `mkdtemp` can fail when the temp folder is full or read-only. `mkdir` fails when the output path is not writable, or when part of it is a file.

**Effect:**

- An empty `div.print` stays in the page until Obsidian restarts. Obsidian's print CSS shows every `.print` child of the body, so later exports, including Obsidian's own, may contain an extra blank area or page.
- An empty `batch-export-*` folder stays in the temp directory.
- The component is never unloaded.

The user does see "Export failed", and the next export can start: `main.ts` resets `busy` in its own `finally`.

### 3. A failed E2E run is not retried (`.github/workflows/check-new-obsidian.yml:23-39`)

**Exists:** yes, seen in run history. QMD's dispatched E2E run failed on 2026-12-03 and the next dispatch was on 2026-12-10, for a later version update. The workflow file is byte-identical in all seven plugin repos.

**Cause:** the daily job asks for the last successful run of `GITHUB_WORKFLOW_REF`, which is the check workflow itself. That run succeeds as soon as it dispatches E2E, whatever E2E then does. The next day it looks as if the new Obsidian version was already tested.

**Current state:** in the 2026-12-22 run only the macOS desktop job did not pass. GitHub cancelled it because no hosted macOS runner was available. That is not evidence of a macOS bug, but macOS is untested for that Obsidian update.

**Fix:** compare against E2E itself.

1. Fetch recent `e2e.yml` runs with `branch: 'main'`, and keep those created after `lastObsidianUpdateTime` (with the existing 15-minute margin).
2. Any run succeeded: log and stop.
3. Any run is queued or in progress: log and stop.
4. Three or more runs failed: log and stop, so a real incompatibility does not send a failure email every day forever.
5. Otherwise dispatch `e2e.yml` on `main`.

Keep `permissions: actions: write`; it already covers reading runs. Keep the timestamp validation.

**Not changed:** the `check` job in `e2e.yml` crashes with `KeyError: 'abandoned'` on such a run, inside the third-party `alls-green` action. The run is red either way, which is correct.

**Verify:** after merging, start the check by hand (add `workflow_dispatch:` to its triggers) and read its log. The workflow only runs from `main`, so it cannot be fully checked on this branch. Apply the same file to all seven repos so they stay identical.

## Fix design

### A. Fence rule

```ts
const FENCE = /^(`{3,}(?!.*`)|~{3,})/;
```

`stripQuote` runs first, so this also covers fences inside callouts.

### B. Do the failing work first, then clean up everything

1. Create the output folder before anything else. If it fails, nothing needs cleaning.
2. Create the scratch folder.
3. Enter the `try` immediately, and create the component and the print container inside it.
4. In `finally`, dispose only what was created.

```ts
await fsp.mkdir(path.dirname(request.outPath), { recursive: true });
const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), "batch-export-"));
const previousTitle = document.title;
const component = new Component();
let container: PrintContainer | undefined;
try {
	component.load();
	container = createPrintContainer(settings, scale);
	// body classes, then the pipeline as now
} finally {
	// as now, with container?.dispose()
}
```

Inside the `try`, bind the container to a `const` after creating it, so the closures passed to later steps keep a defined type.

Keep the order of the remaining cleanup, and keep removing `<outPath>.part`.

## Order of work

1. `[ ]` Export one note by hand to settle the open question in finding 1.
2. `[ ]` A, with tests.
3. `[ ]` B.
4. `[ ]` CI workflow.

## Tests to add

- `test/preprocess.test.ts`: a callout below ` ```code``` ` is unfolded; the same inside a quote; a real fence still protects its content; a tilde fence with a backtick in its info string still opens.
- B has no unit test today, because vitest covers only the pure modules. Add an E2E case instead: call `api.exportFolder` with an output path below an existing *file*, expect it to reject, and check that no `.batch-export-print` element remains. Then run a normal export.

## Verification

- `npm run build`, `npm run check:mobile`, `npm run lint`, `npm test`
- `npm run test:e2e:fast`
- By hand: compare the page count of one folder before and after the change.

## Risks

- An export that fails right after creating the output folder leaves that empty folder. It already does today.
