// 群内多跳好友隧道（coda/accord@1 的 friend-tunnels）：本插件既是中继放行策略的所有者，也开放点对点附件端点 `attachment`。
// - 任期：本机在籍的每个群按本人当前任期（termHash）持有一个 AbortController；退群、任期变化、换身份或引擎停止即 abort，
//   宿主随之断开借道本机的该群中继，本机作为终点在服务的该群端点流也一并销毁；
// - 中继：票据的 policy 是本插件、context 是群 ID，本机与路由上的源、目标、前后跳都是该群钉死机器的活跃成员且没拉黑，
//   前后两条边在群的双向邻接图里（前后跳因此都是本机实际绑定的直连好友），才放行并交出任期信号；
// - 拨号：按双向图取确定性最短路，建链前可换路且 effects 明确为 none 的失败排除坏边重选，至多 maxAttempts 次；建链后不重放；
// - 附件端点：只认宿主端到端认证的 peer（不看中继身份），请求是一行 `{ v: 1, sha256 }` 加写半边结束，回一行响应头再流式写正文。
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { isAuthor } from '@coda-console/protocol/accord';
import { MAX_ATTACHMENT_BYTES, isSha256 } from './group-attachments.mjs';
import { isGroupId } from './group-events.mjs';
import { buildGroupGraph, edgeKey, findShortestGroupRoute, isReroutableTunnelError } from './group-routing.mjs';

export const PLUGIN = 'friend-chat', ATTACHMENT = 'attachment';
const MAX_REQUEST = 1024, MAX_HEAD = 4096, ERROR_CODE = /^[a-z_]{1,64}$/;

/**
 * `coda`：插件宿主；`snapshot(group)`：本机此刻对这个群的路由视图 `{ selfAuthor, selfMachine, friends, blocked, groupState }`
 * （见 group-routing.mjs 的 buildGroupGraph），本机还没绑个人身份给 null；`attachments`：group-attachments.mjs 的存储。
 */
export function createGroupTunnels(coda, { snapshot, attachments }) {
  const terms = new Map();
  const fail = (code, message) => coda.error(code, message, { effects: 'none' });
  const pinned = (graph, node) => isAuthor(node?.author) && graph.nodes.get(node.author)?.machine === node.machine;

  // 本机在籍、任期控制器还在的群的图；不在籍给 null。
  async function graphOf(group) {
    const term = terms.get(group), view = term && await snapshot(group);
    if (!view || terms.get(group) !== term || term.ctrl.signal.aborted) return null;
    const graph = buildGroupGraph(view);
    return graph.self ? { graph, term } : null;
  }

  async function relay(opening) {
    const { policy, context: group, route, hopIndex, source, target, prevHop, nextHop } = opening;
    if (policy !== PLUGIN || !isGroupId(group) || !Array.isArray(route) || !Number.isInteger(hopIndex)) return false;
    const found = await graphOf(group);
    if (!found) return false;
    const { graph, term } = found, me = route[hopIndex];
    if (me?.author !== graph.self.author || me.machine !== graph.self.machine) return false;
    if (![source, target, prevHop, nextHop].every(node => pinned(graph, node))) return false;
    const edges = graph.adjacency.get(me.author);
    if (!edges.includes(prevHop.author) || !edges.includes(nextHop.author)) return false;
    return { allow: true, signal: term.ctrl.signal };
  }

  async function authorize(peer) {
    if (!isGroupId(peer.context)) return false;
    const found = await graphOf(peer.context);
    return Boolean(found) && pinned(found.graph, peer);
  }

  async function handle(peer, stream, { signal }) {
    const term = terms.get(peer.context);
    if (!term) { stream.destroy(); return; }
    const cut = AbortSignal.any([term.ctrl.signal, signal]), destroy = () => stream.destroy();
    cut.addEventListener('abort', destroy, { once: true });
    if (cut.aborted) destroy();
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of stream) {
        size += chunk.length;
        if (size > MAX_REQUEST) throw new Error('请求太长');
        chunks.push(chunk);
      }
      const text = Buffer.concat(chunks).toString('utf8');
      let request = null;
      if (text.endsWith('\n') && text.indexOf('\n') === text.length - 1) try { request = JSON.parse(text); } catch {}
      if (request?.v !== 1 || !isSha256(request.sha256)) {
        stream.end(`${JSON.stringify({ ok: false, code: 'invalid_request', message: '请求不合法' })}\n`);
        return;
      }
      const file = await attachments.openForGroup({ group: peer.context, termHash: term.termHash, sha256: request.sha256 });
      if (!file) {
        stream.end(`${JSON.stringify({ ok: false, code: 'not_found', message: '附件不存在或未授权给本群' })}\n`);
        return;
      }
      stream.write(`${JSON.stringify({ ok: true, sha256: file.sha256, size: file.size })}\n`);
      await pipeline(file.createReadStream(), stream, { signal: cut });
    } catch { stream.destroy(); } finally { cut.removeEventListener('abort', destroy); }
  }

  /**
   * 拨群友 `targetAuthor` 的端点 `endpoint`：取双向图上的最短路，建链前可换路的失败排除坏边（`err.edge` 指的那条，没有就排除整条路的
   * 非直连边，直连则排除那条边）后重选，至多 `maxAttempts` 次；不可换路的失败原样抛出，无路可达抛 no_route。给已建好的 `Duplex`。
   */
  async function openGroupTunnel({ group, targetAuthor, endpoint, signal, maxAttempts = 3 }) {
    if (!isGroupId(group)) throw fail('invalid_input', '群 ID 不合法');
    if (!isAuthor(targetAuthor)) throw fail('invalid_input', '对方须为 ed25519:… 公钥');
    const view = await snapshot(group), graph = view && buildGroupGraph(view);
    if (!graph?.self) throw fail('invalid_state', '本机不是这个群的成员');
    if (targetAuthor === graph.self.author) throw fail('invalid_input', '不能拨自己');
    if (!graph.nodes.has(targetAuthor)) throw fail('invalid_state', '对方不是这个群的成员或已被拉黑');
    const excludedEdges = new Set();
    let last = null;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const found = findShortestGroupRoute({ graph, selfAuthor: graph.self.author, targetAuthor, excludedEdges });
      if (!found) throw fail('no_route', `群里没有到对方的可用路径${last ? `（最后一次失败：${last.message}）` : ''}`);
      const { route, fullRoute } = found;
      try {
        return await coda.openTunnel({ route, endpoint, ...(route.length >= 2 ? { policy: PLUGIN } : {}), context: group, ...(signal ? { signal } : {}) });
      } catch (e) {
        if (!isReroutableTunnelError(e)) throw e;
        last = e;
        const broken = Number.isInteger(e.edge) && e.edge >= 0 && e.edge < route.length ? [e.edge] : route.length === 1 ? [0] : route.slice(1).map((_, index) => index + 1);
        for (const edge of broken) excludedEdges.add(edgeKey(fullRoute[edge].author, fullRoute[edge + 1].author));
      }
    }
    throw last ?? fail('no_route', '群里没有到对方的可用路径');
  }

  /** 经群内隧道向群友 `fromAuthor` 取授权给本群的附件，长度与 sha256 都对上才给 `{ sha256, size, bytes }`。 */
  async function fetchGroupAttachment({ group, fromAuthor, sha256, signal }) {
    if (!isSha256(sha256)) throw fail('invalid_input', 'sha256 须为 64 位小写十六进制');
    const stream = await openGroupTunnel({ group, targetAuthor: fromAuthor, endpoint: { plugin: PLUGIN, name: ATTACHMENT }, signal });
    const hash = createHash('sha256'), chunks = [];
    let head = null, buffered = Buffer.alloc(0), received = 0;
    try {
      stream.end(`${JSON.stringify({ v: 1, sha256 })}\n`);
      for await (const chunk of stream) {
        let data = chunk;
        if (!head) {
          buffered = Buffer.concat([buffered, chunk]);
          const at = buffered.indexOf(0x0a);
          if (at < 0 ? buffered.length > MAX_HEAD : at > MAX_HEAD) throw fail('integrity_error', '附件响应头太长');
          if (at < 0) continue;
          head = responseHead(buffered.subarray(0, at), sha256);
          data = buffered.subarray(at + 1);
        }
        received += data.length;
        if (received > head.size) throw fail('integrity_error', '附件比声明的长');
        hash.update(data);
        chunks.push(data);
      }
    } catch (e) { stream.destroy(); throw e; }
    if (!head) throw fail('integrity_error', '没收到附件响应头');
    if (received !== head.size || hash.digest('hex') !== sha256) throw fail('integrity_error', '附件不完整或摘要不符');
    return { sha256, size: head.size, bytes: Buffer.concat(chunks) };
  }
  function responseHead(line, sha256) {
    let head = null;
    try { head = JSON.parse(line.toString('utf8')); } catch {}
    if (head?.ok === false) throw fail(ERROR_CODE.test(head.code) ? head.code : 'not_found', typeof head.message === 'string' ? head.message : '对方没有给出附件');
    if (head?.ok !== true || head.sha256 !== sha256 || !Number.isSafeInteger(head.size) || head.size < 1 || head.size > MAX_ATTACHMENT_BYTES) {
      throw fail('integrity_error', '附件响应头不合法');
    }
    return head;
  }

  return {
    /** 向宿主登记中继策略与附件端点，给 `{ dispose() }`。 */
    serve: () => coda.serveTunnel({ relay, endpoints: { [ATTACHMENT]: { authorize, handle } } }),
    /** 对齐本机在籍的群与本人任期：`active` 是 `Map<group, termHash>`；不在里面或任期变了的旧控制器 abort。 */
    setTerms(active) {
      for (const [group, term] of terms) if (active.get(group) !== term.termHash) { term.ctrl.abort(); terms.delete(group); }
      for (const [group, termHash] of active) if (!terms.has(group)) terms.set(group, { termHash, ctrl: new AbortController() });
    },
    endGroup(group) { terms.get(group)?.ctrl.abort(); terms.delete(group); },
    endAll() { for (const term of terms.values()) term.ctrl.abort(); terms.clear(); },
    openGroupTunnel,
    fetchGroupAttachment,
  };
}
