// Shared usage + limit state for the account switcher.
//
// The server part writes it (it sees every provider request); the TUI part reads
// it to label accounts with today's request count and the reset countdown.
// A JSON file keeps both parts in sync without depending on RPC, at the cost of
// assuming the TUI and the server run on the same machine.
import fs from "node:fs"
import { addTokens, storedTokens } from "./tokens.js"
import os from "node:os"
import path from "node:path"

export const KEEP_DAYS = 90
export const DEFAULT_LIMIT_COOLDOWN_MS = 15 * 60 * 1000

export const statePath = () =>
  process.env.OPENCODE_ACCOUNT_SWITCHER_STATE ??
  path.join(os.homedir(), ".config", "opencode", "opencode-account-switcher", "state.json")

/** Local calendar day, because "per day" means the user's day, not UTC's. */
export const dayKey = (date = new Date()) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`

const blank = () => ({ version: 1, days: {}, spent: {}, lastSwitch: undefined })

export function blankState() {
  return blank()
}

export function load(file = statePath()) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"))
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return blank()
    return {
      ...blank(),
      ...parsed,
      days: parsed.days && typeof parsed.days === "object" ? parsed.days : {},
      spent: parsed.spent && typeof parsed.spent === "object" ? parsed.spent : {},
    }
  } catch {
    return blank()
  }
}

export function save(state, file = statePath()) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const body = JSON.stringify(state, null, 2)
    const temp = `${file}.${process.pid}.tmp`
    fs.writeFileSync(temp, body)
    // Rename replaces atomically on POSIX; on Windows it can lose a race with a reader.
    try {
      fs.renameSync(temp, file)
    } catch {
      fs.writeFileSync(file, body)
      try { fs.rmSync(temp, { force: true }) } catch {}
    }
  } catch {
    // Usage accounting must never break a model call.
  }
}

/** Read-modify-write. Returns the stored state. */
export function update(mutator, file = statePath()) {
  const state = load(file)
  mutator(state)
  prune(state)
  save(state, file)
  return state
}

export function prune(state, now = Date.now()) {
  const days = Object.keys(state.days).sort()
  for (const day of days.slice(0, Math.max(0, days.length - KEEP_DAYS))) delete state.days[day]
  for (const [id, entry] of Object.entries(state.spent)) {
    if (!entry || typeof entry.until !== "number" || entry.until <= now) delete state.spent[id]
  }
}

const dayBucket = (state, date) => {
  const key = dayKey(date)
  state.days[key] ??= { accounts: {} }
  state.days[key].accounts ??= {}
  return state.days[key]
}

const accountBucket = (state, date, accountID) => {
  const day = dayBucket(state, date)
  day.accounts[accountID] ??= { requests: 0, limited: 0 }
  return day.accounts[accountID]
}

export function recordRequest(state, accountID, date = new Date()) {
  if (!accountID) return state
  accountBucket(state, date, accountID).requests += 1
  return state
}

/** Record only native usage associated with a saved credential; deduplicate durable events. */
export function recordTokenUsage(state, accountID, tokens, eventID, date = new Date()) {
  if (!accountID || !eventID || storedTokens(tokens).reports !== 1) return state
  const day = dayBucket(state, date)
  day.tokenEvents ??= {}
  if (Object.hasOwn(day.tokenEvents, eventID)) return state
  const account = accountBucket(state, date, accountID)
  account.tokens = addTokens(account.tokens, tokens)
  day.tokenEvents[eventID] = true
  return state
}

export function recordLimit(state, accountID, input = {}) {
  if (!accountID) return state
  const at = input.at instanceof Date ? input.at : new Date(input.at ?? Date.now())
  accountBucket(state, at, accountID).limited += 1
  const until = typeof input.until === "number" && input.until > at.getTime()
    ? input.until
    : at.getTime() + DEFAULT_LIMIT_COOLDOWN_MS
  state.spent[accountID] = { until, reason: input.reason, at: at.getTime() }
  return state
}

export const isSpent = (state, accountID, now = Date.now()) => {
  const entry = state.spent?.[accountID]
  return Boolean(entry && entry.until > now)
}

/** Reset instant for a limit response, from `retry-after-ms` or `retry-after`. */
export function retryUntil(headers, now = Date.now(), maxMs = 24 * 60 * 60 * 1000) {
  const read = name => (headers && typeof headers.get === "function" ? headers.get(name) : undefined)
  const millis = Number(read("retry-after-ms"))
  if (Number.isFinite(millis) && millis > 0) return now + Math.min(millis, maxMs)
  const value = read("retry-after")
  if (value) {
    const seconds = Number(value)
    if (Number.isFinite(seconds) && seconds > 0) return now + Math.min(seconds * 1000, maxMs)
    const date = Date.parse(value)
    if (!Number.isNaN(date)) return now + Math.max(0, Math.min(date - now, maxMs))
  }
  return now + DEFAULT_LIMIT_COOLDOWN_MS
}

/** Per-account and total counters for a day, the last week, and everything kept. */
export function summary(state, now = new Date()) {
  const today = dayKey(now)
  const day = state.days?.[today]
  const byId = new Map()
  for (const [id, value] of Object.entries(day?.accounts ?? {})) {
    byId.set(id, {
      id,
      requests: Number(value?.requests ?? 0),
      limited: Number(value?.limited ?? 0),
      spentUntil: isSpent(state, id, now.getTime()) ? state.spent[id].until : undefined,
    })
  }
  // A spent account that has not served anything yet today still needs its reset
  // shown, or the picker cannot warn about it.
  for (const [id, entry] of Object.entries(state.spent ?? {})) {
    if (byId.has(id) || !(entry?.until > now.getTime())) continue
    byId.set(id, { id, requests: 0, limited: 0, spentUntil: entry.until })
  }
  const accounts = [...byId.values()].sort((a, b) => b.requests - a.requests)

  const totals = days => days.reduce(
    (total, key) => {
      for (const value of Object.values(state.days?.[key]?.accounts ?? {})) {
        total.requests += Number(value?.requests ?? 0)
        total.limited += Number(value?.limited ?? 0)
      }
      return total
    },
    { requests: 0, limited: 0 },
  )

  const keys = Object.keys(state.days ?? {}).sort()
  const week = new Date(now)
  week.setDate(week.getDate() - 6)
  const weekKeys = keys.filter(key => key >= dayKey(week))

  return {
    day: today,
    accounts,
    today: { requests: accounts.reduce((n, a) => n + a.requests, 0), limited: accounts.reduce((n, a) => n + a.limited, 0) },
    week: totals(weekKeys),
    allTime: totals(keys),
    lastSwitch: state.lastSwitch,
  }
}
