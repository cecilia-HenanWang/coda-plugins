// 研究记忆：在本机登记一条 memory/engine@1 记录，处理六个工具；按会话工作区的项目 ID 定位记忆（存在插件状态目录里，同一项目的会话共用）。
// 本机的会话省略 target 与 project 即用自己的工作区。空间里别的机器上的会话经 target 指到这条记录、再用 project 指明持有机上的项目时，
// 只有持有方在设置 memory.shared 里开放的研究仓放行：每次调用都读当时的设置，调用方给的 project、记录里公布的列表都不算授权，撤销立即生效。
// 开放的仓由持有端的本机调用准备（检查并导入旧仓内记忆、建空日志，见 lib/service.mjs）：开放当下按已生效的那份设置对已知会话补做一次，之后本机每次调用都会补；共享调用只按项目 ID 读写。
// 这里只做宿主适配：发布记录、来源与授权校验、工作区解析、把六个工具路由到 lib/service.mjs。不碰文件系统，不订阅任何事件。
import { hostname } from 'node:os';
import { isAbsolute } from 'node:path';
import { OPERATIONS } from './lib/definitions.mjs';
import { safeProjectId } from './lib/queue.mjs';
import * as service from './lib/service.mjs';
import { readMachineSettings, readSettings, writeMachineSettings } from './lib/settings.mjs';

const ENGINE = 'memory/engine@1', MACHINE = 'coda/machine@1', THREAD = 'coda/thread@1', KEY = 'local';
const RETRY_FIRST = 5_000, RETRY_MAX = 300_000;

// memory.shared：一行一个 { project: 持有机上的项目 ID, name: 仓名 }。ID 编不成状态目录名的行丢掉，同 ID 取第一行，仓名留空用 ID。
function readShared(raw = {}) {
  const rows = Array.isArray(raw['memory.shared']) ? raw['memory.shared'] : [], seen = new Set(), shared = [];
  for (const row of rows) {
    const project = typeof row?.project === 'string' ? row.project.trim() : '', name = typeof row?.name === 'string' ? row.name.trim() : '';
    try { safeProjectId(project); } catch { continue; }
    if (!seen.has(project)) shared.push({ project, name: name || project });
    seen.add(project);
  }
  return shared;
}
// 结果带回项目 ID：wake 总带（持有方由此知道要填进 memory.shared 的 ID）；共享调用另把它写进续调用的 next 与压缩提示的 nap，
// 调用方照抄它们就不会丢项目（target 由调用方照旧给）。
const tag = (operation, result, project, remote) => ({
  ...result,
  ...operation === 'wake' && { project },
  ...remote && result.next && { next: { ...result.next, project } },
  ...remote && result.nap && { nap: { ...result.nap, project, instruction: `${result.nap.instruction} 这是共享的远程记忆：提交时只传 target（与本次调用相同）、project=${project}、block、summary 四项，不要把整个 nap 对象传回。` } },
});

const report = what => error => console.error(`研究记忆：${what}：${error?.message ?? error}`);
const disposables = [];

// `schedule`、`cancel` 只为测试里不真等：重试的计时器可以换掉。
export async function activate(coda, { schedule = setTimeout, cancel = clearTimeout, regexMs, clock } = {}) {
  const stateDir = coda.plugin.state, knownProjects = new Set(), sessions = new Map();
  let settings = readSettings(readMachineSettings(stateDir)), shared = [], offered = [], deferred = false, machineId = null, machineName = null;
  let started = false, stopped = false, pending = false, publishing = null, timer = null, delay = RETRY_FIRST, notified = false;
  let saving = Promise.resolve();
  disposables.push({ dispose() {
    stopped = true;
    if (timer !== null) cancel(timer);
    timer = null;
    return Promise.all([saving, publishing]);
  } });

  // 只有一个待发布状态：发布时读的是当时最新的机器名和项目数；失败按退避重试。引擎没有外部依赖，登记了就是就绪。
  const flush = () => {
    if (!publishing) publishing = Promise.resolve().then(publish);
    return publishing;
  };
  async function publish() {
    try {
      while (pending && !stopped) {
        pending = false;
        try {
          await coda.replace(ENGINE, [{ key: KEY, spec: { name: machineName || hostname(), status: '就绪', projects: knownProjects.size, ...shared.length && { repos: JSON.stringify(shared.map(({ name, project }) => ({ name, project }))) } }, status: { ready: true } }]);
          delay = RETRY_FIRST;
        } catch (error) {
          pending = true;
          report('登记记录失败')(error);
          if (!stopped && timer === null) {
            timer = schedule(() => { timer = null; return flush(); }, delay);
            delay = Math.min(delay * 2, RETRY_MAX);
          }
          return;
        }
      }
    } finally { publishing = null; }
  }
  // 每份设置串行处理：先落盘机器层设置，写成功才换内存里的设置（内存与落盘始终是同一版本），再按宿主这份 memory.shared 发布开放列表、准备新开放的仓。
  // 落盘失败不影响发布（发现与放行都以宿主的 memory.shared 为准），但 memoryDir 与生效的不同时推迟一切准备（deferred）：
  // 不拿旧目录为还没准备的仓建空日志遮住旧记忆；宿主再存一次同样的设置、落盘成功后，补做推迟的准备。
  const save = raw => {
    const next = readSettings(raw);
    saving = saving.then(async () => {
      if (stopped) return;
      try {
        await writeMachineSettings(stateDir, next);
        settings = next;
      } catch (error) { report('保存机器层设置失败，沿用上一份设置')(error); }
      deferred = next.memoryDir !== settings.memoryDir;
      await share(raw);
    });
    return saving;
  };
  const publishLater = () => { pending = true; if (started && timer === null) flush(); };

  // 调用方的机器号和本机号都必须已知；任何一个缺失都拒绝，且发生在查工作区、读写文件之前。返回调用是否来自别的机器。
  const isRemote = async ctx => {
    const caller = ctx?.caller?.machine;
    const forbidden = () => coda.error('forbidden', '记忆引擎只允许本机的会话调用', { effects: 'none' });
    if (typeof caller !== 'string' || !caller) throw forbidden();
    let id = machineId;
    if (!id) {
      try { id = (await coda.list(MACHINE, { scope: 'local' })).find(entry => entry?.local)?.id; }
      catch { throw forbidden(); }
    }
    if (!id) throw forbidden();
    return id !== caller;
  };
  // 别的机器的调用：project 必须是此刻设置里开放着的；forget 只在持有机本机用。未开放、已撤销、没给 project 都是同一个拒绝。
  const requireShared = async (operation, project) => {
    const forbidden = () => coda.error('forbidden', '这个研究仓没有对空间开放，或开放已撤销', { effects: 'none' });
    if (typeof project !== 'string' || !readShared(await coda.settings.get()).some(row => row.project === project)) throw forbidden();
    if (operation === 'forget') throw coda.error('forbidden', 'forget 只能在持有机本机使用', { effects: 'none' });
  };
  const sessionOf = (ctx, what) => {
    const parent = ctx?.caller?.parent;
    if (parent?.kind !== THREAD || typeof parent.id !== 'string' || !parent.id) {
      throw coda.error('no_session', `记忆工具需要会话${what}`, { effects: 'none' });
    }
    return parent;
  };
  const workspaceOf = async parent => {
    let workspace;
    try { workspace = await coda.query(parent, 'workspace'); }
    catch (error) {
      if (error?.code === 'not_found' || error?.code === 'no_session') {
        throw coda.error('no_session', '找不到调用记忆工具的会话', { effects: 'none' });
      }
      throw coda.error('workspace_unavailable', `无法取得会话的工作区（${error?.message ?? error}）`, { effects: 'none' });
    }
    const { path, project, state } = workspace ?? {};
    if (state !== 'ready' || typeof path !== 'string' || !isAbsolute(path) || typeof project?.id !== 'string' || !project.id) {
      throw coda.error('workspace_unavailable', `会话的工作区缺少就绪的检出目录或项目（${state ?? '未知'}）`, { effects: 'none' });
    }
    return { path, projectId: project.id };
  };
  const handle = operation => async (input, ctx) => {
    const remote = await isRemote(ctx);
    let path = null, projectId;
    if (remote) {
      await requireShared(operation, input?.project);
      sessionOf(ctx, '来源');
      projectId = input.project;
    } else {
      if (input?.project !== undefined) throw coda.error('invalid_argument', '本机的会话省略 target 与 project，作用于当前项目', { effects: 'none' });
      const parent = sessionOf(ctx, '的工作区来定位研究仓');
      ({ path, projectId } = await workspaceOf(parent));
      sessions.set(projectId, parent);
    }
    if (!knownProjects.has(projectId)) {
      knownProjects.add(projectId);
      publishLater();
    }
    if (input === null) throw coda.error('invalid_argument', '参数必须是对象', { effects: 'none' });
    const { project, ...rest } = input;
    try {
      return tag(operation, await service[operation]({ projectId, repoDir: path, stateDir, settings, ...remote ? { remote, regexMs, clock, signal: ctx.signal } : { prepare: !deferred && shared.some(row => row.project === projectId) } }, rest), projectId, remote);
    } catch (error) {
      // 业务层的错误码（definitions.mjs 的 fail）原样透传给调用方；别的错误照常抛出。
      throw /^[a-z_]+$/.test(error?.code ?? '') && !error.effects ? coda.error(error.code, error.message) : error;
    }
  };
  for (const operation of OPERATIONS) disposables.push(coda.handle(ENGINE, operation, handle(operation)));

  // 公布的开放列表随设置变；它只供发现，放行不看它。
  // 新开放的仓：用记得的本机会话现查它此刻的工作区，项目身份对得上才补做准备（会话没了、工作区换了项目就不做，等本机下一次调用）。
  const prepare = async project => {
    const parent = sessions.get(project);
    if (!parent) return;
    try {
      const { path, projectId } = await workspaceOf(parent);
      if (projectId === project) await service.wake({ projectId, repoDir: path, stateDir, settings, prepare: true }, {});
    } catch (error) { report(`准备开放的研究仓 ${project} 失败，等本机的下一次调用`)(error); }
  };
  // offered 是上一次按生效设置准备过的开放列表：推迟期间不前进，恢复后新开放的仓仍算「新」。
  const share = raw => {
    const next = readShared(raw);
    if (JSON.stringify(next) !== JSON.stringify(shared)) {
      shared = next;
      publishLater();
    }
    if (deferred) return;
    const added = next.filter(row => !offered.some(old => old.project === row.project));
    offered = next;
    return Promise.all(added.map(row => prepare(row.project)));
  };
  disposables.push(coda.settings.onChange(next => {
    notified = true;
    return save(next);
  }));
  const snapshot = await coda.settings.get();
  if (!notified) save(snapshot);
  await saving;
  if (stopped) return;
  try {
    const watcher = await coda.watch(MACHINE, ({ type, entry }) => {
      if (stopped || entry?.local === false) return;
      machineId = type === 'DELETED' ? null : entry?.id ?? null;
      machineName = type === 'DELETED' ? null : entry?.spec?.name ?? null;
      publishLater();
    }, { scope: 'local' });
    if (stopped) { watcher.dispose(); return; }
    disposables.push(watcher);
  } catch (error) { report('读不到本机的机器名，用主机名')(error); }
  started = true;
  pending = true;
  await flush();
}

export async function deactivate() {
  await Promise.all(disposables.splice(0).map(disposable => disposable.dispose()));
}
