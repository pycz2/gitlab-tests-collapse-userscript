# Moved code highlight and expand-all Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a per-MR "Moves" toggle that dims moved code (git `dimmed-zebra` style) and an ↕ button that expands a whole hidden gap in one click.

**Architecture:** One userscript file. Pure functions (`findMoves`, `wordDiff`) live at the top of the IIFE and are exported via `module.exports` when run under Node, so `node --test` can test them. DOM code reads Rapid Diffs cells `td.rd-line-content[data-change]`, works the same in inline and parallel views, and runs from the existing 1-second `tick()`.

**Tech Stack:** Plain JS (Tampermonkey), `node --test` for the pure logic.

**Spec:** `docs/superpowers/specs/2026-12-09-moved-code-design.md`

## Global Constraints

- Only Rapid Diffs (`diff-file` elements). The classic view stays untouched.
- Normalization ignores indentation and repeated spaces.
- A line with fewer than 4 alphanumeric chars is not an anchor (`MIN_ANCHOR = 4`).
- A move needs at least 20 alphanumeric chars (`MIN_ALNUM = 20`).
- Exact blocks of one pair merge when the gap is at most 3 lines on each side (`MAX_GAP = 3`).
- Toggle key: `tm-moves:<project path>!<iid>` in `localStorage`, default off.
- UI copy is English: `Moves (N)`, `moved from <file>:<line>`, `moved to <file>:<line>`, `re-indented`, `Show all hidden lines`.
- Bump `@version` to `2.5.0`.

## Review Focus

- Repeated common lines (`return nil`, `end`) in many places: must not create moves under 20 alnum chars.
- A block re-indented in place (wrapped in `if`): shown as `re-indented`, not as a move to another file.
- Toggle off after on: every class, badge and word highlight is gone, and the original line HTML is back.
- Lines expanded later (new rows in DOM): decorations recompute without duplicates.
- Gap at file top or bottom: ↕ works without GitLab's "Failed to expand lines" error.

---

### Task 1: Pure move detector and word diff

**Files:**
- Modify: `gitlab-collapse-tests.user.js`
- Create: `test/moves.test.js`

**Interfaces:**
- Produces: `findMoves(removed, added) -> Move[]`, where a line is `{ file, num, text, row }` (`row` = document order index) and `Move = { removed: idx[], added: idx[], pairs: [rIdx, aIdx][], edited: { removed: idx[], added: idx[] }, reindent: boolean }` with indexes into the input arrays.
- Produces: `wordDiff(a, b) -> { a: [start, end][], b: [start, end][] }` char ranges that differ.
- Produces: `norm(text)`, `alnum(text)`.

- [ ] Test: a 4-line function removed from `a.py` and added to `b.py` with deeper indentation gives one move with 4+4 lines, `reindent: false`.
- [ ] Test: same block with line 2 changed gives one move; the changed lines are in `pairs`, not in `removed`/`added`.
- [ ] Test: `}` and `return x` lines alone (under 20 alnum chars) give no move.
- [ ] Test: a block removed and re-added right after it in the same file gives `reindent: true`.
- [ ] Test: `wordDiff('foo(a)', 'foo(a, b)')` marks only `, b` on side b and nothing on side a.
- [ ] Run `node --test test/*.test.js` and see the failures; implement; run again until all pass.
- [ ] Commit.

### Task 2: Toggle and decorations

**Files:**
- Modify: `gitlab-collapse-tests.user.js`

**Interfaces:**
- Consumes: `findMoves`, `wordDiff`.
- Produces: `collectLines() -> { removed, added }` from DOM; `applyMoves(moves)`; `clearMoves()`; a `.tm-moves` label with a checkbox mounted by `mount()` next to the "Collapse tests" button.

- [ ] Recompute only when the signature (count of `td.rd-line-content[data-change]`) or the toggle changes.
- [ ] Cell classes: `tm-mv` (moved unchanged, dimmed), `tm-mv-edit` (changed inside a moved block), `tm-z0`/`tm-z1` zebra stripe on the line number cell. Badge `.tm-mv-tag` on the first line of each side; click scrolls to the other side.
- [ ] Word highlight wraps char ranges in `span.tm-word`; the original `pre` HTML is kept in a `WeakMap` and restored in `clearMoves()`.
- [ ] Check on `gitlab-org/gitlab!278003` in inline and parallel views.
- [ ] Commit.

### Task 3: Expand-all button

**Files:**
- Modify: `gitlab-collapse-tests.user.js`

- [ ] For each `tr[data-hunk-header]` with `up` or `down` buttons, add a `button.rd-expand-lines-button.tm-expand-all` with the GitLab `#expand` icon.
- [ ] Between two hunks: set `data-expand-direction="both"` on the native button and click it.
- [ ] File top: fetch `diff_lines_path?unfold=false&since=1&to=<after.new-1>&offset=<after.new-after.old>&bottom=false&view=<inline|parallel>`, insert before the header, remove the header. File bottom: `since=<before.new+1>&to=100000&bottom=true`, insert after.
- [ ] Check on `gitlab-org/gitlab!278003`: middle gap, top gap, bottom gap.
- [ ] Update README, bump version, commit.
