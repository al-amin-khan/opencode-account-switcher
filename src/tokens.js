// Account attribution is from OpenCode's durable step-start event, not whichever
// credential happens to be active when the streamed response finishes.
export const TOKEN_EVENT_TYPES = [
  "session.step.started", "session.step.ended", "session.step.failed", "session.compaction.ended",
];
export const emptyTokens = () => ({ input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, reports: 0 });
const count = n => typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : 0;
export const storedTokens = value => Object.fromEntries(Object.keys(emptyTokens()).map(k => [k, count(value?.[k])]));
export function addTokens(left, right) {
  const a = storedTokens(left), b = storedTokens(right);
  return Object.fromEntries(Object.keys(a).map(k => [k, a[k] + b[k]]));
}
export const totalTokens = value => {
  const {input,output,reasoning,cacheRead,cacheWrite} = storedTokens(value);
  return input + output + reasoning + cacheRead + cacheWrite;
};
export function nativeTokens(value) {
  if (!value || !value.cache || ![value.input, value.output, value.reasoning, value.cache.read, value.cache.write]
    .every(x => typeof x === "number" && Number.isFinite(x) && x >= 0)) return undefined;
  return { input: value.input, output: value.output, reasoning: value.reasoning,
    cacheRead: value.cache.read, cacheWrite: value.cache.write, reports: 1 };
}
export function createTokenTracker(record) {
  const started = new Map();
  return event => {
    const data = event?.data;
    if (!data) return;
    const key = typeof data.sessionID === "string" && typeof data.assistantMessageID === "string"
      ? JSON.stringify([data.sessionID, data.assistantMessageID]) : undefined;
    if (event.type === "session.step.started") {
      if (!key) return;
      started.delete(key);
      if (typeof data.credentialID === "string" && data.credentialID) started.set(key, data.credentialID);
      if (started.size > 4096) started.delete(started.keys().next().value);
      return;
    }
    let id;
    if (event.type === "session.step.ended" || event.type === "session.step.failed") {
      if (!key) return;
      id = started.get(key);
      started.delete(key);
    } else if (event.type === "session.compaction.ended") id = data.credentialID;
    else return;
    const tokens = nativeTokens(data.tokens);
    if (typeof id !== "string" || !id || typeof event.id !== "string" || !event.id || !tokens) return;
    const date = new Date(event.created);
    if (!Number.isFinite(date.getTime())) return;
    record(id, tokens, event.id, date);
  };
}
