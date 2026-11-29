// 研究记忆：在本机登记一条 memory/engine@1 记录，处理六个工具；工具只允许本机的会话调用，按会话工作区的项目 ID 定位记忆（存在插件状态目录里，同一项目的会话共用）。
// 这里只做宿主适配：发布记录、本机来源校验、工作区解析、把六个工具路由到 lib/service.mjs。不碰文件系统，不订阅任何事件。
import { hostname } from 'node:os';
import { isAbsolute } from 'node:path';
import { OPERATIONS } from './lib/definitions.mjs';
import * as service from './lib/service.mjs';
import { readMachineSettings, readSettings, writeMachineSettings } from './lib/settings.mjs';

const ENGINE = 'memory/engine@1', MACHINE = 'coda/machine@1', THREAD = 'coda/thread@1', KEY = 'local';
const RETRY_FIRST = 5_000, RETRY_MAX = 300_000;

const report = what => error => console.error(`研究记忆：${what}：${error?.message ?? error}`);
const disposables = [];

// `schedule`、`cancel` 只为测试里不真等：重试的计时器可以换掉。
export async function activate(coda, { schedule = setTimeout, cancel = clearTimeout } = {}) {
  const stateDir = coda.plugin.state, knownProjects = new Set();
  let settings = readSettings(readMachineSettings(stateDir)), machineId = null, machineName = null;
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
          await coda.replace(ENGINE, [{ key: KEY, spec: { name: machineName || hostname(), status: '就绪', projects: knownProjects.size }, status: { ready: true } }]);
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
  // 机器层设置串行落盘：先写成功才换内存里的设置，写失败就沿用上一份并记日志，内存与落盘始终是同一版本。
  const save = raw => {
    const next = readSettings(raw);
    saving = saving.then(async () => {
      if (stopped) return;
      try {
        await writeMachineSettings(stateDir, next);
        settings = next;
      } catch (error) { report('保存机器层设置失败，沿用上一份设置')(error); }
    });
    return saving;
  };
  const publishLater = () => { pending = true; if (started && timer === null) flush(); };

  // 调用方的机器号和本机号都必须已知且相等；任何一个缺失都拒绝，且发生在查工作区、读写文件之前。
  const requireLocal = async ctx => {
    const caller = ctx?.caller?.machine;
    const forbidden = () => coda.error('forbidden', '记忆引擎只允许本机的会话调用', { effects: 'none' });
    if (typeof caller !== 'string' || !caller) throw forbidden();
    let id = machineId;
    if (!id) {
      try { id = (await coda.list(MACHINE, { scope: 'local' })).find(entry => entry?.local)?.id; }
      catch { throw forbidden(); }
    }
    if (id !== caller) throw forbidden();
  };
  const workspaceOf = async ctx => {
    const parent = ctx?.caller?.parent;
    if (parent?.kind !== THREAD || typeof parent.id !== 'string' || !parent.id) {
      throw coda.error('no_session', '记忆工具需要会话的工作区来定位研究仓', { effects: 'none' });
    }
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
    await requireLocal(ctx);
    const { path, projectId } = await workspaceOf(ctx);
    if (!knownProjects.has(projectId)) {
      knownProjects.add(projectId);
      publishLater();
    }
    if (input === null) throw coda.error('invalid_argument', '参数必须是对象', { effects: 'none' });
    try {
      return await service[operation]({ projectId, repoDir: path, stateDir, settings }, input);
    } catch (error) {
      // 业务层的错误码（definitions.mjs 的 fail）原样透传给调用方；别的错误照常抛出。
      throw /^[a-z_]+$/.test(error?.code ?? '') && !error.effects ? coda.error(error.code, error.message) : error;
    }
  };
  for (const operation of OPERATIONS) disposables.push(coda.handle(ENGINE, operation, handle(operation)));

  disposables.push(coda.settings.onChange(next => {
    notified = true;
    return save(next);
  }));
  const snapshot = await coda.settings.get();
  if (!notified) await save(snapshot);
  else await saving;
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
