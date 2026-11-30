// 「用的那台」与对方的真 Agent 之间要换算的：会话 ID 与路径（一份对应关系，两个方向共用）、给它的会话指令、它报回来的配置项。
import { posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MAX_OPTION, modelOption, OWN_DEFAULT, optionId, own, SWITCH, switchValue } from './catalog.mjs';

// 一份对应关系：`[本机的, 对方的]` 的会话 ID 与工作目录。`down` 把对方的换成本机的，`up` 反过来，用的是同一份。
// 路径两个方向同一套换法：`file:` 的值先解码成路径，换了的再编码回去（查询与片段照留）；普通的绝对路径先解析掉 `.`、`..`，
// 再按目录边界判断：等于那个目录或在它之下的（`/work/My App2` 不在 `/work/My App` 之下），把目录之后的部分接到另一边的目录上。
// 不在目录之下的、不是本机能解的文件 URI、相对路径，原样。
export function mapping({ sessions, dirs }) {
  const trimmed = dirs.map(dir => posix.normalize(dir).replace(/\/+$/, '') || '/');
  // 在 `dir` 之下时是目录之后的部分（空串，或以 `/` 起头），不在是 null。
  const rest = (value, dir) => dir === '/' ? (value === '/' ? '' : value)
    : value === dir ? '' : value.startsWith(`${dir}/`) ? value.slice(dir.length) : null;
  const plain = (value, from, to) => {
    const tail = value.startsWith('/') ? rest(posix.normalize(value), trimmed[from]) : null;
    return tail === null ? value : trimmed[to] === '/' ? tail || '/' : trimmed[to] + tail;
  };
  const way = (from, to) => ({
    id: value => value === sessions[from] ? sessions[to] : value,
    path: value => typeof value !== 'string' ? value : value.startsWith('file:') ? fileUri(value, path => plain(path, from, to)) : plain(value, from, to),
  });
  return { down: way(1, 0), up: way(0, 1) };
}
function fileUri(uri, map) {
  let url, path;
  try { url = new URL(uri); path = fileURLToPath(url); } catch { return uri; }
  const mapped = map(path);
  if (mapped === path) return uri;
  const out = pathToFileURL(mapped);
  out.search = url.search; out.hash = url.hash;
  return out.href;
}

const record = value => value && typeof value === 'object' && !Array.isArray(value);
// 值里每个字符串照 `path` 换（工具的原始输入输出）。
const deep = (value, path) => typeof value === 'string' ? path(value)
  : Array.isArray(value) ? value.map(one => deep(one, path))
  : record(value) ? Object.fromEntries(Object.entries(value).map(([key, one]) => [key, deep(one, path)])) : value;
const withSession = (holder, way) => record(holder) && typeof holder.sessionId === 'string' ? { ...holder, sessionId: way.id(holder.sessionId) } : holder;

// 一个工具步骤：`locations[].path`、改动对比的 `path`、原始输入输出里的字符串换路径（含文件 URI），别的（正文）不动。
function tool(step, way) {
  const out = { ...step };
  if (Array.isArray(out.locations)) out.locations = out.locations.map(one => record(one) ? { ...one, path: way.path(one.path) } : one);
  if (Array.isArray(out.content)) out.content = out.content.map(one => record(one) && one.type === 'diff' ? { ...one, path: way.path(one.path) } : one);
  for (const key of ['rawInput', 'rawOutput']) if (key in out) out[key] = deep(out[key], way.path);
  return out;
}
// 对方 → 本机：带 `sessionId` 的参数与结果换会话 ID；工具步骤（更新里的，审批请求里的）换路径。
export function down(message, way) {
  const out = { ...message };
  if ('params' in out) out.params = withSession(out.params, way);
  if ('result' in out) out.result = withSession(out.result, way);
  const update = out.params?.update;
  if (out.method === 'session/update' && record(update) && ['tool_call', 'tool_call_update'].includes(update.sessionUpdate))
    out.params = { ...out.params, update: tool(update, way) };
  if (out.method === 'session/request_permission' && record(out.params?.toolCall)) out.params = { ...out.params, toolCall: tool(out.params.toolCall, way) };
  return out;
}

// 本机 → 对方：换会话 ID；结构化字段里的路径（`cwd`、提示里资源链接的文件 URI）换过去，用户消息的正文不动。
export function up(message, way) {
  const out = { ...message };
  if ('result' in out) out.result = withSession(out.result, way);
  if (!record(out.params)) return out;
  const params = withSession(out.params, way);
  if (typeof params.cwd === 'string') params.cwd = way.path(params.cwd);
  if (Array.isArray(params.prompt)) params.prompt = params.prompt.map(block => !record(block) ? block
    : block.type === 'resource_link' ? { ...block, uri: way.path(block.uri) }
    : block.type === 'resource' && record(block.resource) ? { ...block, resource: { ...block.resource, uri: way.path(block.resource.uri) } } : block);
  out.params = params;
  return out;
}

// 会话指令：只给 relay 自己的这一段，不转 Coda 的（那里讲在磁盘上生成图片、语音、草图再按路径引用，讲用 Coda 的工具操作空间，
// 借来的 Agent 都做不到）。讲的只是回复在用的那台的 Coda 里怎么显示。
export const INSTRUCTIONS = `# Coda client

Your replies are shown in Coda, a graphical client, not in a terminal.

- Replies render as GitHub-flavored Markdown: headings, lists, tables, links, inline code and fenced code blocks with syntax highlighting.
- A \`\`\`mermaid code block renders as a diagram. Draw one when structure is the point.
- The user often reads on a phone: keep paragraphs short, and avoid very wide tables and long unbroken code lines.
- The user cannot see files you create on disk: do not reference images, audio or interactive sketches by their paths.`;
export const systemPrompt = text => ({ mode: 'append', content: [{ type: 'text', text }] });
// 不在 session/new 收会话指令的 Agent：照 Coda 对它们的做法，放在第一次（不是斜杠命令的）提示前面，作为单独的一块（acp.mjs `instructionsBlock`）。
export const instructionsBlock = text => ({ type: 'text', text: '<coda-session-instructions>\n'
  + 'Instructions from Coda, the client this session runs in, for the whole session. They are not part of the user\'s message.\n\n'
  + `${text}\n</coda-session-instructions>\n` });
export const isCommand = prompt => prompt?.[0]?.type === 'text' && typeof prompt[0].text === 'string' && prompt[0].text.trimStart().startsWith('/');

// 对方的配置项：模型、强度（`thought_level` 的第一项）、其余（模式不算：relay 不选模式）。
export const flat = option => (option?.options ?? []).flatMap(x => Array.isArray(x.options) ? x.options : [x]);
export const isDefault = choice => choice?._meta?.coda?.default === true;
export const peerModel = peer => peer.options?.find(x => x.category === 'model')?.currentValue ?? peer.models?.currentModelId;
export const peerEffort = peer => peer.options?.find(x => x.category === 'thought_level');
export const peerOthers = peer => (peer.options ?? []).filter(x => !['model', 'mode'].includes(x.category) && x !== peerEffort(peer));

// 对方的一项换回本插件的写法：ID 是 `effort` 或 `option:<原 ID>`；选择型前面是「Agent 默认」（取值空串），对方自己标的默认并进它。
// 当前值是对方标的默认，或用户没选过、对方又没标默认的，报「Agent 默认」。
// 开关型列成「Agent 默认」、开、关，当前值是用户的选择，没选过的是「Agent 默认」（不拿对方此刻的值冒充用户选的）。
function shown(option, id, chosen) {
  if (option.type === 'boolean') return { ...option, id, type: 'select', currentValue: switchValue(chosen), options: [own, ...SWITCH] };
  const mark = flat(option).find(isDefault)?.value;
  const current = option.currentValue === mark || (chosen === undefined && mark === undefined) ? OWN_DEFAULT : option.currentValue;
  return { ...option, id, currentValue: current, options: [own, ...flat(option).filter(x => !isDefault(x))] };
}
// 回给后端的配置项：模型是本插件的分组列表（当前值是三段的），强度与其余选项按上一块的 ID 换回；不把对方不分组的模型列表交出去。
export function echo({ groups, model, peer, chosen }) {
  const effort = peerEffort(peer);
  return [modelOption(groups, model),
    ...(effort ? [shown(effort, 'effort', chosen.effort)] : []),
    ...peerOthers(peer).map(option => shown(option, optionId(option.id), chosen.options[option.id])).filter(option => option.id.length <= MAX_OPTION)];
}
