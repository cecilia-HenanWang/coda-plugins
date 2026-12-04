// Compact names belong to the adapter. The Coda modes (modes.mjs) get `_meta.coda.shortName` wherever OpenCode lists its
// modes: a session's opening, a change it answers, a live update. Every ID and full name, `build`, `plan` and the user's
// own agents stay as OpenCode gave them.
import { CODA_MODES } from './modes.mjs';

const label = (value, id = value.value ?? value.id) => Object.hasOwn(CODA_MODES, id)
  ? { ...value, _meta: { ...value._meta, coda: { ...value._meta?.coda, shortName: CODA_MODES[id].shortName } } } : value;
const display = value => ({ ...value,
  ...(Array.isArray(value.configOptions) ? { configOptions: value.configOptions.map(option => option.category === 'mode' && Array.isArray(option.options)
    ? { ...option, options: option.options.map(each => label(each)) } : option) } : {}),
  ...(Array.isArray(value.modes?.availableModes) ? { modes: { ...value.modes, availableModes: value.modes.availableModes.map(mode => label(mode)) } } : {}),
});

export function opencodeDisplayNames(message) {
  if (message?.result && typeof message.result === 'object') return { ...message, result: display(message.result) };
  const update = message?.params?.update;
  if (update?.sessionUpdate === 'config_option_update' || update?.modes) return { ...message, params: { ...message.params, update: display(update) } };
  return message;
}
