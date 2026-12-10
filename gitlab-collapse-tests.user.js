// ==UserScript==
// @name         GitLab: collapse tests
// @namespace    https://github.com/pycz2/gitlab-tests-collapse-userscript
// @version      2.6.0
// @description  MR page: toggle button that marks all tests/**/test*.py files as viewed (collapsed) or unviewed (expanded), a code/tests review progress bar, file/line stats without tests, a per-MR "Moves" toggle that dims moved code, a button that expands a whole hidden gap, full width for added/deleted files in the side-by-side view, and frames around every copy of the selected text.
// @match        https://gitlab.com/*/-/merge_requests/*
// @grant        none
// @updateURL    https://raw.githubusercontent.com/pycz2/gitlab-tests-collapse-userscript/main/gitlab-collapse-tests.user.js
// @downloadURL  https://raw.githubusercontent.com/pycz2/gitlab-tests-collapse-userscript/main/gitlab-collapse-tests.user.js
// ==/UserScript==

(() => {
  'use strict';

  // ---------- Moved code detection (pure, tested with `node --test test/*.test.js`) ----------

  const MIN_ALNUM = 20; // A move needs at least this many letters/digits (same threshold as git).
  const MIN_ANCHOR = 4; // Shorter lines (`}`, `end`, empty) never start a match.
  const MAX_GAP = 3; // Exact blocks of one move glue together over at most this many changed lines.

  // Ignore indentation and repeated spaces, like `--color-moved-ws=allow-indentation-change`.
  const norm = (text) => text.trim().replace(/\s+/g, ' ');
  const alnum = (text) => (text.match(/[\p{L}\p{N}]/gu) || []).length;

  // Run id per line: consecutive line numbers of one file form one run.
  const runsOf = (lines) => {
    let run = 0;
    return lines.map((l, i) => {
      const prev = lines[i - 1];
      if (i && !(prev.file === l.file && prev.num + 1 === l.num)) run++;
      return run;
    });
  };

  // removed/added: [{ file, num, text, group }] in document order. `group` names one run of changed
  // rows with no unchanged line between them (lines of one file and one group sit next to each other).
  // Returns moves with indexes into those arrays.
  const findMoves = (removed, added) => {
    const rn = removed.map((l) => norm(l.text));
    const an = added.map((l) => norm(l.text));
    const rRun = runsOf(removed);
    const aRun = runsOf(added);
    const byText = new Map();
    an.forEach((t, j) => {
      if (alnum(t) < MIN_ANCHOR) return;
      if (!byText.has(t)) byText.set(t, []);
      byText.get(t).push(j);
    });

    // 1. Exact blocks, greedy: for every removed line take the longest equal run on the added side.
    const usedR = new Uint8Array(removed.length);
    const usedA = new Uint8Array(added.length);
    const same = (i, j) =>
      !usedR[i] && !usedA[j] && rn[i] === an[j];
    const blocks = [];
    for (let i = 0; i < removed.length; i++) {
      if (usedR[i] || alnum(rn[i]) < MIN_ANCHOR) continue;
      let best = null;
      for (const j of (byText.get(rn[i]) || []).slice(0, 500)) {
        if (usedA[j]) continue;
        let fwd = 1;
        while (i + fwd < removed.length && j + fwd < added.length &&
          rRun[i + fwd] === rRun[i] && aRun[j + fwd] === aRun[j] && same(i + fwd, j + fwd)) fwd++;
        let back = 0;
        while (i - back > 0 && j - back > 0 &&
          rRun[i - back - 1] === rRun[i] && aRun[j - back - 1] === aRun[j] && same(i - back - 1, j - back - 1)) back++;
        let w = 0;
        for (let k = i - back; k < i + fwd; k++) w += alnum(rn[k]);
        if (!best || w > best.w) best = { r: i - back, a: j - back, len: back + fwd, w };
      }
      if (!best) continue;
      for (let k = 0; k < best.len; k++) usedR[best.r + k] = usedA[best.a + k] = 1;
      blocks.push(best);
    }

    // 2. Glue blocks of the same "from run → to run" pair when the gap between them is small.
    blocks.sort((x, y) => x.r - y.r);
    const groups = [];
    const lastOfPair = new Map();
    const free = (used, from, to) => {
      for (let k = from; k < to; k++) if (used[k]) return false;
      return true;
    };
    for (const b of blocks) {
      const key = `${rRun[b.r]}|${aRun[b.a]}`;
      const g = lastOfPair.get(key);
      const gapR = g ? b.r - g.rEnd : -1;
      const gapA = g ? b.a - g.aEnd : -1;
      if (g && gapR >= 0 && gapR <= MAX_GAP && gapA >= 0 && gapA <= MAX_GAP &&
        free(usedR, g.rEnd, b.r) && free(usedA, g.aEnd, b.a)) {
        g.blocks.push(b);
        g.w += b.w;
        g.rEnd = b.r + b.len;
        g.aEnd = b.a + b.len;
      } else {
        const ng = { blocks: [b], w: b.w, rEnd: b.r + b.len, aEnd: b.a + b.len };
        groups.push(ng);
        lastOfPair.set(key, ng);
      }
    }

    // 3. Build moves; the lines in the gaps are the edits inside the moved block.
    return groups
      .filter((g) => g.w >= MIN_ALNUM)
      .map((g) => {
        const m = { removed: [], added: [], pairs: [], edited: { removed: [], added: [] }, reindent: false };
        g.blocks.forEach((b, n) => {
          for (let k = 0; k < b.len; k++) {
            m.removed.push(b.r + k);
            m.added.push(b.a + k);
          }
          const next = g.blocks[n + 1];
          if (!next) return;
          const gr = [];
          const ga = [];
          for (let k = b.r + b.len; k < next.r; k++) gr.push(k);
          for (let k = b.a + b.len; k < next.a; k++) ga.push(k);
          const n2 = Math.min(gr.length, ga.length);
          for (let k = 0; k < n2; k++) m.pairs.push([gr[k], ga[k]]);
          m.edited.removed.push(...gr.slice(n2));
          m.edited.added.push(...ga.slice(n2));
        });
        // Old and new copies in one run of changed rows (no unchanged line between): only the indentation changed.
        const g0 = removed[m.removed[0]].group;
        m.reindent = [...m.removed.map((i) => removed[i]), ...m.added.map((j) => added[j])].every((l) => l.group === g0);
        return m;
      });
  };

  // Char ranges [start, end) that differ between two lines, by word-level LCS.
  const wordDiff = (a, b) => {
    const tok = (s) => s.match(/\w+|\s+|[^\w\s]/g) || [];
    const ta = tok(a);
    const tb = tok(b);
    if (ta.length * tb.length > 160000) return { a: a ? [[0, a.length]] : [], b: b ? [[0, b.length]] : [] };
    const dp = Array.from({ length: ta.length + 1 }, () => new Uint16Array(tb.length + 1));
    for (let i = ta.length - 1; i >= 0; i--)
      for (let j = tb.length - 1; j >= 0; j--)
        dp[i][j] = ta[i] === tb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    const ka = new Array(ta.length).fill(false);
    const kb = new Array(tb.length).fill(false);
    for (let i = 0, j = 0; i < ta.length && j < tb.length; ) {
      if (ta[i] === tb[j]) {
        ka[i++] = kb[j++] = true;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
      else j++;
    }
    const ranges = (toks, kept) => {
      const out = [];
      let pos = 0;
      toks.forEach((t, i) => {
        const end = pos + t.length;
        if (!kept[i]) {
          const last = out[out.length - 1];
          if (last && last[1] === pos) last[1] = end;
          else out.push([pos, end]);
        }
        pos = end;
      });
      return out.filter(([s, e]) => /\S/.test((toks.join('')).slice(s, e)));
    };
    return { a: ranges(ta, ka), b: ranges(tb, kb) };
  };

  // Char ranges [start, end) of `needle` in `text`, without overlaps.
  // A word (letters, digits, `_`) matches only as a whole word; anything else matches as a plain substring.
  const findOccurrences = (text, needle, wholeWord = /^\w+$/.test(needle)) => {
    const out = [];
    if (!needle) return out;
    const isWord = (ch) => ch !== undefined && /\w/.test(ch);
    for (let i = text.indexOf(needle); i !== -1; i = text.indexOf(needle, i)) {
      const end = i + needle.length;
      if (!wholeWord || (!isWord(text[i - 1]) && !isWord(text[end]))) {
        out.push([i, end]);
        i = end;
      } else i++;
    }
    return out;
  };

  if (typeof document === 'undefined') {
    module.exports = { findMoves, wordDiff, norm, alnum, findOccurrences };
    return;
  }

  // File inside a `tests/` dir (any depth) with a `test*.py` name.
  const TEST_FILE = /(^|\/)tests\/(.+\/)?test[^/]*\.py$/;
  const STATS_ID = 'tm-code-stats';

  // Inline SVG icons (16x16, stroke = currentColor).
  const svg = (body, extra = '') =>
    `<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" ` +
    `stroke-linecap="round" stroke-linejoin="round" ${extra}>${body}</svg>`;
  const ICON_CODE = svg('<path d="M5 4.5 1.5 8 5 11.5M11 4.5l3.5 3.5-3.5 3.5M9.3 2.5l-2.6 11"/>');
  const ICON_TESTS = svg('<path d="M6 1.5h4M6.8 1.5v4.3L2.6 12.6a1.3 1.3 0 0 0 1.1 1.9h8.6a1.3 1.3 0 0 0 1.1-1.9L9.2 5.8V1.5M4.4 10h7.2"/>');
  const ICON_DONE =
    '<svg viewBox="0 0 16 16" width="16" height="16"><circle cx="8" cy="8" r="8" fill="currentColor"/>' +
    '<path d="m4.6 8.2 2.3 2.3 4.6-4.8" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  const CSS = `
    .tm-bar { display: flex; align-items: center; gap: 8px; align-self: center; }
    /* Narrower on small windows, so the bar does not cover the MR tabs. */
    .tm-track { display: flex; gap: 4px; width: clamp(160px, 18vw, 260px); height: 14px; }
    .tm-seg {
      --c1: #6aa5ff; --c2: #2f6fdb; --p: 0;
      position: relative; flex-basis: 0; min-width: 44px; border-radius: 999px;
      background: color-mix(in srgb, var(--c2) 16%, transparent);
      box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--c2) 45%, transparent);
      transition: box-shadow .3s;
    }
    .tm-seg.tm-tests { --c1: #ffc861; --c2: #d98a12; }
    .tm-seg.tm-done {
      box-shadow: inset 0 0 0 1px var(--c1), 0 0 10px 1px color-mix(in srgb, var(--c1) 65%, transparent);
    }
    .tm-fill {
      position: absolute; inset: 0 auto 0 0; width: calc(var(--p) * 100%); border-radius: inherit;
      background: linear-gradient(90deg, var(--c2), var(--c1));
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, .3);
      transition: width .4s ease;
    }
    /* Round knob with the part icon; it rides on the fill edge. */
    .tm-knob {
      position: absolute; top: 50%; left: calc((100% - 18px) * var(--p)); width: 18px; height: 18px;
      transform: translateY(-50%); border-radius: 50%; display: grid; place-items: center; color: #fff;
      background: linear-gradient(180deg, var(--c1), var(--c2));
      box-shadow: 0 0 0 2px var(--gl-background-color-default, #18171d), 0 1px 3px rgba(0, 0, 0, .5);
      transition: left .4s ease;
    }
    /* The percentage sits on the side away from the knob. */
    .tm-pct {
      position: absolute; inset: 0; display: flex; align-items: center; justify-content: flex-end; padding: 0 7px;
      font: 600 9px/1 var(--default-regular-font, sans-serif); font-variant-numeric: tabular-nums; letter-spacing: .02em;
      color: #fff; text-shadow: 0 1px 2px rgba(0, 0, 0, .7); pointer-events: none;
    }
    .tm-pct.tm-left { justify-content: flex-start; }
    .tm-check { display: flex; color: #2da160; opacity: 0; transform: scale(.6); transition: opacity .3s, transform .3s; }
    .tm-all .tm-seg { --c1: #52d68f; --c2: #1f9d5c; }
    .tm-all .tm-check { opacity: 1; transform: scale(1); }

    /* "Moves" toggle. */
    .tm-moves { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; margin: 0; }
    .tm-moves input { margin: 0; cursor: pointer; }

    /* Moved code: zebra colors alternate between neighbor blocks; both copies of a block share one. */
    .tm-z0 { --tm-z: #a371f7; }
    .tm-z1 { --tm-z: #22b5a8; }
    td.rd-line-content.tm-mv, td.rd-line-number.tm-mv {
      background: var(--gl-background-color-subtle, rgba(127, 127, 127, .08)) !important;
    }
    td.rd-line-content.tm-mv .rd-line-text { opacity: .4; filter: grayscale(1); }
    td.rd-line-number.tm-mv { opacity: .55; }
    td.tm-mv-edge { box-shadow: inset 3px 0 0 var(--tm-z) !important; }
    td[data-change="removed"] .tm-word { background: rgba(248, 81, 73, .45); border-radius: 2px; }
    td[data-change="added"] .tm-word { background: rgba(46, 160, 67, .5); border-radius: 2px; }
    td.rd-line-content.tm-has-tag { position: relative; }
    .tm-mv-tag {
      position: absolute; right: 6px; top: 50%; transform: translateY(-50%); z-index: 1;
      padding: 0 7px; border: 1px solid var(--tm-z); border-radius: 999px; cursor: pointer;
      font: 600 11px/16px var(--default-regular-font, sans-serif); color: var(--tm-z);
      background: var(--gl-background-color-default, #fff);
    }
    .tm-mv-tag:hover { background: color-mix(in srgb, var(--tm-z) 15%, var(--gl-background-color-default, #fff)); }
    /* Added or deleted file in the side-by-side view: hide the empty half, the code takes the full width. */
    diff-file.tm-only-new .rd-hunk-lines-parallel, diff-file.tm-only-old .rd-hunk-lines-parallel { grid-template-columns: 50px 1fr; }
    diff-file.tm-only-new .rd-hunk-lines-parallel > td[data-position="old"],
    diff-file.tm-only-old .rd-hunk-lines-parallel > td[data-position="new"] { display: none; }

    /* Every copy of the selected text. */
    .tm-same { box-shadow: 0 0 0 1px #e5a50a; border-radius: 2px; background: rgba(229, 165, 10, .14); }

    @keyframes tm-flash { from { outline-color: var(--tm-z); } to { outline-color: transparent; } }
    td.tm-flash { outline: 2px solid transparent; outline-offset: -2px; animation: tm-flash 1.5s ease-out; }
  `;

  const segment = (cls, title, icon) =>
    `<span class="tm-seg ${cls}"><span class="tm-fill"></span><span class="tm-pct"></span>` +
    `<span class="tm-knob" title="${title}">${icon}</span></span>`;
  const BAR_HTML =
    '<span class="tm-track">' +
    segment('tm-code', 'Code', ICON_CODE) +
    segment('tm-tests', 'Tests', ICON_TESTS) +
    `</span><span class="tm-check" title="Everything is viewed">${ICON_DONE}</span>`;

  const num = (el) => Number(el?.textContent.replace(/\D/g, '') || 0);

  // Rapid Diffs view: every file is a <diff-file> in the DOM.
  const rapidFiles = () =>
    [...document.querySelectorAll('diff-file')].map((el) => {
      let path = '';
      try {
        path = JSON.parse(el.dataset.fileData).new_path;
      } catch {}
      const box = el.querySelector('input[data-viewed-checkbox]');
      return {
        path,
        added: num(el.querySelector('.rd-stats-added')),
        removed: num(el.querySelector('.rd-stats-removed')),
        canView: Boolean(box && !box.disabled),
        viewed: () => Boolean(box?.checked),
        set: () => box.click(),
      };
    });

  // Classic view: virtual scrolling keeps most files out of the DOM, so use the Pinia stores.
  const classicFiles = () => {
    // ponytail: relies on GitLab internals (Pinia stores `legacyDiffs` and `codeReview`); fix here if GitLab renames them.
    const pinia = document.querySelector('.diff-file')?.__vue__?.$pinia;
    const diffs = pinia?._s.get('legacyDiffs');
    const review = pinia?._s.get('codeReview');
    if (!diffs || !review) return [];
    return diffs.diffFiles.map((f) => ({
      path: f.file_path,
      added: f.added_lines || 0,
      removed: f.removed_lines || 0,
      canView: true,
      viewed: () => Boolean(review.reviewedIds[f.code_review_id]),
      // Same calls as the "Viewed" checkbox handler (DiffFileHeader.toggleReview).
      set: (on) => {
        review.removeId(f.id);
        review.setReviewed(f.code_review_id, on);
        diffs.setFileCollapsedByUser({ filePath: f.file_path, collapsed: on });
      },
    }));
  };

  const allFiles = () => {
    const rapid = rapidFiles();
    return rapid.length ? rapid : classicFiles();
  };

  const isTest = (f) => TEST_FILE.test(f.path);
  const testsOf = (files) => files.filter((f) => f.canView && isTest(f));
  const allViewed = (list) => list.length > 0 && list.every((f) => f.viewed());
  const sum = (list, fn) => list.reduce((s, f) => s + fn(f), 0);
  // Changed lines; 1 for files without line stats (binary, renames), so they still count.
  const weight = (f) => f.added + f.removed || 1;
  const pct = (done, total) => (total ? Math.floor((100 * done) / total) : 0);

  const renderStats = (files) => {
    const total = document.querySelector('.diff-stats-contents');
    if (!total || !files.length) return;
    let stats = document.getElementById(STATS_ID);
    if (!stats) {
      stats = document.createElement('div');
      stats.id = STATS_ID;
      stats.className = 'gl-flex gl-items-center gl-gap-4 gl-ml-4 gl-font-bold';
      total.after(stats);
    }
    const group = (label, title, list) =>
      `<span class="gl-flex gl-items-center gl-gap-2" title="${title}">` +
      `<span class="gl-text-subtle">${label}: ${list.length} files</span>` +
      `<span class="gl-text-success">+${sum(list, (f) => f.added)}</span>` +
      `<span class="gl-text-danger">−${sum(list, (f) => f.removed)}</span></span>`;
    const html =
      group('w/o tests', `Files not matching ${TEST_FILE}`, files.filter((f) => !isTest(f))) +
      group('to review', 'Files not marked as viewed', files.filter((f) => !f.viewed()));
    // Rewrite only on change, so the tooltip does not flicker every second.
    if (stats.dataset.html !== html) stats.innerHTML = stats.dataset.html = html;
  };

  const renderSegment = (seg, label, list) => {
    const total = sum(list, weight);
    const done = sum(list.filter((f) => f.viewed()), weight);
    const viewedFiles = list.filter((f) => f.viewed()).length;
    seg.style.display = list.length ? '' : 'none';
    // Part width is proportional to the changed lines in that part.
    seg.style.flexGrow = total;
    seg.style.setProperty('--p', total ? done / total : 0);
    const pctEl = seg.querySelector('.tm-pct');
    pctEl.textContent = `${pct(done, total)}%`;
    pctEl.classList.toggle('tm-left', total > 0 && done / total >= 0.5);
    seg.classList.toggle('tm-done', allViewed(list));
    seg.title = `${label}: ${done}/${total} lines, ${viewedFiles}/${list.length} files viewed`;
  };

  const renderBar = (bar, files) => {
    const [codeSeg, testSeg] = bar.querySelectorAll('.tm-seg');
    renderSegment(codeSeg, 'Code', files.filter((f) => !isTest(f)));
    renderSegment(testSeg, 'Tests', files.filter(isTest));
    bar.classList.toggle('tm-all', allViewed(files));
  };

  const renderButton = (btn, tests) => {
    const on = allViewed(tests);
    btn.classList.toggle('selected', on);
    btn.setAttribute('aria-pressed', String(on));
    btn.disabled = tests.length === 0;
    btn.querySelector('.gl-button-text').textContent = `${on ? '✓ Tests collapsed' : 'Collapse tests'} (${tests.length})`;
  };

  const toggleTests = () => {
    const tests = testsOf(allFiles());
    const target = !allViewed(tests);
    for (const f of tests) if (f.viewed() !== target) f.set(target);
    tick();
  };

  const el = (tag, cls, html) => {
    const e = document.createElement(tag);
    e.className = cls;
    e.innerHTML = html;
    return e;
  };

  // ---------- Moved code: DOM side (Rapid Diffs only, inline and parallel views) ----------

  // The toggle is stored per MR.
  const MOVES_KEY = (() => {
    const m = location.pathname.match(/^\/(.+?)\/-\/merge_requests\/(\d+)/);
    return m ? `tm-moves:${m[1]}!${m[2]}` : 'tm-moves';
  })();
  const loadMovesOn = () => {
    try {
      return localStorage.getItem(MOVES_KEY) === '1';
    } catch {
      return false;
    }
  };
  const saveMovesOn = (on) => {
    try {
      if (on) localStorage.setItem(MOVES_KEY, '1');
      else localStorage.removeItem(MOVES_KEY);
    } catch {}
  };
  let movesOn = loadMovesOn();
  let movesSig = '';
  let movesCount = 0;
  const origHtml = new Map(); // <pre> → its HTML before word highlight

  const lineCells = () => document.querySelectorAll('diff-file td.rd-line-content[data-change]');

  // Every removed/added line on the page. Inline view: one content cell per row;
  // parallel view: both sides in one row, cells carry `data-position`.
  const collectLines = () => {
    const removed = [];
    const added = [];
    let row = 0;
    let group = 0;
    for (const file of document.querySelectorAll('diff-file')) {
      let data = {};
      try {
        data = JSON.parse(file.dataset.fileData);
      } catch {}
      group++;
      for (const tr of file.querySelectorAll('tr[data-hunk-lines], tr[data-hunk-header]')) {
        const changed = tr.querySelectorAll('td.rd-line-content[data-change]');
        // An unchanged line or a hunk header ends the current run of changed rows.
        if (!changed.length) {
          group++;
          continue;
        }
        for (const cell of changed) {
          const isRemoved = cell.dataset.change === 'removed';
          if (!isRemoved && cell.dataset.change !== 'added') continue;
          const side = isRemoved ? 'old' : 'new';
          const link = tr.querySelector(`td.rd-line-number[data-position="${side}"] a[data-line-number]`);
          const pre = cell.querySelector('.rd-line-text');
          if (!link || !pre) continue;
          const parallel = cell.hasAttribute('data-position');
          (isRemoved ? removed : added).push({
            file: file.id,
            path: (isRemoved ? data.old_path : data.new_path) || '',
            num: Number(link.dataset.lineNumber),
            text: pre.textContent.replace(/\n$/, ''),
            group,
            row: row++,
            cell,
            pre,
            // Cells to dim: the content cell and its line numbers.
            cells: [cell, ...(parallel ? [link.parentElement] : tr.querySelectorAll('td.rd-line-number'))],
            // The cell that carries the zebra stripe: the left edge of this side.
            edge: parallel ? link.parentElement : tr.firstElementChild,
          });
        }
      }
    }
    return { removed, added };
  };

  const highlightWords = (pre, ranges) => {
    if (!ranges.length) return;
    if (!origHtml.has(pre)) origHtml.set(pre, pre.innerHTML);
    wrapRanges(pre, ranges, 'tm-word');
  };

  // Wrap char ranges of a highlighted line in <span class="cls">, across GitLab's syntax spans.
  const wrapRanges = (pre, ranges, cls) => {
    const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    let pos = 0;
    for (const node of nodes) {
      const start = pos;
      const end = (pos += node.data.length);
      const cuts = ranges.filter(([s, e]) => s < end && e > start);
      if (!cuts.length) continue;
      const frag = document.createDocumentFragment();
      let p = start;
      for (const [s, e] of cuts) {
        const a = Math.max(s, start);
        const b = Math.min(e, end);
        if (a > p) frag.append(node.data.slice(p - start, a - start));
        const w = document.createElement('span');
        w.className = cls;
        w.textContent = node.data.slice(a - start, b - start);
        frag.append(w);
        p = b;
      }
      if (p < end) frag.append(node.data.slice(p - start));
      node.replaceWith(frag);
    }
  };

  const clearMoves = () => {
    for (const c of document.querySelectorAll('.tm-mv, .tm-mv-edit, .tm-mv-edge, .tm-has-tag')) {
      c.classList.remove('tm-mv', 'tm-mv-edit', 'tm-mv-edge', 'tm-has-tag', 'tm-z0', 'tm-z1');
    }
    for (const t of document.querySelectorAll('.tm-mv-tag')) t.remove();
    for (const [pre, html] of origHtml) if (pre.isConnected) pre.innerHTML = html;
    origHtml.clear();
  };

  const basename = (p) => p.split('/').pop();
  const where = (target, self) =>
    target.file === self.file ? `line ${target.num}` : `${basename(target.path)}:${target.num}`;

  const addTag = (line, text, target, zebra) => {
    const tag = el('button', `tm-mv-tag ${zebra}`, '');
    tag.type = 'button';
    tag.textContent = text;
    tag.title = `${target.path}:${target.num} — click to scroll there`;
    tag.addEventListener('click', (e) => {
      e.stopPropagation();
      target.cell.scrollIntoView({ block: 'center', behavior: 'smooth' });
      target.cell.classList.remove('tm-flash');
      void target.cell.offsetWidth; // restart the animation
      target.cell.classList.add('tm-flash');
    });
    line.cell.classList.add('tm-has-tag');
    line.cell.append(tag);
  };

  const applyMoves = (moves, removed, added) => {
    moves.forEach((m, k) => {
      const zebra = `tm-z${k % 2}`;
      const mark = (line, cls) => {
        for (const c of line.cells) c.classList.add(cls, zebra);
        line.edge.classList.add('tm-mv-edge', zebra);
      };
      m.removed.forEach((i) => mark(removed[i], 'tm-mv'));
      m.added.forEach((j) => mark(added[j], 'tm-mv'));
      m.edited.removed.forEach((i) => mark(removed[i], 'tm-mv-edit'));
      m.edited.added.forEach((j) => mark(added[j], 'tm-mv-edit'));
      for (const [i, j] of m.pairs) {
        mark(removed[i], 'tm-mv-edit');
        mark(added[j], 'tm-mv-edit');
        const d = wordDiff(removed[i].text, added[j].text);
        highlightWords(removed[i].pre, d.a);
        highlightWords(added[j].pre, d.b);
      }
      // The tag goes on the first line of each copy.
      const first = (list) => list.reduce((x, y) => (y.row < x.row ? y : x));
      const r0 = first([...m.removed, ...m.pairs.map(([i]) => i), ...m.edited.removed].map((i) => removed[i]));
      const a0 = first([...m.added, ...m.pairs.map(([, j]) => j), ...m.edited.added].map((j) => added[j]));
      addTag(r0, m.reindent ? 're-indented' : `moved to ${where(a0, r0)}`, a0, zebra);
      addTag(a0, m.reindent ? 're-indented' : `moved from ${where(r0, a0)}`, r0, zebra);
    });
  };

  // Recompute only when the set of lines on the page or the toggle changes.
  const updateMoves = () => {
    const sig = `${lineCells().length}|${movesOn}`;
    if (sig === movesSig) return;
    // The word frames live inside the same lines, so take them off first and put them back after.
    const same = sameKey;
    if (same) clearSame();
    clearMoves();
    const { removed, added } = collectLines();
    const moves = findMoves(removed, added);
    movesCount = moves.length;
    if (movesOn) applyMoves(moves, removed, added);
    movesSig = sig;
    if (same) applySame(same);
  };

  // ---------- Full width for added and deleted files in the side-by-side view ----------

  // A file where every row has an empty left half (added file) or an empty right half (deleted file).
  const markOneSided = () => {
    for (const file of document.querySelectorAll('diff-file')) {
      const rows = file.querySelectorAll('tr.rd-hunk-lines-parallel');
      if (file.dataset.tmRows === String(rows.length)) continue;
      file.dataset.tmRows = rows.length;
      const empty = (r, p) => r.querySelector(`td.rd-line-content[data-position="${p}"]`)?.classList.contains('rd-line-number-empty');
      const all = (p) => rows.length > 0 && [...rows].every((r) => empty(r, p));
      file.classList.toggle('tm-only-new', all('old'));
      file.classList.toggle('tm-only-old', all('new'));
    }
  };

  // ---------- Frames around every copy of the selected text ----------

  const SAME_MAX = 2000; // stop after this many frames on huge MRs
  let sameKey = '';
  let pointerDown = false;
  let sameTimer = 0;

  const codeLine = (node) => (node?.nodeType === 1 ? node : node?.parentElement)?.closest('diff-file .rd-line-text');

  // Char offset of a DOM position inside a line, and back: frames change the DOM under the selection.
  const textOffset = (pre, node, offset) => {
    const r = document.createRange();
    r.setStart(pre, 0);
    r.setEnd(node, offset);
    return r.toString().length;
  };
  const rangeAt = (pre, start, end) => {
    const r = document.createRange();
    const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
    let pos = 0;
    let startSet = false;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const next = pos + node.data.length;
      if (!startSet && start <= next) {
        r.setStart(node, start - pos);
        startSet = true;
      }
      if (startSet && end <= next) {
        r.setEnd(node, end - pos);
        return r;
      }
      pos = next;
    }
    return null;
  };

  const clearSame = () => {
    const parents = new Set();
    for (const s of document.querySelectorAll('span.tm-same')) {
      parents.add(s.parentNode);
      s.replaceWith(...s.childNodes);
    }
    for (const p of parents) p.normalize();
    sameKey = '';
  };

  const applySame = (needle) => {
    let count = 0;
    for (const pre of document.querySelectorAll('diff-file .rd-line-text')) {
      if (count >= SAME_MAX) break;
      const ranges = findOccurrences(pre.textContent, needle).slice(0, SAME_MAX - count);
      if (!ranges.length) continue;
      count += ranges.length;
      wrapRanges(pre, ranges, 'tm-same');
    }
    sameKey = needle;
  };

  const onSelection = () => {
    const sel = getSelection();
    const collapsed = !sel || sel.isCollapsed || !sel.rangeCount;
    const pre = collapsed ? null : codeLine(sel.anchorNode);
    const inOneLine = Boolean(pre && codeLine(sel.focusNode) === pre);
    // A selection over several lines: leave the frames alone, removing them would break that selection.
    if (!collapsed && !inOneLine) return;
    const text = inOneLine ? sel.toString().trim() : '';
    const key = text && text.length <= 200 ? text : '';
    if (key === sameKey) return;
    let saved = null;
    if (inOneLine) {
      const r = sel.getRangeAt(0);
      saved = [textOffset(pre, r.startContainer, r.startOffset), textOffset(pre, r.endContainer, r.endOffset)];
    }
    clearSame();
    if (key) applySame(key);
    // Put the selection back where it was.
    const restored = saved && rangeAt(pre, ...saved);
    if (restored) {
      sel.removeAllRanges();
      sel.addRange(restored);
    }
  };

  // Wait until the mouse is up: changing the DOM during a drag breaks the drag.
  document.addEventListener('mousedown', () => {
    pointerDown = true;
  });
  document.addEventListener('mouseup', () => {
    pointerDown = false;
    clearTimeout(sameTimer);
    sameTimer = setTimeout(onSelection, 0);
  });
  document.addEventListener('selectionchange', () => {
    if (pointerDown) return;
    clearTimeout(sameTimer);
    sameTimer = setTimeout(onSelection, 200);
  });

  // ---------- Expand-all button in hunk headers ----------

  const lineNums = (row) => {
    const n = (p) => Number(row.querySelector(`td.rd-line-number[data-position="${p}"] a[data-line-number]`)?.dataset.lineNumber);
    return { old: n('old'), new: n('new') };
  };

  const expandAll = async (hdr, btn) => {
    const native = hdr.querySelector('button[data-expand-direction]');
    const rows = [...hdr.closest('table').querySelectorAll('[data-hunk-lines], [data-hunk-header]')];
    const i = rows.indexOf(hdr);
    const before = rows.slice(0, i).findLast((r) => 'hunkLines' in r.dataset);
    const after = rows.slice(i + 1).find((r) => 'hunkLines' in r.dataset);
    // Between two hunks GitLab can load the whole gap itself (its own ↕ mode).
    if (before && after) {
      native.dataset.expandDirection = 'both';
      native.click();
      return;
    }
    // At the top or bottom of the file GitLab's ↕ mode fails, so load the lines the same way by hand.
    let data = {};
    try {
      data = JSON.parse(hdr.closest('diff-file').dataset.fileData);
    } catch {}
    const n = lineNums(after || before);
    const params = after
      ? { since: 1, to: n.new - 1, offset: n.new - n.old, bottom: false }
      : { since: n.new + 1, to: 100000, offset: n.new - n.old, bottom: true }; // the server cuts `to` at the file end
    if (!data.diff_lines_path || Number.isNaN(params.offset)) {
      native.click();
      return;
    }
    const view = data.viewer === 'text_parallel' ? 'parallel' : 'inline';
    btn.disabled = true;
    try {
      const res = await fetch(`${data.diff_lines_path}?${new URLSearchParams({ unfold: false, ...params, view })}`, {
        credentials: 'same-origin',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      hdr.insertAdjacentHTML(after ? 'beforebegin' : 'afterend', await res.text());
      hdr.remove();
    } catch (e) {
      btn.disabled = false;
      console.error('[gitlab-collapse-tests] expand all failed', e);
    }
  };

  const addExpandAllButtons = () => {
    for (const hdr of document.querySelectorAll('diff-file tr[data-hunk-header]')) {
      const box = hdr.querySelector('.rd-hunk-header-buttons');
      if (!box || box.querySelector('.tm-expand-all')) continue;
      const dirs = [...box.querySelectorAll('button[data-expand-direction]')].map((b) => b.dataset.expandDirection);
      if (!dirs.length || dirs.includes('both')) continue;
      const href = box.querySelector('use')?.getAttribute('href')?.replace(/#.*$/, '#expand');
      const btn = el('button', 'rd-expand-lines-button tm-expand-all', href ? `<svg class="s16"><use href="${href}"></use></svg>` : '↕');
      btn.type = 'button';
      btn.title = 'Show all hidden lines';
      btn.setAttribute('aria-label', 'Show all hidden lines');
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        expandAll(hdr, btn);
      });
      box.append(btn);
    }
  };

  const toggleMoves = (e) => {
    movesOn = e.target.checked;
    saveMovesOn(movesOn);
    tick();
  };

  // GitLab can render the MR actions (thread counter, "Your review") more than once,
  // e.g. in the floating header, so add the controls next to every copy.
  // "Your review" exists only while a review is in progress, so it is not the only anchor.
  const hosts = () =>
    new Set(
      [...document.querySelectorAll('.merge-request-tabs-actions, .discussions-counter, [data-testid="review-drawer-toggle"]')].map(
        (e) => (e.matches('.merge-request-tabs-actions') ? e : e.parentElement),
      ),
    );

  const mount = (host) => {
    const counter = [...host.children].find((c) => c.matches('.discussions-counter'));
    const review = [...host.children].find((c) => c.matches('[data-testid="review-drawer-toggle"]'));
    let bar = host.querySelector(':scope > .tm-bar');
    if (!bar) {
      // The bar goes left of all buttons.
      bar = el('div', 'tm-bar', BAR_HTML);
      host.prepend(bar);
    }
    let btn = host.querySelector(':scope > .tm-btn');
    if (!btn) {
      btn = el('button', 'tm-btn btn gl-button btn-default btn-md', '<span class="gl-button-text"></span>');
      btn.type = 'button';
      btn.title = 'Mark all tests/**/test*.py files as viewed (collapse) or unviewed (expand)';
      btn.addEventListener('click', toggleTests);
      if (review) review.before(btn);
      else if (counter) counter.after(btn);
      else host.append(btn);
    }
    let moves = host.querySelector(':scope > .tm-moves');
    if (!moves) {
      moves = el(
        'label',
        'tm-moves btn gl-button btn-default btn-md',
        '<input type="checkbox"><span class="gl-button-text"></span>',
      );
      moves.title =
        'Highlight moved code for this MR: code moved without changes is dimmed, only the edits inside it stay bright';
      moves.querySelector('input').addEventListener('change', toggleMoves);
      btn.after(moves);
    }
    return [bar, btn, moves];
  };

  const renderMoves = (label) => {
    label.querySelector('input').checked = movesOn;
    label.querySelector('.gl-button-text').textContent = `Moves (${movesCount})`;
  };

  const tick = () => {
    const files = allFiles();
    renderStats(files);
    if (!document.getElementById('tm-style')) {
      const style = el('style', '', CSS);
      style.id = 'tm-style';
      document.head.append(style);
    }
    // Tabs switch without a page reload, so show the controls only while "Changes" is active.
    const show = Boolean(document.querySelector('.merge-request-tabs .diffs-tab.active') && files.length);
    // Moves and expand-all work with Rapid Diffs only.
    const rapid = show && Boolean(document.querySelector('diff-file'));
    if (rapid) {
      updateMoves();
      addExpandAllButtons();
      markOneSided();
    }
    for (const host of hosts()) {
      const [bar, btn, moves] = mount(host);
      bar.style.display = btn.style.display = show ? '' : 'none';
      moves.style.display = rapid ? '' : 'none';
      if (!show) continue;
      renderBar(bar, files);
      renderButton(btn, testsOf(files));
      if (rapid) renderMoves(moves);
    }
  };

  // GitLab re-renders the header and the user can change "Viewed" by hand, so re-check every second.
  tick();
  setInterval(tick, 1000);
})();
