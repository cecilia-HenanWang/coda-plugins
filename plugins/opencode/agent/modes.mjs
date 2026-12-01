// Coda's four permission modes as OpenCode 2 (2.1.4+) primary agents, the single source for the inline config that defines
// them (mode-config.mjs), their compact names (display.mjs) and the native plugin that keeps a project's saved approvals
// from loosening `coda-manual` (runtime/server.mjs). No imports: the native plugin loads this file too.
// Rules are `{ action, resource, effect }`: for one resource the last matching rule wins, for several the effect is
// deny > ask > allow, and an unmatched request asks. No `system`: OpenCode builds the default prompt.
export const MANUAL = 'coda-manual';

const rule = (action, effect, resource = '*') => ({ action, resource, effect });
const reading = ['read', 'glob', 'grep', 'question'];
// Environment files other than the example one need the effect given; the example is plain source.
const environment = effect => [rule('read', effect, '*.env'), rule('read', effect, '*.env.*'), rule('read', 'allow', '*.env.example')];

export const CODA_MODES = {
  'coda-safe': { shortName: '只读', description: '只读：只能读取和搜索，不修改文件，不执行命令，不访问网络',
    permissions: [rule('*', 'deny'), ...reading.map(action => rule(action, 'allow')), ...environment('deny')] },
  [MANUAL]: { shortName: '人工审批', description: '人工审批：读取和搜索自动进行，其余操作逐项由你批准',
    permissions: [rule('*', 'ask'), ...reading.map(action => rule(action, 'allow')), ...environment('ask')] },
  // `subagent` stays asking: OpenCode checks it by the subagent's ID, but the built-in `explore` runs any shell command
  // and reads outside the workspace on its own rules, which would step over what this mode asks about.
  'coda-auto': { shortName: '自动', description: '自动：工作区内的读写和执行自动放行，工作区外、子 Agent 与其他工具逐项由你批准',
    permissions: [rule('*', 'ask'), ...['read', 'glob', 'grep', 'edit', 'shell', 'webfetch', 'websearch', 'question', 'skill', 'execute', 'generate_image']
      .map(action => rule(action, 'allow')), ...environment('ask'), rule('external_directory', 'ask')] },
  'coda-full': { shortName: '完全放开', description: '完全放开：全部放行，只受 OpenCode 的强制策略限制', permissions: [rule('*', 'allow')] },
};

// OpenCode's own matching: `*` is any run of characters (slashes too), `?` one, the whole text must match. 2.4.3 ignores
// the case of paths, 2.1.4 does not.
const pattern = (text, wildcard, fold) => new RegExp(`^${wildcard.replaceAll('\\', '/').replace(/[.+^${}()|[\]\\]/g, '\\$&')
  .replace(/\*/g, '.*').replace(/\?/g, '.')}$`, fold ? 'si' : 's').test(text.replaceAll('\\', '/'));

// What a mode's rules say of a request (an action on one or more resources): deny, ask or allow. `fold`: whether paths
// ignore case, by default as 2.4.3 has it.
export function ruleEffect(permissions, action, resources, fold = ['external_directory', 'read', 'edit'].includes(action)) {
  const effects = resources.map(resource => permissions.findLast(each =>
    pattern(action, each.action) && pattern(resource, each.resource, fold))?.effect ?? 'ask');
  return effects.includes('deny') ? 'deny' : effects.includes('ask') ? 'ask' : 'allow';
}

// Whether `coda-manual` lets a request through without asking: the reading actions, but for environment files. Paths
// ignore case in 2.4.3 and not in 2.1.4, so a path that matches `*.env` or `*.env.*` in either way asks unless it is
// exactly (with case) `*.env.example`, the one plain source file; anything else is as the rules say, case-sensitively.
export const manualAllows = (action, resources) => {
  const permissions = CODA_MODES[MANUAL].permissions;
  const sensitive = resource => (pattern(resource, '*.env', true) || pattern(resource, '*.env.*', true)) && !pattern(resource, '*.env.example', false);
  return !(action === 'read' && resources.some(sensitive)) && ruleEffect(permissions, action, resources, false) === 'allow';
};
