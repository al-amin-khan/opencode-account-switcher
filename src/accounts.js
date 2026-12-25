import { keyID } from "./fingerprint.js";
import { dashboardSnapshot, createUsageDashboard, openDashboard } from "./dashboard.js";
import { load as loadState, update as updateState, summary as usageSummary } from "./state.js";
import { describeAccount, usageReport } from "./usage.js";

// No credential values are sent to model prompts, shell commands, logs or plugin storage.
//
// The generated V2 client is inconsistent about envelopes: `credential.list`
// already unwraps the body (`request(...).then(value => value.data)`) and answers
// with an array, while `integration.list` answers with `{ location, data }`.
// `unwrapList` accepts either, so a codegen change cannot empty the picker.
const unwrapList = response =>
  Array.isArray(response) ? response
    : Array.isArray(response?.data) ? response.data
      : [];

// Server errors can echo credential material; keep the diagnosis, drop the secret.
const safeError = error => {
  const text = error instanceof Error ? `${error.name}: ${error.message}`
    : typeof error === "string" ? error
      : error?.message ? `${error.name ?? "Error"}: ${error.message}` : "unknown error";
  return text
    .replace(/\b(oc_sk|sk-or-v1|sk|vca|vcr|cfut)[-_][A-Za-z0-9_-]{6,}/g, "$1_…")
    .slice(0, 180);
};

export function install(context) {
  const { client, ui, data } = context;
  if (!client.credential?.create || !client.credential?.activate || !context.keymap?.layer)
    throw new Error("Account Switcher requires OpenCode V2 credential and TUI APIs (target: 2.1.4+).");
  let locked = false;
  let dashboard;
  const location = () => context.location ?? data.location.default();
  const toast = (message, variant = "info") => ui.toast.show({ title: "Accounts", message, variant });
  const idle = () => {
    if (data.session.list().some(s => data.session.status(s.id) === "running" || data.session.permission?.list?.(s.id)?.length || data.session.form?.list?.(s.id)?.length)) {
      toast("Wait for running sessions, permissions and forms to finish before changing accounts.", "warning");
      return false;
    }
    return true;
  };
  const refresh = () => {
    for (const name of ["integration", "provider", "model"]) data.location[name].invalidate(location());
  };
  // Metadata only. The secret is reduced to a hash used to detect duplicates.
  const accounts = async () => unwrapList(await client.credential.list())
    .filter(e => e?.value?.type === "key")
    .map(({ id, integrationID, label, active, value }) => ({
      id, integrationID, label, active, keyID: keyID(value.key),
    }));
  // Labels that share one API key share one usage limit: switching between them
  // looks like it worked but cannot reset a reached limit.
  const withTwins = entries => entries.map(entry => {
    const twin = entries.find(other => other.id !== entry.id && other.keyID === entry.keyID);
    return { ...entry, twin: twin?.label, sameIntegration: twin?.integrationID === entry.integrationID };
  });
  // Usage counters are written by the server part; the TUI only reads them.
  const scan = () => usageSummary(loadState());
  const currentProvider = () => {
    try { return context.model?.current?.()?.providerID; } catch { return undefined; }
  };
  // Attach today's counters and the spent countdown to each account, then put the
  // provider the current model actually uses first: switching another provider does
  // nothing for this conversation.
  const decorate = async entries => {
    const usage = scan();
    const byId = new Map(usage.accounts.map(account => [account.id, account]));
    const current = currentProvider();
    return withTwins(entries.map(entry => {
      const counter = byId.get(entry.id);
      return { ...entry, requests: counter?.requests ?? 0, spentUntil: counter?.spentUntil, current: entry.integrationID === current };
    })).sort((a, b) =>
      Number(b.current) - Number(a.current) ||
      b.requests - a.requests ||
      a.label.localeCompare(b.label));
  };
  const labelInput = value => {
    const label = value?.trim();
    if (!label || label.length > 80 || /[\x00-\x1f\x7f]/.test(label)) {
      toast("Use a name of 1–80 characters without control characters.", "warning");
      return;
    }
    return label;
  };
  const duplicate = async (integrationID, label, except) => (await accounts()).some(
    e => e.id !== except && e.integrationID === integrationID && e.label.toLowerCase() === label.toLowerCase());
  const selectAccount = async title => {
    const entries = await decorate(await accounts());
    if (!entries.length) { toast("No saved API-key accounts. Use /addAccount first."); return; }
    const id = await ui.dialog.select({
      title,
      options: entries.map(e => ({
        title: e.label + (e.active ? " (active)" : ""), value: e.id,
        category: e.current ? `${e.integrationID} · current model` : e.integrationID,
        description: describeAccount(e, {
          currentIntegration: currentProvider(), spentUntil: e.spentUntil,
          requests: e.requests, twin: e.twin, now: Date.now(),
        }),
      })),
    });
    return entries.find(e => e.id === id);
  };
  const switchAccount = async () => {
    if (!idle()) return;
    const selected = await selectAccount("Switch account — applies to this server");
    if (!selected || !idle()) return;
    const fresh = (await decorate(await accounts())).find(e => e.id === selected.id);
    if (!fresh) return toast("Account was removed. Reopen the picker.", "warning");
    if (fresh.active) return toast(fresh.label + " is already active for " + fresh.integrationID + ".");
    await client.credential.activate({ credentialID: fresh.id });
    // Trust the server, not the request: confirm the activation landed before
    // reporting success, otherwise "switched" would be a lie.
    const confirmed = (await decorate(await accounts())).find(e => e.id === fresh.id);
    if (!confirmed?.active)
      return toast("OpenCode did not activate " + fresh.label + ". Nothing changed; check server logs.", "error");
    try {
      updateState(current => {
        current.lastSwitch = {
          integrationID: fresh.integrationID, credentialID: fresh.id,
          label: fresh.label, at: Date.now(), reason: "manual",
        };
        return current;
      });
    } catch {}
    try {
      if (typeof client.location?.reload !== "function") {
        refresh();
        return toast("Account activated, but server reload is unavailable. Run /reload before sending another prompt.", "warning");
      }
      if (!idle()) {
        refresh();
        return toast("Account activated, but a session became busy. Run /reload when idle before sending another prompt.", "warning");
      }
      await client.location.reload();
      const afterReload = (await accounts()).find(e => e.id === fresh.id);
      if (!afterReload?.active)
        return toast("The account changed during server reload. Reopen /switchAccount before sending another prompt.", "warning");
      refresh();
    } catch (error) {
      return toast("Account activated, but server refresh could not be confirmed: " + safeError(error) + ". Run /reload when idle before sending another prompt.", "warning");
    }
    if (fresh.twin)
      return toast("Switched " + fresh.integrationID + " to " + fresh.label +
        ", but it shares its API key with " + fresh.twin +
        ": the usage limit is the same, so this cannot lift it.", "warning");
    if (fresh.spentUntil)
      return toast("Switched " + fresh.integrationID + " to " + fresh.label +
        ", but it hit a limit recently (resets in " + Math.ceil((fresh.spentUntil - Date.now()) / 60000) +
        "m). The next request probably fails again.", "warning");
    toast("Switched " + fresh.integrationID + " to " + fresh.label + ". Server configuration refreshed. Send the next prompt.", "success");
  };
  const accountUsage = async () => {
    const entries = await accounts();
    const labels = Object.fromEntries(entries.map(e => [e.id, { label: e.label, integrationID: e.integrationID }]));
    await ui.dialog.alert({ title: "Account usage", message: usageReport(scan(), labels) });
  };
  const addAccount = async () => {
    const response = await client.integration.list({ location: location() });
    const integrations = unwrapList(response).filter(e => e.methods.some(m => m.type === "key"));
    if (!integrations.length) return toast("No API-key integrations available. Configure a provider with /connect first.");
    const integrationID = await ui.dialog.select({
      title: "Add account — provider",
      options: integrations.map(e => ({ title: e.name, value: e.id, description: e.id })),
    });
    if (!integrationID) return;
    const input = await ui.dialog.prompt({ title: "Account name", placeholder: "alaminkhan or dev.alaminkhan" });
    if (input === undefined) return;
    const label = labelInput(input);
    if (!label) return;
    if (await duplicate(integrationID, label)) return toast("That account name already exists for this provider.", "warning");
    let key = await ui.dialog.prompt({
      title: "API key (visible while entering)",
      description: "This input is NOT masked. Paste privately. It is not sent to chat. Escape cancels.",
      placeholder: "Paste your API key",
    });
    if (key === undefined) return;
    key = key.trim();
    if (!key || /[\r\n]/.test(key)) return toast("Enter one non-empty API key.", "warning");
    const id = keyID(key);
    const clash = (await accounts()).find(e => e.keyID === id);
    if (clash) {
      return toast("That API key is already saved as " + clash.label + " (" + clash.integrationID +
        "). A second entry shares its usage limit, so switching to it would not help.", "warning");
    }
    try {
      await client.credential.create({ integrationID, label, value: { type: "key", key }, activate: false });
    } finally { key = undefined; }
    refresh();
    toast("Saved " + label + ". Use /switchAccount to activate it.", "success");
  };
  const renameAccount = async () => {
    const selected = await selectAccount("Rename account");
    if (!selected) return;
    const input = await ui.dialog.prompt({ title: "New account name", value: selected.label });
    if (input === undefined) return;
    const label = labelInput(input);
    if (!label) return;
    if (await duplicate(selected.integrationID, label, selected.id))
      return toast("That account name already exists for this provider.", "warning");
    await client.credential.update({ credentialID: selected.id, label });
    refresh();
    toast("Renamed account to " + label + ".", "success");
  };
  const removeAccount = async () => {
    if (!idle()) return;
    const selected = await selectAccount("Remove saved account");
    if (!selected) return;
    const confirmed = await ui.dialog.confirm({
      title: "Remove account?",
      message: "Remove " + selected.label + " from " + selected.integrationID +
        "? This removes the saved key from OpenCode; it does not revoke the provider key.",
    });
    if (!confirmed || !idle()) return;
    await client.credential.remove({ credentialID: selected.id });
    refresh();
    toast("Removed " + selected.label + ".", "success");
  };
  const usageDashboard = async () => {
    if (!dashboard) dashboard = await createUsageDashboard(async () => dashboardSnapshot(await accounts(), loadState()));
    try {
      await openDashboard(dashboard.url);
      toast("Opened local read-only usage dashboard.", "success");
    } catch {
      await ui.dialog.alert({ title: "Usage dashboard", message: "Open this local address in your browser: " + dashboard.url });
    }
  };
  const handlers = { switchAccount, accountUsage, usageDashboard, addAccount, renameAccount, removeAccount };
  const run = handler => async () => {
    if (locked) return;
    locked = true;
    try { await handler(); }
    catch (error) {
      // Name the actual failure (sanitized) instead of hiding it, so a broken
      // client method reads as a diagnosis rather than a mystery.
      toast("Account operation failed: " + safeError(error) + ". Nothing was changed; reopen the picker to check state.", "error");
    } finally { locked = false; }
  };
  context.keymap.layer(() => ({
    mode: "global",
    commands: Object.entries(handlers).map(([name, handler]) => ({
      id: "account-switcher." + name,
      title: name.replace(/([A-Z])/g, " $1").replace(/^./, first => first.toUpperCase()),
      group: "Accounts", palette: true,
      // Do not add `aliases`: the prompt autocomplete renders every alias as its
      // own entry, so `/addAccount` and `/addaccount` appeared as two commands.
      slash: { name }, run: run(handler),
    })),
  }));
  return () => dashboard?.close();
}
