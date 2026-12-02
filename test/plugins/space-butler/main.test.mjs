// 空间管家的模块（Coda 的 docs/plugins.md「插件宿主」）：本机的设置、管家目录的定位与一键准备、控制面待签数（0 与未知分开）、
// 管家目录里近期的根会话与运行态，都从假宿主的记录里读出，推给打开的浮窗。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activate, deactivate } from '../../../plugins/space-butler/main.mjs';

const project = (id, name, { provider = 'empty', tags = [], disabledPlugins = [] } = {}) => ({ id, spec: { name, provider, tags, disabledPlugins }, status: {} });
const thread = (id, projectId, { title = id, archived = false, parent, at = 1, sequence = at } = {}) => ({
  id, createdAt: new Date(at * 1000).toISOString(), creationSequence: sequence,
  spec: { project: projectId, ...(parent ? { parent: { kind: 'coda/thread@1', id: parent } } : {}) }, status: { title, archived } });
const proposal = (id, input = {}, extra = {}) => ({ id, machine: 'm1', record: 'm1', kind: 'coda/machine@1', operation: 'create-project', state: 'pending',
  input: { provider: 'empty', name: '空间管家', tags: ['space-butler', 'coda-admin'], ...input }, ...extra });
const GOOD = project('p1', '管家', { tags: ['space-butler', 'coda-admin'] });

function host({ projects = [], threads = [], settings = {}, count = 0, actions = [], pages, branches = {}, invoke } = {}) {
  const records = { 'coda/project@1': new Map(projects.map(entry => [entry.id, entry])), 'coda/thread@1': new Map(threads.map(entry => [entry.id, entry])) };
  const watchers = new Map(), changes = [], calls = [], disposed = [];
  let views, onSettings, value = settings, countResult = count, queue = actions, listFailure = null;
  const coda = {
    views: { register: (id, provider) => { assert.equal(id, 'butler'); views = provider; } },
    settings: { get: async () => value, onChange: fn => { onSettings = fn; return { dispose: () => disposed.push('settings') }; } },
    list: async (kind, options) => {
      assert.deepEqual(options, { scope: 'local' });
      if (kind === 'coda/project@1' && listFailure) throw listFailure;
      return kind === 'coda/control@1' ? [{ id: 'm1' }] : [...records[kind].values()];
    },
    watch: async (name, fn, options) => {
      if (name !== 'threads') assert.deepEqual(options, { scope: 'local' });
      watchers.set(name, fn);
      return { dispose: () => disposed.push(name) };
    },
    query: async (ref, operation, input) => {
      if (ref.kind === 'coda/project@1') {
        assert.equal(operation, 'branches');
        const result = branches[ref.id];
        if (result instanceof Error) throw result;
        return result;
      }
      assert.deepEqual(ref, { kind: 'coda/control@1', id: 'm1' });
      if (operation === 'pending-count') { assert.deepEqual(input, {}); if (countResult instanceof Error) throw countResult; return countResult; }
      assert.equal(operation, 'actions');
      if (queue instanceof Error) throw queue;
      if (pages) { const at = Number(input.cursor ?? 0); return { actions: pages[at], ...(at + 1 < pages.length ? { next: String(at + 1) } : {}) }; }
      assert.deepEqual(input, { state: 'pending' });
      return { actions: queue };
    },
    call: async (ref, operation, input) => { calls.push({ ref, operation, input }); return invoke ? invoke() : { actionId: 'a1', state: 'pending' }; },
  };
  const open = () => {
    const page = { got: [], tell: null, close: null };
    views.open({ postMessage: message => page.got.push(message), onMessage: fn => { page.tell = fn; }, onClose: fn => { page.close = fn; } });
    return page;
  };
  return {
    coda, open, calls, disposed, changes,
    watched: (name, event) => watchers.get(name)(event),
    setting: next => { value = next; onSettings(next); },
    count: next => { countResult = next; },
    queue: next => { queue = next; },
    failList: error => { listFailure = error; },
    put: (kind, entry) => { records[kind].set(entry.id, entry); watchers.get(kind)({ type: 'ADDED', id: entry.id, entry }); },
  };
}
const started = async (options, t) => {
  const h = host(options);
  t.after(deactivate);
  await activate(h.coda);
  const page = h.open();
  page.tell({ type: 'hello' });
  return { h, page, state: () => page.got.filter(m => m.type === 'state').at(-1) };
};
const tick = () => new Promise(resolve => setImmediate(resolve));

test('settings are normalised and a change is pushed', async t => {
  const { h, state } = await started({ settings: { 'space-butler.agent': {}, 'space-butler.character': 'bogus', 'space-butler.project': '  ' } }, t);
  assert.equal(state().agent, null);
  assert.equal(state().character, 'pina');
  h.setting({ 'space-butler.agent': { agent: 'codex' }, 'space-butler.character': 'lumi', 'space-butler.project': ' p1 ' });
  assert.deepEqual(state().agent, { agent: 'codex' });
  assert.equal(state().character, 'lumi');
  assert.equal(state().project.id, 'p1', 'the setting is trimmed');
});

test('a configured directory is chosen, with the hints of what it lacks', async t => {
  const bare = project('p2', '随便', { provider: 'path' });
  const { h, state } = await started({ projects: [GOOD, bare], branches: { p2: { branches: [] } }, settings: { 'space-butler.project': 'p1' } }, t);
  assert.deepEqual(state().project, { status: 'ready', id: 'p1', name: '管家', missingAdmin: false, notEmpty: false });
  h.setting({ 'space-butler.project': 'p2' });
  await tick();
  assert.deepEqual(state().project, { status: 'ready', id: 'p2', name: '随便', missingAdmin: true, notEmpty: true }, 'a path without branches is not a Git repository');
});

test('a configured path directory that is a Git repository gets no hint, one still working none yet, one that errors the hint', async t => {
  const repo = project('g1', '仓库', { provider: 'path', tags: ['coda-admin'] });
  const { state } = await started({ projects: [repo], branches: { g1: { branches: [], default: 'main' } }, settings: { 'space-butler.project': 'g1' } }, t);
  await tick();
  assert.equal(state().project.notEmpty, false);
  deactivate();
  const busy = await started({ projects: [repo], branches: { g1: { branches: [], pending: true } }, settings: { 'space-butler.project': 'g1' } }, t);
  await tick();
  assert.equal(busy.state().project.notEmpty, false, 'no verdict while it is still being worked out');
  deactivate();
  const broken = await started({ projects: [repo], branches: { g1: new Error('not git') }, settings: { 'space-butler.project': 'g1' } }, t);
  await tick();
  assert.equal(broken.state().project.notEmpty, true);
  deactivate();
  const listed = await started({ projects: [repo], branches: { g1: { branches: ['main'] } }, settings: { 'space-butler.project': 'g1' } }, t);
  await tick();
  assert.equal(listed.state().project.notEmpty, false);
});

test('a configured directory that is gone is stale, never replaced by another', async t => {
  const { state } = await started({ projects: [GOOD], settings: { 'space-butler.project': 'gone' } }, t);
  assert.deepEqual(state().project, { status: 'stale', id: 'gone' });
});

test('with nothing configured the tagged empty directory is found, then the one named 空间管家', async t => {
  const named = project('p2', '空间管家', { tags: ['coda-admin'] });
  const off = project('p3', '关了', { tags: ['space-butler', 'coda-admin'], disabledPlugins: ['space-butler'] });
  const path = project('p4', '路径', { provider: 'path', tags: ['space-butler', 'coda-admin'] });
  const first = await started({ projects: [named, off, path, GOOD] }, t);
  assert.equal(first.state().project.id, 'p1');
  deactivate();
  const second = await started({ projects: [named, off, path] }, t);
  assert.deepEqual(second.state().project, { status: 'ready', id: 'p2', name: '空间管家', missingAdmin: false, notEmpty: false });
});

test('several candidates are listed, and the one the user picks is used', async t => {
  const other = project('p2', '管家二', { tags: ['space-butler', 'coda-admin'] });
  const { page, state } = await started({ projects: [GOOD, other] }, t);
  assert.deepEqual(state().project, { status: 'ambiguous', candidates: [{ id: 'p1', name: '管家' }, { id: 'p2', name: '管家二' }] });
  page.tell({ type: 'selectProject', id: 'nope' });
  assert.equal(state().project.status, 'ambiguous');
  page.tell({ type: 'selectProject', id: 'p2' });
  assert.equal(state().project.id, 'p2');
});

test('no directory is missing', async t => {
  const { state } = await started({ projects: [project('p9', '别的', { tags: ['coda-admin'] })] }, t);
  assert.deepEqual(state().project, { status: 'missing' });
});

test('prepare proposes the directory once, and the approved directory turns it ready', async t => {
  const { h, page, state } = await started({}, t);
  const prepared = () => page.got.filter(m => m.type === 'prepared').at(-1);
  page.tell({ type: 'prepareProject' });
  await tick();
  assert.deepEqual(h.calls, [{ ref: { kind: 'coda/control@1', id: 'm1' }, operation: 'invoke', input: {
    kind: 'coda/machine@1', id: 'm1', operation: 'create-project', input: { provider: 'empty', name: '空间管家', tags: ['space-butler', 'coda-admin'] },
    reason: '准备一个可使用控制面工具的管家会话目录', mode: 'propose' } }]);
  assert.deepEqual(prepared(), { type: 'prepared', result: 'pending', actionId: 'a1' });
  h.queue([proposal('a1')]);
  page.tell({ type: 'prepareProject' });
  await tick();
  assert.equal(h.calls.length, 1, 'already queued: not queued again');
  assert.deepEqual(prepared(), { type: 'prepared', result: 'pending', actionId: 'a1', reused: true });
  h.put('coda/project@1', GOOD);
  assert.equal(state().project.status, 'ready');
});

test('an action already queued by an earlier run is reused', async t => {
  const { h, page } = await started({ actions: [proposal('old')] }, t);
  page.tell({ type: 'prepareProject' });
  await tick();
  assert.equal(h.calls.length, 0);
  assert.deepEqual(page.got.at(-1), { type: 'prepared', result: 'pending', actionId: 'old', reused: true });
});

test('prepare reads the directories again first and does nothing when one is there', async t => {
  const { h, page } = await started({}, t);
  h.put('coda/project@1', GOOD);
  page.tell({ type: 'prepareProject' });
  await tick();
  assert.equal(h.calls.length, 0);
  assert.equal(page.got.at(-1).result, 'exists');
  assert.equal(page.got.at(-1).project.id, 'p1');
});

test('a refused or failed proposal is reported', async t => {
  const refused = await started({ invoke: () => { throw Object.assign(new Error('没有权限'), { code: 'forbidden' }); } }, t);
  refused.page.tell({ type: 'prepareProject' });
  await tick();
  assert.deepEqual(refused.page.got.at(-1), { type: 'prepared', result: 'rejected', error: { code: 'forbidden', message: '没有权限' } });
  deactivate();
  const broken = await started({ invoke: () => { throw new Error('断了'); } }, t);
  broken.page.tell({ type: 'prepareProject' });
  await tick();
  assert.equal(broken.page.got.at(-1).result, 'error');
  deactivate();
  const unknown = await started({ invoke: () => ({ state: 'completed' }) }, t);
  unknown.page.tell({ type: 'prepareProject' });
  await tick();
  assert.equal(unknown.page.got.at(-1).result, 'unknown');
});

test('the pending count tells 0 from unknown and is read again when the control record moves', async t => {
  const { h, state } = await started({ count: 0 }, t);
  assert.equal(state().pendingCount, 0);
  h.count({ count: 3 });
  h.watched('coda/control@1', { type: 'MODIFIED', id: 'm1' });
  await tick();
  assert.equal(state().pendingCount, 3);
  h.count(new Error('unsupported'));
  h.watched('coda/control@1', { type: 'MODIFIED', id: 'm1' });
  await tick();
  assert.equal(state().pendingCount, null, 'a failed read is unknown, not 0');
  h.count(-1);
  h.watched('coda/control@1', { type: 'MODIFIED', id: 'm1' });
  await tick();
  assert.equal(state().pendingCount, null);
  h.count(0);
  h.watched('coda/control@1', { type: 'MODIFIED', id: 'm1' });
  await tick();
  assert.equal(state().pendingCount, 0);
});

test('recent threads are the butler directory\'s live roots, newest five, with what runs', async t => {
  const threads = [
    thread('old', 'p1', { at: 1 }), thread('t2', 'p1', { at: 2 }), thread('t3', 'p1', { at: 3 }), thread('t4', 'p1', { at: 4 }),
    thread('t5', 'p1', { at: 5 }), thread('t6', 'p1', { at: 6, sequence: 7 }), thread('t6b', 'p1', { at: 6, sequence: 6 }),
    thread('gone', 'p1', { at: 9, archived: true }), thread('child', 'p1', { at: 9, parent: 't6' }), thread('elsewhere', 'p2', { at: 9 }),
  ];
  const { h, state } = await started({ projects: [GOOD], threads }, t);
  assert.deepEqual(state().threads.map(row => row.id), ['t6', 't6b', 't5', 't4', 't3']);
  assert.equal(state().working, false);
  h.watched('threads', { type: 'ADDED', id: 't5', object: { id: 't5', turn: 'x', needsAction: true, title: '' } });
  assert.deepEqual(state().threads[2], { id: 't5', title: 't5', running: true, needsAction: true });
  assert.equal(state().working, true);
  h.put('coda/thread@1', thread('t7', 'p1', { at: 10, title: '新的' }));
  assert.equal(state().threads[0].id, 't7');
  h.watched('coda/thread@1', { type: 'DELETED', id: 't7' });
  assert.equal(state().threads[0].id, 't6');
  h.watched('threads', { type: 'DELETED', id: 't5' });
  assert.equal(state().working, false);
});

test('without a butler directory there are no threads, and stopping lets every subscription go', async t => {
  const h = host({ threads: [thread('t1', 'p1')] });
  await activate(h.coda);
  const page = h.open();
  page.tell({ type: 'hello' });
  assert.deepEqual(page.got.at(-1).threads, []);
  deactivate();
  assert.deepEqual(h.disposed.sort(), ['coda/control@1', 'coda/project@1', 'coda/thread@1', 'settings', 'threads']);
  const told = page.got.length;
  h.setting({ 'space-butler.character': 'miyu' });
  assert.equal(page.got.length, told, 'nothing is pushed after stopping');
});

test('a queue that does not show our own action does not let it be proposed twice, until the queue is empty again', async t => {
  const { h, page } = await started({ count: 0 }, t);
  const prepare = async () => { page.tell({ type: 'prepareProject' }); await tick(); return page.got.at(-1); };
  assert.deepEqual(await prepare(), { type: 'prepared', result: 'pending', actionId: 'a1' });
  h.count(1);
  h.watched('coda/control@1', { type: 'MODIFIED', id: 'm1' });
  await tick();
  assert.deepEqual(await prepare(), { type: 'prepared', result: 'pending', actionId: 'a1', reused: true }, 'the host listed nothing: ours is remembered');
  assert.equal(h.calls.length, 1);
  h.count(0);
  h.watched('coda/control@1', { type: 'MODIFIED', id: 'm1' });
  await tick();
  assert.deepEqual(await prepare(), { type: 'prepared', result: 'pending', actionId: 'a1' });
  assert.equal(h.calls.length, 2, 'nothing waits any more: proposed again');
  h.count(1);
  h.watched('coda/control@1', { type: 'MODIFIED', id: 'm1' });
  await tick();
  page.tell({ type: 'prepareProject', force: true });
  await tick();
  assert.equal(h.calls.length, 3, 'forced');
});

test('only our own proposal in the queue is reused, wherever its page is', async t => {
  const others = [proposal('x1', { provider: 'path' }), proposal('x2', { tags: ['coda-admin'] }), proposal('x3', { name: '别的' }),
    proposal('x4', {}, { machine: 'm2' }), proposal('x5', {}, { state: 'running' }), { ...proposal('x6'), operation: 'set-plugin-tags' }];
  const { h, page } = await started({ pages: [others, [proposal('mine')]] }, t);
  page.tell({ type: 'prepareProject' });
  await tick();
  assert.equal(h.calls.length, 0);
  assert.deepEqual(page.got.at(-1), { type: 'prepared', result: 'pending', actionId: 'mine', reused: true });
  deactivate();
  const none = await started({ pages: [others, others.slice(0, 1)] }, t);
  none.page.tell({ type: 'prepareProject' });
  await tick();
  assert.equal(none.h.calls.length, 1, 'a look-alike is not ours');
});

test('a directory list that cannot be read again keeps what is known and tells the page', async t => {
  const { h, page, state } = await started({ projects: [GOOD] }, t);
  assert.equal(state().project.status, 'ready');
  h.failList(Object.assign(new Error('忙'), { code: 'busy' }));
  page.tell({ type: 'prepareProject' });
  await tick();
  assert.deepEqual(page.got.at(-1), { type: 'prepared', result: 'error', error: { code: 'busy', message: '读不到本机的目录：忙' } });
  assert.equal(h.calls.length, 0);
  assert.equal(state().project.status, 'ready', 'the known directories stay');
});

test('a second press before the new count has been heard reads it afresh and does not queue again', async t => {
  const { h, page } = await started({ count: 0 }, t);
  const prepare = async () => { page.tell({ type: 'prepareProject' }); await tick(); return page.got.at(-1); };
  assert.equal((await prepare()).actionId, 'a1');
  h.count(1);
  assert.deepEqual(await prepare(), { type: 'prepared', result: 'pending', actionId: 'a1', reused: true }, 'the count held in memory is still the old 0');
  h.count(new Error('unsupported'));
  assert.equal((await prepare()).reused, true, 'an unknown count is not an empty queue');
  assert.equal(h.calls.length, 1);
  h.count(0);
  assert.equal((await prepare()).reused, undefined);
  assert.equal(h.calls.length, 2, 'the queue is empty: proposed again');
});

test('a path directory judged not Git is looked at again when the page opens', async t => {
  const repo = project('g1', '仓库', { provider: 'path', tags: ['coda-admin'] });
  const branches = { g1: { branches: [] } };
  const { page, state } = await started({ projects: [repo], branches, settings: { 'space-butler.project': 'g1' } }, t);
  await tick();
  assert.equal(state().project.notEmpty, true);
  branches.g1 = { branches: ['main'] };
  page.tell({ type: 'hello' });
  await tick();
  assert.equal(state().project.notEmpty, false);
});
