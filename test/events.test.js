// live_events copy and live_track_state duplicate against a bridge that behaves
// like Studio Pro 8.1.2: the editor refuses Edit/Copy and Edit/Paste (the command
// table runs them), selecting an event moves the loop to it, and edits land just
// after the bridge answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveEvents } from '../src/events.js';
import { trackState } from '../src/tracks.js';

function sp8Bridge({ pasteLands = true } = {}) {
  const tracks = {
    Vox: [{ name: 'Vox take', start: 0, end: 20 }],
    Comp: [],
  };
  const state = { position: 50, loop: { start: 2, end: 4 }, selected: ['Comp'], focus: null, picked: null, clipboard: null };
  const pending = [];
  const log = [];
  const t = (s) => ({ seconds: s });
  const list = (name) => tracks[name].slice().sort((a, b) => a.start - b.start).map((e, i) => ({ number: i + 1, ...e }));
  const call = async (op, args = {}) => {
    log.push(op === 'command' || op === 'editorCommand' ? `${op} ${args.category}/${args.name}` : op);
    while (pending.length) pending.shift()(); // the previous edit lands now
    switch (op) {
      case 'song':
        return { transport: { position: t(state.position), loopRange: { start: t(state.loop.start), end: t(state.loop.end) } }, selectedTracks: [...state.selected] };
      case 'trackTask': {
        const o = args.ops[0];
        if (o.op === 'events') return { results: [{ events: list(o.track) }] };
        if (o.op === 'selectEvent') {
          const e = list(o.track)[o.event - 1];
          state.picked = e;
          state.loop = { start: e.start, end: e.end }; // Loop follows selection
          return { results: [{ selected: e }] };
        }
        if (o.op === 'focusTrack') { state.focus = o.track; return { results: [{ focused: o.track }] }; }
        throw new Error(`unexpected task op ${o.op}`);
      }
      case 'editorCommand':
        return { executed: false, via: 'editor' };
      case 'command':
        if (args.name === 'Copy') { state.clipboard = state.picked; return { executed: !!state.picked }; }
        if (args.name === 'Paste') {
          const at = state.position, src = state.clipboard, dst = state.focus;
          if (pasteLands) pending.push(() => tracks[dst].push({ name: src.name, start: at, end: at + (src.end - src.start) }));
          return { executed: true };
        }
        if (args.name === 'Deselect All') { state.picked = null; return { executed: true }; }
        throw new Error(`unexpected command ${args.name}`);
      case 'setTransport':
        if (args.positionSeconds !== undefined) state.position = args.positionSeconds;
        return {};
      case 'setLoop':
        state.loop = { start: args.start, end: args.end };
        return {};
      case 'selectTrack':
        state.selected = args.exclusive === false ? [...state.selected, args.name] : [args.name];
        return { selected: state.selected };
      default:
        throw new Error(`unexpected ${op}`);
    }
  };
  return { call, tracks, state, log };
}

test('copy runs Edit/Copy through the command table when the editor refuses it', async () => {
  const b = sp8Bridge();
  const r = await liveEvents(b.call, { track: 'Vox', action: 'copy', event: 1, to: 30, to_track: 'Comp' });
  assert.equal(r.added, 1);
  assert.deepEqual(b.tracks.Comp.map((e) => [e.start, e.end]), [[30, 50]]);
  assert.ok(b.log.includes('editorCommand Edit/Copy') && b.log.includes('command Edit/Copy'), 'tried the editor, then the command table');
  assert.deepEqual(b.state.loop, { start: 2, end: 4 }, 'loop put back after the selection moved it');
  assert.equal(b.state.position, 50, 'playhead put back');
  assert.deepEqual(b.state.selected, ['Comp'], 'track selection put back');
});

test('copy says so when the paste never lands', async () => {
  const b = sp8Bridge({ pasteLands: false });
  await assert.rejects(liveEvents(b.call, { track: 'Vox', action: 'copy', event: 1, to: 30, to_track: 'Comp' }), /the paste did not land on Comp/);
  assert.deepEqual(b.state.loop, { start: 2, end: 4 });
});

test('duplicate reports the new track and that it carries the events', async () => {
  const tracks = [{ name: 'Vox', eventCount: 3 }, { name: 'Bass', eventCount: 1 }];
  const pending = [];
  const call = async (op, args) => {
    while (pending.length) pending.shift()();
    if (op === 'tracks') return tracks.map((x) => ({ ...x }));
    if (op === 'trackState') {
      assert.equal(args.action, 'duplicate');
      pending.push(() => tracks.splice(1, 0, { name: 'Vox (2)', eventCount: 3 }));
      return { track: args.track, action: 'duplicate', command: 'Track/Duplicate (complete)', channel: null };
    }
    throw new Error(`unexpected ${op}`);
  };
  const r = await trackState(call, { track: 'Vox', action: 'duplicate' });
  assert.deepEqual(r.added, [{ name: 'Vox (2)', eventCount: 3 }]);
  assert.equal(r.sourceEventCount, 3);
  assert.equal(r.command, 'Track/Duplicate (complete)');
});
