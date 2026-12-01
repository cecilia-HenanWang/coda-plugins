// agy can end a prompt with `end_turn` after a model request failed for good (the transcript then ends with the error: background.mjs
// `finish`). That is told as the error of the prompt (docs/agent-protocol.md「执行失败」): the text is agy's, and only a
// server error agy words as "STATUS (code 5xx): message" (agy 1.5.15: "UNAVAILABLE (code 503): No capacity available for model ...")
// is marked a service failure, which Coda retries on its own schedule; the input was accepted, the model had read it. Any other error
// (a timeout, a reset connection, a quota, a 404) stays a plain error: nothing in it says the service is the cause.
const SERVER_ERROR = /\b[A-Z_]+ \(code 5\d\d\):/;

// The error text of a prompt, `server` being whether it is a server error: told from the text anywhere (a transcript step's) unless the caller knows.
export const failedError = (text, { server = SERVER_ERROR.test(text) } = {}) => ({ code: -32603, message: text,
  ...(server && { data: { _meta: { coda: { failure: { kind: 'service_unavailable', input: 'accepted' } } } } }) });

// agy 1.5.20 may also tell a final upstream error on ACP itself, as one agent_message_chunk "\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n"
// followed by `end_turn`, while its transcript has no such step. Only a chunk that is exactly that one line is the notice; text with
// anything else in it is the answer's. The error text without the "⚠ " in front, or null for any other message.
const TERMINAL = /^⚠ ([A-Z][A-Z0-9_]* \(code [45]\d\d\): [^\r\n\u2028\u2029]+)$/;

// Whether the text `terminalErrorNotice` told is a server error by its own head: a 4xx whose text quotes a "(code 503):" is not.
export const serverNotice = text => /^[A-Z][A-Z0-9_]* \(code 5\d\d\):/.test(text);

export function terminalErrorNotice(message) {
  const update = message?.params?.update;
  if (message?.method !== 'session/update' || update?.sessionUpdate !== 'agent_message_chunk' || update.content?.type !== 'text') return null;
  const text = update.content.text;
  return typeof text === 'string' ? TERMINAL.exec(text.trim())?.[1] ?? null : null;
}
