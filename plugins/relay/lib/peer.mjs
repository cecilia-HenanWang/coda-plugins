// 「用的那台」与那台的真 Agent 之间要改写的：路径（两边的工作目录不同）与给它的会话指令。别的一律原样。
import { posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 一份对应关系：`[本机的, 那台的]` 工作目录。`down` 把那台的换成本机的，`up` 反过来，用的是同一份。
// 路径两个方向同一套换法：`file:` 的值先解码成路径，换了的再编码回去（查询与片段照留）；普通的绝对路径先解析掉 `.`、`..`，
// 再按目录边界判断：等于那个目录或在它之下的（`/work/My App2` 不在 `/work/My App` 之下），把目录之后的部分接到另一边的目录上。
// 不在目录之下的、不是本机能解的文件 URI、相对路径，原样。
export function mapping(dirs) {
  const trimmed = dirs.map(dir => posix.normalize(dir).replace(/\/+$/, '') || '/');
  // 在 `dir` 之下时是目录之后的部分（空串，或以 `/` 起头），不在是 null。
  const rest = (value, dir) => dir === '/' ? (value === '/' ? '' : value)
    : value === dir ? '' : value.startsWith(`${dir}/`) ? value.slice(dir.length) : null;
  const plain = (value, from, to) => {
    const tail = value.startsWith('/') ? rest(posix.normalize(value), trimmed[from]) : null;
    return tail === null ? value : trimmed[to] === '/' ? tail || '/' : trimmed[to] + tail;
  };
  const way = (from, to) => ({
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

// 一个工具步骤：`locations[].path`、改动对比的 `path`、原始输入输出里的字符串换路径（含文件 URI），别的（正文）不动。
function tool(step, way) {
  const out = { ...step };
  if (Array.isArray(out.locations)) out.locations = out.locations.map(one => record(one) ? { ...one, path: way.path(one.path) } : one);
  if (Array.isArray(out.content)) out.content = out.content.map(one => record(one) && one.type === 'diff' ? { ...one, path: way.path(one.path) } : one);
  for (const key of ['rawInput', 'rawOutput']) if (key in out) out[key] = deep(out[key], way.path);
  return out;
}
// 那台 → 本机：工具步骤（更新里的，审批请求里的）换路径。没有要换的，原样交回同一个对象。
export function down(message, way) {
  const update = message.params?.update;
  if (message.method === 'session/update' && record(update) && ['tool_call', 'tool_call_update'].includes(update.sessionUpdate))
    return { ...message, params: { ...message.params, update: tool(update, way) } };
  if (message.method === 'session/request_permission' && record(message.params?.toolCall))
    return { ...message, params: { ...message.params, toolCall: tool(message.params.toolCall, way) } };
  return message;
}

// 本机 → 那台：结构化字段里的路径（`cwd`、提示里资源链接的文件 URI）换过去，用户消息的正文不动。没有要换的，原样交回同一个对象。
export function up(message, way) {
  const { params } = message;
  if (!record(params) || (typeof params.cwd !== 'string' && !Array.isArray(params.prompt))) return message;
  const out = { ...params };
  if (typeof out.cwd === 'string') out.cwd = way.path(out.cwd);
  if (Array.isArray(out.prompt)) out.prompt = out.prompt.map(block => !record(block) ? block
    : block.type === 'resource_link' ? { ...block, uri: way.path(block.uri) }
    : block.type === 'resource' && record(block.resource) ? { ...block, resource: { ...block.resource, uri: way.path(block.resource.uri) } } : block);
  return { ...message, params: out };
}

// 会话指令：只给 relay 自己的这一段，不转 Coda 的（那里讲在磁盘上生成图片、语音、草图再按路径引用，讲用 Coda 的工具操作空间，
// 借来的 Agent 都做不到）。讲的只是回复在用的那台的 Coda 里怎么显示。
export const INSTRUCTIONS = `# Coda client

Your replies are shown in Coda, a graphical client, not in a terminal.

- Replies render as GitHub-flavored Markdown: headings, lists, tables, links, inline code and fenced code blocks with syntax highlighting.
- A \`\`\`mermaid code block renders as a diagram. Draw one when structure is the point.
- The user often reads on a phone: keep paragraphs short, and avoid very wide tables and long unbroken code lines.
- The user cannot see files you create on disk: do not reference images, audio or interactive sketches by their paths.`;
// 不在 session/new 收会话指令的 Agent：Coda 把它的指令作为单独的完整一块放在新会话第一次（不是斜杠命令的）提示前面
// （agent-protocol.mjs `instructionsBlock`）；relay 把这一块换成自己的。
const OPENING = '<coda-session-instructions>', CLOSING = '</coda-session-instructions>';
export const instructionsBlock = text => ({ type: 'text', text: `${OPENING}\n`
  + 'Instructions from Coda, the client this session runs in, for the whole session. They are not part of the user\'s message.\n\n'
  + `${text}\n${CLOSING}\n` });
// 是 Coda 生成的完整一块：以起头的标签加换行开始，以结尾的标签结束（末尾可以再有一个换行）。
export const isInstructionsBlock = block => block?.type === 'text' && typeof block.text === 'string'
  && block.text.startsWith(`${OPENING}\n`) && block.text.replace(/\n$/, '').endsWith(CLOSING);
export const isCommand = prompt => prompt?.[0]?.type === 'text' && typeof prompt[0].text === 'string' && prompt[0].text.trimStart().startsWith('/');
