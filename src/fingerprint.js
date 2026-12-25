// FNV-1a over a secret. Only the hash leaves this module: it lets the picker say
// "same key as <label>" and lets rotation skip a second label for a spent key,
// without ever rendering or storing the key itself.
export const keyID = value => {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, "0")
}
