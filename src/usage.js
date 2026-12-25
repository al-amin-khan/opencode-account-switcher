// Rendering helpers for the usage report and the picker labels. Pure and
// testable; no credential values pass through here, only labels and counters.

/** "8h 55m", "45m", "now". Never negative. */
export function formatEta(until, now = Date.now()) {
  const millis = Number(until) - now
  if (!Number.isFinite(millis) || millis <= 0) return "now"
  const minutes = Math.ceil(millis / 60000)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`
}

const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`

/** One line of the picker: provider, today's requests, spent countdown, twin keys. */
export function describeAccount(account, options = {}) {
  const parts = []
  if (options.currentIntegration && account.integrationID !== options.currentIntegration)
    parts.push("other provider")
  if (options.spentUntil) parts.push(`spent · resets in ${formatEta(options.spentUntil, options.now)}`)
  if (options.requests) parts.push(`${plural(options.requests, "request")} today`)
  if (options.twin) parts.push(`same key as ${options.twin}`)
  return parts.length ? parts.join(" · ") : account.integrationID
}

/**
 * Multi-line report: per-account usage for today, then the totals.
 * `labels` maps credential id -> { label, integrationID }.
 */
export function usageReport(summary, labels = {}, now = Date.now()) {
  const rows = new Map()
  for (const account of summary.accounts) {
    const meta = labels[account.id] ?? { label: account.id, integrationID: "unknown" }
    const group = rows.get(meta.integrationID) ?? []
    group.push({ ...account, ...meta })
    rows.set(meta.integrationID, group)
  }

  const lines = [`Today · ${summary.day}`]
  if (!rows.size) lines.push("  no requests recorded yet")
  for (const [integrationID, group] of [...rows.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`  ${integrationID}`)
    for (const account of group) {
      const state = account.spentUntil
        ? `spent · resets in ${formatEta(account.spentUntil, now)}`
        : plural(account.requests, "request")
      lines.push(`    ${account.label.padEnd(34)}${state}`)
    }
  }

  lines.push("")
  lines.push(`Today        ${plural(summary.today.requests, "request")} · ${plural(summary.today.limited, "limit")}`)
  lines.push(`Last 7 days  ${plural(summary.week.requests, "request")} · ${plural(summary.week.limited, "limit")}`)
  lines.push(`All time     ${plural(summary.allTime.requests, "request")} · ${plural(summary.allTime.limited, "limit")}`)
  if (summary.lastSwitch) {
    const reason = summary.lastSwitch.reason === "auto" ? "automatic" : "manual"
    lines.push(`Last switch  ${summary.lastSwitch.label ?? summary.lastSwitch.credentialID} (${reason})`)
  }
  return lines.join("\n")
}
