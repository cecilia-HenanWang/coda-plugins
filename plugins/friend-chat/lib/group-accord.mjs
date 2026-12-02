// 群引擎对 coda/accord@1（API Level 35）的适配：签发、独立验签、全局拉黑，以及按本机 Accord 快照判谁能搬运群同步。
// - 签发新群事件只用个人身份（`expectAuthor: selfRoot`，从不带 `signer: 'machine'`）：24h 个人证书过期或没绑个人根时宿主报 invalid_state，
//   不退回裸机器钥匙；
// - 入站的每条原件都经宿主 `verify`，`ok` 且作者对得上才把宿主给的 `signer` 交给状态机；
// - 搬运（出站选邻居、入站放行）只看机器钥匙与绑定署的作者，不看 24h 证书此刻是否有效（`bound`、`author` 可以已失效）。
import { GROUP_EVENT_KIND, GROUP_NEIGHBORS_KIND } from './group-events.mjs';

export const ACCORD = { kind: 'coda/accord@1', id: 'local' };
const KINDS = new Set([GROUP_EVENT_KIND, GROUP_NEIGHBORS_KIND]);

/** 本机 Accord 记录里群引擎要用的：`{ selfRoot, selfMachine, friends, blocked }`；没绑个人根时 selfRoot 为 null。 */
export function accordView(entry) {
  const certificate = entry?.status?.certificate ?? null;
  return {
    selfRoot: certificate?.root ?? null,
    selfMachine: certificate?.key ?? entry?.spec?.author ?? null,
    friends: entry?.status?.friends ?? [],
    blocked: new Set((entry?.status?.blocked ?? []).map(one => one.author)),
  };
}

/** 能搬运群同步的直连好友通道：`[{ author, machine, channel, scope }]`，对端 24h 证书过期（`bound: false`）照样算。 */
export function carriers({ friends, blocked }) {
  return friends.filter(f => f.machine && !f.conflict && f.author && !blocked.has(f.author) && !blocked.has(f.machine))
    .map(f => ({ author: f.author, machine: f.machine, channel: f.node, scope: f.scope }));
}

/** 可邀请入群的直连好友：能搬运、且绑定了个人身份（`certified: true`，裸机器钥匙好友不算）；形状同 carriers。 */
export const invitees = view => carriers({ ...view, friends: view.friends.filter(f => f.certified === true) });

/** 好友来访放行：`ctx.caller.friend` 的机器钥匙与绑定作者都在、都没被拉黑（此刻作者可以为 null），给 `{ author, machine, channel, scope }`，否则 null。 */
export function visitor(caller, blocked) {
  const f = caller?.friend;
  if (!f?.machine || !f.bindingAuthor || [f.machine, f.bindingAuthor, f.author].some(key => key && blocked.has(key))) return null;
  return { author: f.bindingAuthor, machine: f.machine, channel: f.channel, scope: f.scope };
}

export function accordClient(coda) {
  return {
    /** 以本机个人身份签出一条保留种类的完整原件。 */
    async sign(selfRoot, kind, id, body) {
      const { record } = await coda.call(ACCORD, 'sign', { kind, id, body, expectAuthor: selfRoot });
      return record;
    },
    /** 宿主验签：通过给签名者，不通过或不是群的保留种类给 null。历史补齐与邀请链不要求证书此刻有效。 */
    async verify(record) {
      if (!KINDS.has(record?.kind)) return null;
      const result = await coda.query(ACCORD, 'verify', { record, checkCertNow: false });
      return result?.ok === true && result.author === record.author && typeof result.signer === 'string' ? result.signer : null;
    },
    block: author => coda.call(ACCORD, 'block', { author }),
    unblock: author => coda.call(ACCORD, 'unblock', { author }),
  };
}
