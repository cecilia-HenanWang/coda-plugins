// relay 的路径换算（lib/peer.mjs）：按目录边界换，文件 URI 先解码再换、换了再编码；两个方向共用一份对应关系。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { down, mapping, up } from '../../../plugins/relay/lib/peer.mjs';

const way = (here, there) => mapping({ sessions: ['local', 'peer'], dirs: [here, there] });
const prompt = (way, uri) => up({ method: 'session/prompt', params: { sessionId: 'local', prompt: [{ type: 'resource_link', uri, name: 'a' }] } }, way.up).params.prompt[0].uri;
const located = (way, path) => down({ method: 'session/update', params: { sessionId: 'peer',
  update: { sessionUpdate: 'tool_call', toolCallId: 't', locations: [{ path }] } } }, way.down).params.update.locations[0].path;

// Before: the encoded text after file:// was taken as a path, so a directory with a space never matched.
test('a file URI under a directory with a space is decoded, taken across and encoded again; up and down a path under it is taken across', () => {
  const spaced = way('/work/My App', '/srv/relay/sessions/My Peer');
  assert.equal(prompt(spaced, 'file:///work/My%20App/a.txt'), 'file:///srv/relay/sessions/My%20Peer/a.txt');
  assert.equal(prompt(spaced, 'file:///work/My%20App/src/b%20c.js#L3'), 'file:///srv/relay/sessions/My%20Peer/src/b%20c.js#L3');
  assert.equal(prompt(spaced, 'file:///work/My%20App'), 'file:///srv/relay/sessions/My%20Peer');
  assert.equal(up({ method: 'session/new', params: { cwd: '/work/My App/sub' } }, spaced.up).params.cwd, '/srv/relay/sessions/My Peer/sub');
  assert.equal(located(spaced, '/srv/relay/sessions/My Peer/a b.txt'), '/work/My App/a b.txt');
});

test('only the directory itself and what is under it is taken across: a sibling that only starts the same is left as it is', () => {
  const spaced = way('/work/My App', '/srv/peer');
  assert.equal(prompt(spaced, 'file:///work/My%20App2/a.txt'), 'file:///work/My%20App2/a.txt');
  assert.equal(up({ method: 'session/new', params: { cwd: '/work/My App2' } }, spaced.up).params.cwd, '/work/My App2');
  assert.equal(located(spaced, '/srv/peer2/a.txt'), '/srv/peer2/a.txt');
  assert.equal(located(spaced, '/srv/peer'), '/work/My App');
});

// Before: the prefix joined on a root gave `//src/a`.
test('a root directory on either side: no doubled slash, and everything is under the root', () => {
  const rooted = way('/', '/srv/peer');
  assert.equal(located(rooted, '/srv/peer/src/a'), '/src/a');
  assert.equal(located(rooted, '/srv/peer'), '/');
  assert.equal(prompt(rooted, 'file:///src/a'), 'file:///srv/peer/src/a');
  assert.equal(prompt(rooted, 'file:///'), 'file:///srv/peer');
  const there = way('/work/app', '/');
  assert.equal(prompt(there, 'file:///work/app/src/a'), 'file:///src/a');
  assert.equal(located(there, '/src/a'), '/work/app/src/a');
  assert.equal(located(there, '/'), '/work/app');
});

// Before: only the prompt's file URIs going up were taken across; one in a tool step coming down reached here as it was.
test('down, a file URI in a tool step is decoded, taken across and encoded again, as a location and in the raw input', () => {
  const spaced = way('/work/My App', '/srv/relay/sessions/My Peer');
  assert.equal(located(spaced, 'file:///srv/relay/sessions/My%20Peer/a.txt'), 'file:///work/My%20App/a.txt');
  const raw = down({ method: 'session/update', params: { sessionId: 'peer', update: { sessionUpdate: 'tool_call', toolCallId: 't',
    rawInput: { uri: 'file:///srv/relay/sessions/My%20Peer/src/b%20c.js#L3', other: 'file:///srv/relay/sessions/My%20Peer2/x' } } } }, spaced.down);
  assert.deepEqual(raw.params.update.rawInput, { uri: 'file:///work/My%20App/src/b%20c.js#L3', other: 'file:///srv/relay/sessions/My%20Peer2/x' });
});

// Before: the boundary was taken on the text as written, so a path climbing out with `..` was taken across as if under the directory.
test('a path is resolved before the boundary is judged: one that climbs out with .. is left as it is, either way', () => {
  const spaced = way('/work/My App', '/srv/peer/My Peer');
  assert.equal(located(spaced, '/srv/peer/My Peer/../outside.txt'), '/srv/peer/My Peer/../outside.txt');
  assert.equal(located(spaced, '/srv/peer/My Peer/src/../a.txt'), '/work/My App/a.txt');
  assert.equal(up({ method: 'session/new', params: { cwd: '/work/My App/../outside' } }, spaced.up).params.cwd, '/work/My App/../outside');
  assert.equal(prompt(spaced, 'file:///work/My%20App/../outside.txt'), 'file:///work/My%20App/../outside.txt');
});
