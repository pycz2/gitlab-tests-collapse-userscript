const test = require('node:test');
const assert = require('node:assert/strict');
const { findMoves, wordDiff } = require('../gitlab-collapse-tests.user.js');

// Build lines for one file/side. `group` = one run of changed rows with no unchanged line between;
// every call gets its own group unless one is given.
let groupSeq = 0;
const lines = (file, start, texts, group = groupSeq++) => texts.map((text, i) => ({ file, num: start + i, text, group }));

const FN = [
  'def compute_total(items, tax_rate):',
  '    subtotal = sum(item.price for item in items)',
  '    tax = subtotal * tax_rate',
  '    return subtotal + tax',
];
const indent = (t) => '    ' + t;

test('block moved to another file with deeper indentation is one move', () => {
  const removed = lines('a.py', 10, FN);
  const added = lines('b.py', 40, FN.map(indent));
  const moves = findMoves(removed, added);
  assert.equal(moves.length, 1);
  assert.deepEqual(moves[0].removed, [0, 1, 2, 3]);
  assert.deepEqual(moves[0].added, [0, 1, 2, 3]);
  assert.deepEqual(moves[0].pairs, []);
  assert.equal(moves[0].reindent, false);
});

test('changed line inside a moved block goes to pairs', () => {
  const removed = lines('a.py', 10, FN);
  const changed = [...FN];
  changed[2] = '    tax = round(subtotal * tax_rate, 2)';
  const added = lines('b.py', 40, changed);
  const moves = findMoves(removed, added);
  assert.equal(moves.length, 1);
  assert.deepEqual(moves[0].removed, [0, 1, 3]);
  assert.deepEqual(moves[0].added, [0, 1, 3]);
  assert.deepEqual(moves[0].pairs, [[2, 2]]);
});

test('short common lines alone are not a move', () => {
  const removed = lines('a.py', 5, ['}', 'return x']);
  const added = lines('b.py', 7, ['}', 'return x']);
  assert.deepEqual(findMoves(removed, added), []);
});

test('block re-added right after itself in the same file is a re-indent', () => {
  const removed = lines('a.py', 10, FN, 'g1');
  const added = lines('a.py', 10, FN.map(indent), 'g1');
  const moves = findMoves(removed, added);
  assert.equal(moves.length, 1);
  assert.equal(moves[0].reindent, true);
});

test('block moved up in the same file past unchanged lines is a move, not a re-indent', () => {
  const removed = lines('a.py', 152, FN, 'g2');
  const added = lines('a.py', 94, FN, 'g3');
  const moves = findMoves(removed, added);
  assert.equal(moves.length, 1);
  assert.equal(moves[0].reindent, false);
});

test('a repeated line does not glue unrelated places into a move', () => {
  const removed = lines('a.py', 1, ['        raise Error("bad")']);
  const added = lines('b.py', 1, ['        raise Error("bad")']);
  // 13 alnum chars: below the 20-char threshold.
  assert.deepEqual(findMoves(removed, added), []);
});

test('two blocks moved to different files are two moves', () => {
  const other = ['class Config:', '    timeout_seconds = 30', '    retries_count = 5'];
  const removed = lines('a.py', 1, [...FN, ...other]);
  const added = [...lines('b.py', 1, FN), ...lines('c.py', 1, other)];
  const moves = findMoves(removed, added);
  assert.equal(moves.length, 2);
  assert.deepEqual(moves.map((m) => m.added), [[0, 1, 2, 3], [4, 5, 6]]);
});

test('wordDiff marks only the inserted words', () => {
  const d = wordDiff('foo(a)', 'foo(a, b)');
  assert.deepEqual(d.a, []);
  assert.deepEqual(d.b, [[5, 8]]);
});

test('wordDiff marks a replaced word on both sides', () => {
  const d = wordDiff('x = old_name + 1', 'x = new_name + 1');
  assert.deepEqual(d.a, [[4, 12]]);
  assert.deepEqual(d.b, [[4, 12]]);
});

const { findOccurrences } = require('../gitlab-collapse-tests.user.js');

test('findOccurrences matches a word only as a whole word', () => {
  assert.deepEqual(findOccurrences('user = users[user_id] or user', 'user'), [[0, 4], [25, 29]]);
});

test('findOccurrences matches symbols as plain substrings', () => {
  assert.deepEqual(findOccurrences('a->b->c', '->'), [[1, 3], [4, 6]]);
});

test('findOccurrences does not overlap matches', () => {
  assert.deepEqual(findOccurrences('====', '=='), [[0, 2], [2, 4]]);
});
