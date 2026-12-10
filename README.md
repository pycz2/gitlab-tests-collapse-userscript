# GitLab: collapse tests

A Tampermonkey userscript for GitLab merge request pages. It adds:

- a **Collapse tests** toggle button in the sticky MR header, shown only on the "Changes" tab. Pressed: all test files are marked "Viewed" and collapsed. Released: "Viewed" is removed and the files expand again;
- a **review progress bar** in the sticky header, left of all buttons. The left part is code (blue, `</>` icon), the right part is tests (amber, flask icon); their widths are proportional to the changed lines. The icon sits on a knob that rides on the fill edge. Each part fills as you mark its files "Viewed", shows its percentage, and glows when it is fully reviewed. When everything is viewed, the bar turns green and a ✓ appears. Hover a part to see the exact numbers;
- two counters next to the total file/line counter:
  - **w/o tests: N files +X −Y** — the changes without tests;
  - **to review: N files +X −Y** — the files that are not marked "Viewed" yet. It updates when you mark or unmark a file;
- a **Moves (N)** checkbox in the sticky header. N is the number of moved blocks the script found. The checkbox is saved per MR and is off by default. When it is on, the diff works like `git diff --color-moved=dimmed-zebra`:
  - code that was moved without changes turns grey and dim, so a moved function no longer looks like two big red and green walls;
  - lines that were changed inside a moved block keep their red/green color, and the changed words are highlighted;
  - a colored stripe on the left marks each moved block. Neighbor blocks alternate two colors, and both copies of a block share one;
  - the first line of each copy has a tag such as `moved from user_authorizable.rb:101` or `moved to line 321`. Click it to jump to the other copy. A block that only changed its indentation in place is tagged `re-indented`.

  The search ignores indentation, so code moved into a class or an `if` still counts. A block needs at least 20 letters and digits to count as a move, so lone `end` or `}` lines are never matched. Moves between files are found too;
- a **↕ Show all hidden lines** button next to GitLab's ↑/↓ arrows between hunks. One click expands the whole hidden gap, including the gaps at the top and the bottom of a file;
- **full width for added and deleted files** in the side-by-side view. When a file is new (nothing on the left) or deleted (nothing on the right), the empty half is hidden and the code takes the whole width, so long lines do not wrap. A deleted file shows its code only after you click GitLab's "Show changes";
- **frames around the same text**. Double-click a word, or select a piece of code inside one line, and every copy of it in the diff gets a thin amber frame: removed, added and unchanged lines alike. A word (letters, digits, `_`) matches only as a whole word, so `user` does not frame `users`; other text, such as `->`, matches anywhere. Click elsewhere in the code to clear the frames. A selection over several lines does nothing.

A test file is any `test*.py` inside a `tests/` directory at any depth (`tests/unit/test_foo.py`). `tests/conftest.py` and other helpers do not count as tests. The rule is the `TEST_FILE` constant at the top of the script.

"Collapse tests", the progress bar and the counters work in both diff views: Rapid Diffs and the classic view. "Moves", the ↕ button, full width and the frames work in Rapid Diffs only (GitLab's default view), in both inline and side-by-side modes.

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/) in your browser.
2. Open [gitlab-collapse-tests.user.js](https://raw.githubusercontent.com/pycz2/gitlab-tests-collapse-userscript/main/gitlab-collapse-tests.user.js) and click "Install".

Tampermonkey checks for updates via `@updateURL`. Bump `@version` on every change, otherwise the update is not picked up.

## Tests

The move detection and the text matching are plain JS with no DOM, so they run under Node:

```bash
node --test test/*.test.js
```

## Limitations

- `@match` covers `gitlab.com` only. For a self-hosted GitLab, add your own `@match` line.
- "Moves" sees only the lines GitLab has rendered. Files that GitLab collapses as too large are not searched until you load them.
- The ↕ button at the top or bottom of a file calls GitLab's internal `diff_lines` endpoint directly, because GitLab's own "expand all" mode fails there. If GitLab changes that endpoint, the button stops working there and logs the error to the browser console.
- The classic view relies on GitLab's internal Pinia stores (`legacyDiffs`, `codeReview`). If GitLab renames them, that part breaks.
