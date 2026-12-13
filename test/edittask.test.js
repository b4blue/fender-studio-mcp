// The MCP Edit task (device/EditTasks/package/McpEdit.js) under node:vm, with a
// fake host: mailbox files, and an edit context shaped like the one Studio One
// 5.5.2 handed the edit task (iterator over the selected notes; functions).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = readFileSync(fileURLToPath(new URL('../device/EditTasks/package/McpEdit.js', import.meta.url)), 'utf8');
const MAILBOX = 'file:///mb/';

function load() {
  const files = new Map();
  const Host = {
    Url: (u) => ({ url: u }),
    IO: {
      File: (u) => ({ exists: () => files.has(u.url) }),
      openTextFile: (u) => { const lines = files.get(u.url).split('\n'); let i = 0; return { readLine: () => lines[i++], close() {} }; },
      createTextFile: (u) => { let buf = ''; return { writeString: (s) => (buf += s), close: () => files.set(u.url, '﻿' + buf) }; },
    },
    Results: { kResultOk: 0, kResultFailed: 1 },
    Interfaces: { IEditTask: 'IEditTask' },
  };
  const ctx = vm.createContext({ Host, include_file: () => {}, McpEditConfig: { mailbox: MAILBOX } });
  vm.runInContext(source, ctx);
  const task = vm.runInContext('createMcpEdit()', ctx);
  return {
    task,
    request: (ops, id = 'r1') => files.set(MAILBOX + 'edit-request.json', JSON.stringify({ id, ops }) + '\n'),
    setRaw: (text) => files.set(MAILBOX + 'edit-request.json', text + '\n'),
    result: () => JSON.parse(files.get(MAILBOX + 'edit-result.json').replace(/^﻿/, '')),
  };
}

// Notes as the task saw them: pitch, velocity 0..1, startTime/endTime.time in beats.
function editContext(specs, { activeRegion = { id: 'region' } } = {}) {
  const region = { id: 'region' };
  const notes = specs.map(([pitch, start, length, velocity = 0.8]) => ({ pitch, velocity, startTime: { time: start }, endTime: { time: start + length }, region }));
  const calls = [];
  const functions = {
    modifyPitch: (n, p) => { calls.push('pitch'); n.pitch = p; },
    modifyVelocity: (n, v) => { calls.push('velocity'); n.velocity = v; },
    moveEvent: (n, t) => { const len = n.endTime.time - n.startTime.time; n.startTime.time = t; n.endTime.time = t + len; },
    resizeEvent: (n, len) => { n.endTime.time = n.startTime.time + len; },
    deleteEvent: (n) => { n.deleted = true; },
    createEvent: () => ({ pitch: 60, velocity: 0.8, startTime: { time: 0 }, endTime: { time: 1 } }),
    insertEvent: (r, n) => { n.region = r; notes.push(n); },
    freezeVelocity: () => {},
  };
  let k = 0;
  const snapshot = [...notes];
  const iterator = { done: () => k >= snapshot.length, next: () => snapshot[k++] || null };
  return { context: { iterator, functions, activeRegion }, notes, calls };
}

test('transpose, velocity (set and add), move and length, in order, with filters', () => {
  const { task, request, result } = load();
  const { context, notes } = editContext([[64, 4.5, 0.25], [53, 5.5, 0.1], [53, 6, 0.5]]);
  request([
    { op: 'transpose', semitones: 12, filter: { pitch: 53 } },
    { op: 'velocity', set: 127, filter: { from: 5, to: 6 } },
    { op: 'velocity', add: -200, filter: { pitch: 64 } },
    { op: 'move', beats: -0.5, filter: { pitches: [65] } },
    { op: 'length', scale: 2, filter: { from: 5.5 } }, // the note moved from 6 to 5.5 just before
  ]);
  assert.equal(task.performEdit(context), 0);
  const r = result();
  assert.deepEqual(r.applied, [{ op: 'transpose', notes: 2 }, { op: 'velocity', notes: 1 }, { op: 'velocity', notes: 1 }, { op: 'move', notes: 2 }, { op: 'length', notes: 1 }]);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(notes.map((n) => n.pitch), [64, 65, 65]);
  assert.deepEqual(notes.map((n) => Math.round(n.velocity * 127)), [1, 127, 102], 'velocity clamps to 1..127');
  assert.deepEqual(notes.map((n) => n.startTime.time), [4.5, 5, 5.5], 'the transposed notes moved');
  assert.equal(notes[2].endTime.time - notes[2].startTime.time, 1, 'length doubled');
  assert.equal(r.id, 'r1');
});

test('quantize: starts snap to the grid, with strength; on-grid notes are left alone', () => {
  const { task, request, result } = load();
  const { context, notes } = editContext([[60, 4.1, 0.2], [62, 4.5, 0.2], [64, 4.9, 0.2]]);
  request([{ op: 'quantize', grid: 0.5, filter: { pitches: [60, 62] } }, { op: 'quantize', grid: 0.5, strength: 0.5, filter: { pitch: 64 } }]);
  task.performEdit(context);
  const r = result();
  assert.deepEqual(r.applied, [{ op: 'quantize', notes: 1 }, { op: 'quantize', notes: 1 }], 'the note already on 4.5 is not touched');
  assert.deepEqual(notes.map((n) => Math.round(n.startTime.time * 1000) / 1000), [4, 4.5, 4.95]);
  bad: {
    const b = load();
    b.request([{ op: 'quantize' }]);
    b.task.performEdit(editContext([[60, 1, 1]]).context);
    assert.match(b.result().errors[0], /quantize needs grid/);
  }
});

test('delete needs a filter; add inserts into the part of the existing notes', () => {
  const { task, request, result } = load();
  const { context, notes } = editContext([[60, 4, 1], [62, 5, 1]]);
  request([
    { op: 'delete' },
    { op: 'delete', filter: { pitch: 62 } },
    { op: 'add', notes: [{ pitch: 67, beat: 6, length: 0.5, velocity: 90 }, { pitch: 69, beat: 7 }] },
  ]);
  task.performEdit(context);
  const r = result();
  assert.deepEqual(r.applied.map((a) => a.notes), [0, 1, 1]);
  assert.match(r.errors.join('; '), /delete needs a filter/);
  assert.match(r.errors.join('; '), /each note needs pitch, beat, length/);
  assert.equal(notes.find((n) => n.pitch === 62).deleted, true);
  const added = notes.find((n) => n.pitch === 67);
  assert.deepEqual([added.startTime.time, added.endTime.time, Math.round(added.velocity * 127), added.region.id], [6, 6.5, 90, 'region']);
});

test('an empty part adds into the active region; no request is reported, not thrown', () => {
  const { task, request, result } = load();
  const empty = editContext([], { activeRegion: { id: 'active' } });
  request([{ op: 'add', notes: [{ pitch: 60, beat: 4, length: 1 }] }]);
  task.performEdit(empty.context);
  assert.equal(empty.notes[0].region.id, 'active');
  const none = load();
  assert.equal(none.task.performEdit(editContext([]).context), 0);
  assert.equal(none.result().error, 'no edit request');
  const bad = load();
  bad.request([{ op: 'explode' }]);
  bad.task.performEdit(editContext([[60, 0, 1]]).context);
  assert.match(bad.result().errors[0], /unknown op explode/);
});

// Studio Pro 8 as seen live: notes read in song beats (startTime.time ==
// startTime.musical), but moveEvent(note, t) puts the note at t + write, where
// write is the part's start beat - 1 (a part at 4.25: X landed at X + 3.25).
function sp8Context(specs, { write = 3.25, musical = true, moveWorks = true } = {}) {
  const region = { id: 'part' };
  const mk = ([pitch, beat, len, v = 0.8]) => {
    const st = { time: beat };
    if (musical) Object.defineProperty(st, 'musical', { get() { return this.time; }, enumerable: true });
    return { pitch, velocity: v, startTime: st, endTime: { time: beat + len }, region };
  };
  const notes = specs.map(mk);
  const moves = [];
  const functions = {
    modifyPitch: (n, p) => { n.pitch = p; },
    modifyVelocity: (n, v) => { n.velocity = v; },
    moveEvent: (n, t) => { moves.push(t); if (!moveWorks) return; const len = n.endTime.time - n.startTime.time; n.startTime.time = t + write; n.endTime.time = t + write + len; },
    resizeEvent: (n, len) => { n.endTime.time = n.startTime.time + len; },
    deleteEvent: (n) => { n.deleted = true; },
    createEvent: () => mk([60, 0 + write, 1]),
    insertEvent: (r, n) => { n.region = r; notes.push(n); },
    freezeVelocity: () => {},
  };
  let k = 0;
  const snapshot = [...notes];
  const iterator = { done: () => k >= snapshot.length, next: () => snapshot[k++] || null };
  return { context: { iterator, functions }, notes, moves };
}
const beats = (notes) => notes.filter((n) => !n.deleted).map((n) => Math.round(n.startTime.time * 1000) / 1000);
const PART = (extra = {}) => ({ startBeat: 4.25, count: 3, minBeat: 4.25, shape: [[0, 60], [0.85, 62], [1.75, 64]], ...extra });

test('Studio Pro 8: moves, quantize and adds land on song beats (write offset = part start - 1)', () => {
  const { context, notes } = sp8Context([[60, 4.25, 0.25], [62, 5.1, 0.25], [64, 6, 0.5]]);
  const l = loadWithRequest({ id: 'r1', parts: [PART()], ops: [
    { op: 'move', beats: 1, filter: { from: 6, to: 6.5 } },
    { op: 'quantize', grid: 0.5, filter: { pitch: 62 } },
    { op: 'add', notes: [{ pitch: 67, beat: 8, length: 0.5 }] },
    { op: 'move', beats: -3.25, filter: { pitch: 60 } }, // the move that changed nothing before the fix
  ] });
  l.task.performEdit(context);
  const r = l.result();
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.regions, [{ notes: 3, offset: 0, via: 'musical', write: 3.25, writeVia: 'part start - 1' }]);
  assert.deepEqual(r.applied.map((a) => a.notes), [1, 1, 1, 1]);
  assert.deepEqual(beats(notes), [1, 5, 7, 8]);
  assert.equal(notes[3].endTime.time - notes[3].startTime.time, 0.5, 'added note keeps its length');
});

test('Studio Pro 8: a write offset other than the guess is measured on the first move and fixed', () => {
  const { context, notes } = sp8Context([[60, 4.25, 0.25], [62, 5.1, 0.25], [64, 6, 0.5]], { write: 2 });
  const l = loadWithRequest({ id: 'r1', parts: [PART()], ops: [{ op: 'move', beats: 0.5 }] });
  l.task.performEdit(context);
  const r = l.result();
  assert.deepEqual(r.errors, []);
  assert.deepEqual([r.regions[0].write, r.regions[0].writeVia], [2, 'measured']);
  assert.deepEqual(beats(notes), [4.75, 5.6, 6.5]);
});

test('a move that does not land is an error and the edit stops', () => {
  const { context, notes } = sp8Context([[60, 4.25, 0.25], [62, 5.1, 0.25], [64, 6, 0.5]], { moveWorks: false });
  const l = loadWithRequest({ id: 'r1', parts: [PART()], ops: [{ op: 'move', beats: 1 }, { op: 'transpose', semitones: 1 }] });
  l.task.performEdit(context);
  const r = l.result();
  assert.match(r.errors[0], /move: a note did not land on beat 5.25; stopped/);
  assert.equal(r.applied.length, 1, 'the transpose after it did not run');
  assert.deepEqual(notes.map((n) => n.pitch), [60, 62, 64]);
  assert.deepEqual(beats(notes), [4.25, 5.1, 6]);
});

test('without startTime.musical the bridge\'s view of the part gives the read offset', () => {
  // A host whose note time is part-relative on read too (time = song beat - 3.25).
  const { context, notes } = sp8Context([[60, 1, 0.25], [62, 1.85, 0.25], [64, 2.75, 0.5]], { musical: false, write: 0 });
  const l = loadWithRequest({ id: 'r1', parts: [PART()], ops: [{ op: 'move', beats: 1, filter: { from: 5, to: 5.2 } }] });
  l.task.performEdit(context);
  const r = l.result();
  assert.deepEqual(r.regions, [{ notes: 3, offset: 3.25, via: 'notes', write: 0, writeVia: 'measured' }]);
  assert.deepEqual(beats(notes).map((b) => b + 3.25), [4.25, 6.1, 6]);
});

test('two parts are told apart by their notes', () => {
  const A = { id: 'A' }, B = { id: 'B' };
  const mk = (region, pitch, beat) => ({ pitch, velocity: 0.8, startTime: { time: beat, get musical() { return this.time; } }, endTime: { time: beat + 0.5 }, region });
  const notes = [mk(B, 50, 16), mk(B, 52, 16.5), mk(A, 60, 4), mk(A, 62, 4.5)];
  const write = (n) => (n.region === A ? 3 : 15);
  const functions = { moveEvent: (n, t) => { n.startTime.time = t + write(n); n.endTime.time = t + write(n) + 0.5; } };
  let k = 0;
  const context = { iterator: { done: () => k >= notes.length, next: () => notes[k++] }, functions };
  const l = loadWithRequest({ id: 'r1', ops: [{ op: 'move', beats: 1 }], parts: [
    { startBeat: 4, count: 2, minBeat: 4, shape: [[0, 60], [0.5, 62]] },
    { startBeat: 16, count: 2, minBeat: 16, shape: [[0, 50], [0.5, 52]] },
  ] });
  l.task.performEdit(context);
  const r = l.result();
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.regions.map((g) => [g.notes, g.write, g.writeVia]), [[2, 15, 'part start - 1'], [2, 3, 'part start - 1']]);
  assert.deepEqual(notes.map((n) => n.startTime.time), [17, 17.5, 5, 5.5]);
});

test('every op runs with executeImmediately (so a move can be read back)', () => {
  const { task, request } = load();
  const c = editContext([[60, 1, 1]]);
  let seen = null;
  const move = c.context.functions.moveEvent;
  c.context.functions.moveEvent = function (n, t) { seen = this.executeImmediately; move(n, t); };
  request([{ op: 'move', beats: 1 }]);
  task.performEdit(c.context);
  assert.equal(seen, true);
});

function loadWithRequest(req) {
  const l = load();
  l.request(req.ops, req.id);
  // rewrite the request file with the parts the bridge would send
  l.setRaw(JSON.stringify(req));
  return l;
}
