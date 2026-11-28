// 研究记忆：在本机登记一条 memory/engine@1 记录，处理六个工具；工具只允许本机的会话调用，按会话的工作区定位研究仓。
// 这里只做宿主适配：发布记录、本机来源校验、工作区解析、把六个工具路由到 lib/service.mjs。不碰文件系统，不订阅任何事件。
import { hostname } from 'node:os';
import { OPERATIONS } from './lib/definitions.mjs';
import * as service from './lib/service.mjs';
import { readSettings, writeMachineSettings } from './lib/settings.mjs';

const ENGINE = 'memory/engine@1', MACHINE = 'coda/machine@1', THREAD = 'coda/thread@1', KEY = 'local';
const RETRY_FIRST = 5_000, RETRY_MAX = 300_000;

const report = what => error => console.error(`研究记忆：${what}：${error?.message ?? error}`);
let disposables = [];

// `schedule`、`cancel` 只为测试里不真等：重试的计时器可以换掉。
export async function activate(coda, { schedule = setTimeout, cancel = clearTimeout } = {}) {
  const stateDir = coda.plugin.state, knownProjects = new Map();
  let settings = readSettings(), machineId = null, machineName = null;
  let started = false, stopped = false, pending = false, inFlight = false, timer = null, delay = RETRY_FIRST, notified = false;
  disposables.push({ dispose() { stopped = true; cancel(timer); timer = null; } });

  // 只有一个待发布状态：发布时读的是当时最新的机器名和项目数；失败按退避重试。引擎没有外部依赖，登记了就是就绪。
  const flush = async () => {
    if (inFlight) return;
    inFlight = true;
    try {
      while (pending && !stopped) {
        pending = false;
        try {
          await coda.replace(ENGINE, [{ key: KEY, spec: { name: machineName || hostname(), status: '就绪', projects: knownProjects.size }, status: { ready: true } }]);
          delay = RETRY_FIRST;
        } catch (error) {
          pending = true;
          report('登记记录失败')(error);
          if (!stopped && !timer) {
            timer = schedule(() => { timer = null; flush(); }, delay);
            delay = Math.min(delay * 2, RETRY_MAX);
          }
          return;
        }
      }
    } finally { inFlight = false; }
  };
  // 机器层设置串行落盘：先写成功才换内存里的设置，写失败就沿用上一份并记日志，内存与落盘始终是同一版本。
  let saving = Promise.resolve();
  const save = next => (saving = saving.then(async () => {
    if (stopped) return false;
    try { await writeMachineSettings(stateDir, next); return true; } catch (error) { report('保存机器层设置失败，沿用上一份设置')(error); return false; }
  }));
  const publishLater = () => { pending = true; if (started && !timer) flush(); };

  // 调用方的机器号和本机号都必须已知且相等；任何一个缺失都拒绝，且发生在查工作区、读写文件之前。
  const requireLocal = async ctx => {
    const caller = ctx?.caller?.machine;
    let id = caller ? machineId : null;
    if (caller && !id) {
      try { id = (await coda.list(MACHINE, { scope: 'local' })).find(entry => entry?.local)?.id; } catch {}
    }
    if (!caller || id !== caller) throw coda.error('forbidden', '记忆引擎只允许本机的会话调用', { effects: 'none' });
  };
  const workspaceOf = async ctx => {
    const parent = ctx?.caller?.parent;
    if (parent?.kind !== THREAD || !parent.id) throw coda.error('no_session', '记忆工具只能在会话里调用：要靠会话的工作区找到研究仓', { effects: 'none' });
    const { path, project, state } = await coda.query(parent, 'workspace');
    if (state !== 'ready' || !path || !project?.id) throw coda.error('workspace_unavailable', `会话的工作区还没就绪（${state ?? '未知'}）`, { effects: 'none' });
    return { path, projectId: project.id };
  };
  const handle = operation => async (input, ctx) => {
    await requireLocal(ctx);
    const { path, projectId } = await workspaceOf(ctx);
    if (knownProjects.get(projectId) !== path) {
      const added = !knownProjects.has(projectId);
      knownProjects.set(projectId, path);
      if (added) publishLater();
    }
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
    const parsed = readSettings(next);
    // 记录的内容不依赖设置，所以设置变了不用重新发布。
    save(parsed).then(saved => { if (saved) settings = parsed; });
  }));
  const snapshot = await coda.settings.get();
  // 启动时还没有上一份有效设置，直接用快照；落盘失败只记日志。
  if (!notified) { settings = readSettings(snapshot); await save(settings); } else await saving;
  try {
    disposables.push(await coda.watch(MACHINE, ({ type, entry }) => {
      machineId = type === 'DELETED' ? null : entry?.id ?? null;
      machineName = type === 'DELETED' ? null : entry?.spec?.name ?? null;
      publishLater();
    }, { scope: 'local' }));
  } catch (error) { report('读不到本机的机器名，用主机名')(error); }
  started = true;
  pending = true;
  await flush();
}

export function deactivate() {
  for (const disposable of disposables.splice(0)) disposable.dispose();
}
