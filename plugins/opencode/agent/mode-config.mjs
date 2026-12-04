// The four Coda modes (modes.mjs) join the child process's inline config as `agents`. The user's own agents, and every
// other part of their config, stay as written; a user's agent with a Coda mode's ID is replaced, so a mode's permissions
// are never weakened. As with the model services (providers.mjs), the user's text keeps its templates untouched.
import { randomUUID } from 'node:crypto';
import { configObject, fileValue, inlineConfig, literalJSON, templateValue } from './providers.mjs';
import { CODA_MODES } from './modes.mjs';

export function modeEnvironment(env, cwd = process.cwd()) {
  const inline = inlineConfig(env), { value, variable, file } = templateValue(inline, env, 'agents', '{}');
  let agents = value;
  if (file) {
    // All the agents are in a file: read as OpenCode reads it, and kept literal so the child cannot expand it again.
    const object = fileValue(file[1], env, cwd);
    if (!object || typeof object !== 'object' || Array.isArray(object)) throw new SyntaxError('OPENCODE_CONFIG_CONTENT 的 agents 必须是对象');
    agents = literalJSON(object);
  }
  for (const [id, { description, permissions }] of Object.entries(CODA_MODES))
    agents = configObject(agents, inline.envExpanded || !!variable).set(id, literalJSON({ mode: 'primary', description, permissions }));
  if (!variable || file) return inline.set('agents', agents);
  const name = `CODA_OPENCODE_AGENTS_${randomUUID().replaceAll('-', '_')}`;
  return inline.set('agents', `{env:${name}}`, { [name]: agents });
}
