// 空间管家的模块（Coda 的 docs/plugins.md「插件宿主」）。浮窗（视图 butler）开着时，它向每个打开的浮窗推同一份状态：
// 设置（所用 Agent、悬浮角色）、本机的管家目录（自动定位，找不到时一键准备）、本机控制面的待签数（0 与未知分开）、
// 管家目录里近期的根会话（至多 5 条）与有没有管家会话在运行。只看本机：本机的目录、会话与控制面记录。

const PROJECT = 'coda/project@1', THREAD = 'coda/thread@1', CONTROL = 'coda/control@1', MACHINE = 'coda/machine@1';
const PLUGIN = 'space-butler', ADMIN = 'coda-admin', NAME = '空间管家';
const CHARACTERS = ['pina', 'miyu', 'codi', 'lumi'];
const RECENT = 5, LOCAL = { scope: 'local' };

export const agentOf = value => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length ? value : null;
export const characterOf = value => CHARACTERS.includes(value) ? value : 'pina';
export const projectIdOf = value => typeof value === 'string' ? value.trim() : '';

// 管家目录：配置了就认配置的（不存在是 stale，不悄悄换一个）；留空时先找带 space-butler 与 coda-admin 的空目录，再找名为「空间管家」
// 且带 coda-admin 的空目录；一个就选中，多个交给用户按名称选（chosen 是他选过的），都没有是 missing。
// git 是手配的路径目录是不是 Git 仓库的已知结果（目录 ID → 布尔）；还不知道的不提示。
export function locateProject(projects, configured, chosen = null, git = new Map()) {
  const tags = entry => entry.spec?.tags ?? [];
  if (configured) {
    const entry = projects.find(each => each.id === configured);
    if (!entry) return { status: 'stale', id: configured };
    return { status: 'ready', id: entry.id, name: entry.spec?.name ?? '',
      missingAdmin: !tags(entry).includes(ADMIN), notEmpty: entry.spec?.provider !== 'empty' && git.get(entry.id) === false };
  }
  const usable = projects.filter(entry => entry.spec?.provider === 'empty' && tags(entry).includes(ADMIN) && !(entry.spec?.disabledPlugins ?? []).includes(PLUGIN));
  const found = [usable.filter(entry => tags(entry).includes(PLUGIN)), usable.filter(entry => entry.spec?.name === NAME)].find(list => list.length);
  if (!found) return { status: 'missing' };
  const entry = found.length === 1 ? found[0] : found.find(each => each.id === chosen);
  if (entry) return { status: 'ready', id: entry.id, name: entry.spec?.name ?? '', missingAdmin: false, notEmpty: false };
  return { status: 'ambiguous', candidates: found.map(each => ({ id: each.id, name: each.spec?.name ?? '' })) };
}

// 管家目录里未归档的根会话，新的在前；running 与 needsAction 来自会话的运行态（`threads`），没有就是都没有。
export function butlerThreads(threads, runtime, projectId) {
  const mine = projectId ? threads.filter(entry => entry.spec?.project === projectId && !entry.spec?.parent && !entry.status?.archived) : [];
  const at = entry => Date.parse(entry.createdAt) || 0;
  mine.sort((a, b) => at(b) - at(a) || (b.creationSequence ?? 0) - (a.creationSequence ?? 0));
  const rows = mine.map(entry => ({ id: entry.id, title: entry.status?.title || runtime.get(entry.id)?.title || '一个会话',
    running: Boolean(runtime.get(entry.id)?.turn), needsAction: runtime.get(entry.id)?.needsAction === true }));
  return { threads: rows.slice(0, RECENT), working: rows.some(row => row.running) };
}

// 待签数：非负整数才算数，别的都是未知（null），绝不当成 0。
export const countOf = result => {
  const count = typeof result === 'number' ? result : result?.count ?? result?.pending ?? result?.pendingCount;
  return Number.isInteger(count) && count >= 0 ? count : null;
};

const actionsOf = result => Array.isArray(result) ? result : result?.actions ?? result?.result?.actions ?? [];
// 本机上排着的、正是我们要的那条提议：新建名为「空间管家」、带两个标签的空目录。
const isProposal = (action, machineId) => action?.state === 'pending' && action.machine === machineId && action.record === machineId
  && action.kind === MACHINE && action.operation === 'create-project' && action.input?.provider === 'empty' && action.input.name === NAME
  && [PLUGIN, ADMIN].every(tag => action.input.tags?.includes(tag));
const apply = (map, { type, id, entry }) => { if (type === 'DELETED') map.delete(id); else if (entry) map.set(id, entry); };

let stop = null;

export async function activate(coda) {
  const views = new Set(), disposables = [];
  const projects = new Map(), threads = new Map(), runtime = new Map();
  let settings = { agent: null, character: 'pina', project: '' };
  const git = new Map(), probing = new Set();
  let chosen = null, machineId = null, pendingCount = null, countRun = 0, proposed = null, preparing = null, stopped = false;
  let state = null;

  const snapshot = () => {
    const project = locateProject([...projects.values()], settings.project, chosen, git);
    return { agent: settings.agent, character: settings.character, project, pendingCount,
      ...butlerThreads([...threads.values()], runtime, project.status === 'ready' ? project.id : null) };
  };
  // 手配的路径目录是不是 Git 仓库：有分支或默认分支就是；还在算（pending）的不下结论，报错算不是。
  const probeGit = (entry, again = false) => {
    if (entry?.spec?.provider !== 'path' || (git.has(entry.id) && !(again && git.get(entry.id) === false)) || probing.has(entry.id)) return;
    probing.add(entry.id);
    coda.query({ kind: PROJECT, id: entry.id }, 'branches', {}).then(
      result => result?.pending ? null : Boolean(result?.branches?.length || result?.default), () => false,
    ).then(verdict => {
      probing.delete(entry.id);
      if (verdict === null || stopped) return;
      git.set(entry.id, verdict);
      update();
    });
  };
  const update = () => {
    if (stopped) return;
    probeGit(projects.get(settings.project));
    const next = snapshot();
    if (next.project.status !== 'missing') proposed = null;
    if (JSON.stringify(next) === JSON.stringify(state)) return;
    state = next;
    for (const view of views) view.postMessage({ type: 'state', ...state });
  };
  const watch = async (name, fn, options) => {
    const watcher = await coda.watch(name, fn, options);
    if (stopped) { watcher.dispose(); return; }
    disposables.push(watcher);
  };
  const readProjects = async () => {
    const entries = await coda.list(PROJECT, LOCAL);
    projects.clear();
    for (const entry of entries) projects.set(entry.id, entry);
  };

  // 手配的路径目录先前判过非 Git 的，浮窗重开或重新选定时再查一次（它可能后来 git init 了）；新结果回来前沿用旧的。
  const recheckGit = () => probeGit(projects.get(settings.project), true);
  const readSettings = values => {
    settings = { agent: agentOf(values['space-butler.agent']), character: characterOf(values['space-butler.character']), project: projectIdOf(values['space-butler.project']) };
    recheckGit();
    update();
  };
  const control = () => ({ kind: CONTROL, id: machineId });

  // 一次只有最新一次查询的结果算数；查询失败或后端不支持就是未知。
  const refreshCount = async () => {
    if (!machineId) return;
    const run = ++countRun;
    let count = null;
    try { count = countOf(await coda.query(control(), 'pending-count', {})); } catch {}
    if (run !== countRun) return;
    pendingCount = count;
    update();
  };

  // 待签列表一页页读（next 是下一页的游标），读到那条提议或读完。
  const queuedProposal = async () => {
    let cursor;
    do {
      const page = await coda.query(control(), 'actions', { state: 'pending', ...(cursor ? { cursor } : {}) });
      const found = actionsOf(page).find(action => isProposal(action, machineId));
      if (found) return found.id;
      cursor = page?.next;
    } while (cursor);
    return null;
  };

  const prepareProject = async (force) => {
    try { await readProjects(); } catch (error) {
      return { result: 'error', error: { code: error?.code ?? 'error', message: `读不到本机的目录：${error?.message ?? error}` } };
    }
    update();
    const located = snapshot().project;
    if (located.status !== 'missing') return { result: located.status === 'stale' ? 'stale' : 'exists', project: located };
    if (!machineId) return { result: 'error', error: { code: 'unavailable', message: '本机的控制面还没就绪' } };
    // 宿主未必让待签列表认出插件自己发起的项，所以刚排进去的那条记在 proposed 里，待签队列清空（0）、目录出现或强制才放弃它。
    if (force) proposed = null;
    let queued = null;
    try { queued = await queuedProposal(); } catch {}
    if (!queued && proposed) {
      // 内存里的待签数可能还是入队前的旧值：现查一次，明确为 0 才算队列清空，可以重提；查不到当作还在排着。
      let fresh = null;
      try { fresh = countOf(await coda.query(control(), 'pending-count', {})); } catch {}
      if (fresh === 0) proposed = null;
      queued = proposed;
    }
    if (queued) return { result: 'pending', actionId: queued, reused: true };
    let called;
    try {
      called = await coda.call(control(), 'invoke', { kind: MACHINE, id: machineId, operation: 'create-project',
        input: { provider: 'empty', name: NAME, tags: [PLUGIN, ADMIN] }, reason: '准备一个可使用控制面工具的管家会话目录', mode: 'propose' });
    } catch (error) {
      return { result: error?.code === 'forbidden' ? 'rejected' : 'error', error: { code: error?.code ?? 'error', message: error?.message ?? String(error) } };
    }
    if (called?.state === 'pending' && called.actionId) { proposed = called.actionId; return { result: 'pending', actionId: proposed }; }
    return { result: 'unknown', error: { code: 'unknown', message: '控制面没有给出明确的结果，请到控制面页确认' } };
  };

  coda.views.register('butler', {
    open(view) {
      views.add(view);
      view.onClose(() => views.delete(view));
      view.onMessage(async message => {
        if (message?.type === 'hello') { recheckGit(); update(); view.postMessage({ type: 'state', ...state }); }
        else if (message?.type === 'selectProject') {
          if (typeof message.id === 'string' && projects.has(message.id)) { chosen = message.id; update(); }
        } else if (message?.type === 'prepareProject') {
          preparing ??= prepareProject(message.force === true).finally(() => { preparing = null; });
          view.postMessage({ type: 'prepared', ...await preparing });
        }
      });
    },
  });

  disposables.push(coda.settings.onChange(readSettings));
  readSettings(await coda.settings.get());

  await readProjects();
  await watch(PROJECT, event => { apply(projects, event); git.delete(event.id); update(); }, LOCAL);

  for (const entry of await coda.list(THREAD, LOCAL)) threads.set(entry.id, entry);
  await watch(THREAD, event => { apply(threads, event); update(); }, LOCAL);
  await watch('threads', ({ type, id, object }) => { if (type === 'DELETED') runtime.delete(id); else runtime.set(id, object); update(); });

  machineId = (await coda.list(CONTROL, LOCAL))[0]?.id ?? null;
  await watch(CONTROL, ({ type, id }) => { if (type !== 'DELETED') machineId = id; refreshCount(); }, LOCAL);
  await refreshCount();
  update();

  stop = () => {
    stopped = true;
    for (const disposable of disposables.splice(0)) disposable.dispose();
    views.clear();
  };
}

export function deactivate() { stop?.(); stop = null; }
