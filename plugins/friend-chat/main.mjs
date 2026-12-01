// 好友对话：与已绑定个人身份的好友收发 coda/accord@1 签名的消息，实现 coda/session@1（见 lib/service.mjs）；
// 无群主群的同步引擎（lib/group-engine.mjs）与私聊服务同启同停，群会话由私聊服务统一投影。
import { startGroupEngine } from './lib/group-engine.mjs';
import { startService } from './lib/service.mjs';

let engine = null, service = null;

export async function activate(coda) {
  engine = await startGroupEngine(coda);
  try { service = await startService(coda, { groups: engine }); } catch (e) {
    await engine.stop();
    engine = null;
    throw e;
  }
}

export async function deactivate() {
  await service?.stop();
  await engine?.stop();
  service = engine = null;
}
