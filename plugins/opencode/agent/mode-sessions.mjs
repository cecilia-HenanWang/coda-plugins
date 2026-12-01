// The mode each session is in, as Coda and OpenCode say it, so that a `coda-manual` session is not offered "always allow":
// OpenCode saves that for the whole project and every agent in it, which a mode that asks about everything must not
// make look like a choice that holds. The one-time allow and the refusal stay.
import { MANUAL } from './modes.mjs';

const changes = ['session/new', 'session/load', 'session/resume', 'session/fork', 'session/set_mode', 'session/set_config_option'];
const currentMode = value => value?.modes?.currentModeId ?? value?.configOptions?.find(option => option.category === 'mode')?.currentValue;

export class ModeSessions {
  constructor() { this.asked = new Map(); this.modes = new Map(); }
  fromCoda(message) { if ('id' in message && changes.includes(message.method)) this.asked.set(message.id, message); }
  fromAgent(message) {
    if ('id' in message && !('method' in message)) {
      const asked = this.asked.get(message.id);
      this.asked.delete(message.id);
      const sessionId = message.result?.sessionId ?? asked?.params?.sessionId;
      const mode = asked?.method === 'session/set_mode' ? asked.params.modeId : currentMode(message.result);
      if (asked && !message.error && sessionId && mode) this.modes.set(sessionId, mode);
      return message;
    }
    const { sessionId, update, options } = message.params ?? {};
    if (message.method === 'session/update') {
      const mode = update?.sessionUpdate === 'current_mode_update' ? update.currentModeId : currentMode(update);
      if (mode) this.modes.set(sessionId, mode);
    } else if (message.method === 'session/request_permission' && this.modes.get(sessionId) === MANUAL && Array.isArray(options)) {
      const kept = options.filter(option => option.kind !== 'allow_always');
      if (kept.some(option => option.kind === 'allow_once') && kept.some(option => option.kind?.startsWith('reject')))
        return { ...message, params: { ...message.params, options: kept } };
    }
    return message;
  }
}
