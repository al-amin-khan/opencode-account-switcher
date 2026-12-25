import { Plugin } from "@opencode/plugin"
import fs from "node:fs"
import path from "node:path"
import * as state from "./state.js"
import { createTokenTracker, TOKEN_EVENT_TYPES } from "./tokens.js"

// Server part: record request outcomes only. Account activation is manual.
const ACTIVE_TTL_MS = 1500
const DEBUG = process.env.OPENCODE_ACCOUNT_SWITCHER_DEBUG === "1"

const debug = (...parts) => {
  if (!DEBUG) return
  try {
    const file = path.join(path.dirname(state.statePath()), "debug.log")
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, `${new Date().toISOString()} ${parts.join(" ")}\n`)
  } catch {}
}

const unwrap = value => (value && typeof value === "object" && "data" in value ? value.data : value)

export default Plugin.define({
  id: "account-switcher.server",
  async setup(ctx) {
    const activeCache = new Map() // integrationID -> { id, label, at }
    const inflight = new Map() // "sessionID|kind" -> { credentialID, integrationID }
    const integrationFor = async providerID => {
      try {
        const record = unwrap(await ctx.provider.get({ providerID }))
        return record?.provider?.integrationID ?? record?.integrationID ?? providerID
      } catch {
        return providerID
      }
    }

    const activeOf = async (integrationID, force = false) => {
      const cached = activeCache.get(integrationID)
      if (!force && cached && Date.now() - cached.at < ACTIVE_TTL_MS) return cached
      try {
        const connection = unwrap(await ctx.integration.connection.active(integrationID))
        if (!connection || connection.type !== "credential") {
          activeCache.delete(integrationID)
          return undefined
        }
        const entry = { id: connection.id, label: connection.label, at: Date.now() }
        activeCache.set(integrationID, entry)
        return entry
      } catch {
        return undefined
      }
    }

    const accountOf = event => `${event.sessionID}|${event.kind}`

    // Remember which account a call is being made with, so the response can be
    // attributed to it. Counters are written on the response, not the request, so
    // rejected attempts do not inflate "requests served".
    const onModelRequest = async event => {
      try {
        const integrationID = await integrationFor(event.model.providerID)
        const active = await activeOf(integrationID, true) // Resolve again after each manual account switch.
        if (!active) return
        inflight.set(accountOf(event), { credentialID: active.id, integrationID })
        debug("model.request", event.kind, event.model.providerID, "active=" + active.id)
      } catch (error) {
        debug("model.request failed", error?.name ?? "Error")
      }
    }

    const onHttpResponse = async event => {
      try {
        const key = accountOf(event)
        const attempt = inflight.get(key)
        const status = event.response?.status
        debug("http.response", event.kind, "status=" + status, "account=" + (attempt?.credentialID ?? "none"))
        if (status === 429 && attempt) {
          const until = state.retryUntil(event.response.headers)
          state.update(next => state.recordLimit(next, attempt.credentialID, { until, reason: `http-${status}` }))
          debug("limit recorded", attempt.credentialID, "until=" + new Date(until).toISOString())
          inflight.delete(key)
          return
        }
        if (status !== undefined && status >= 200 && status < 400 && attempt) {
          state.update(next => state.recordRequest(next, attempt.credentialID))
          inflight.delete(key)
        }
      } catch (error) {
        debug("http.response failed", error?.name ?? "Error")
      }
    }

    // Durable usage events include the exact saved credential on step start.
    // This is independent of HTTP response timing and never resolves credentials
    // or consumes a stream body. Missing attribution is deliberately not guessed.
    const usageAbort = new AbortController()
    const trackTokens = createTokenTracker((id, tokens, eventID, date) =>
      state.update(next => state.recordTokenUsage(next, id, tokens, eventID, date)))
    if (typeof ctx.event?.subscribe === "function") {
      void (async () => {
        for await (const event of ctx.event.subscribe({ types: TOKEN_EVENT_TYPES, signal: usageAbort.signal })) {
          trackTokens(event)
        }
      })().catch(error => {
        if (!usageAbort.signal.aborted) debug("token tracking stopped", error?.name ?? "Error")
      })
    }

    const registrations = []
    registrations.push(await ctx.session.hook("model.request", onModelRequest))
    registrations.push(await ctx.session.hook("http.response", onHttpResponse))

    return () => {
      usageAbort.abort()
      for (const registration of registrations) {
        void registration?.dispose?.()
      }
    }
  },
})
