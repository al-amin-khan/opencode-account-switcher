# OpenCode Account Switcher

An in-session API-key account picker. Add accounts named `alaminkhan` and `dev.alaminkhan`, then choose either with `/switchAccount`.

## Compatibility

Targets OpenCode V2 **2.1.4+** credential and TUI plugin APIs. Previously verified against OpenCode **2.3.0** on Windows, including live account activation. The manual reload contract was checked against 2.6.7 source; the latest implementation has offline regression tests and a synthetic browser smoke test. Live switching on 2.6.7 still needs confirmation.

**Does not run on OpenCode 1.19.4.** Your installed CLI was 1.19.4 when this package was built. Upgrade separately using the official OpenCode installation/migration instructions, then check `opencode --version`. This package does not upgrade or modify your installed CLI.

What is verified and what is not:

- Verified: activation lands on the server and is confirmed by the plugin, and OpenCode uses the newly active credential for the next request (checked live with two accounts, one spent and one fresh).
- Verified: the client contract. `credential.list` is already unwrapped by the generated client and answers with an array; `integration.list` answers with `{ location, data }`. The plugin accepts both, so a codegen change cannot empty the picker.
- Verified by tests only: the TUI command surface (`/switchAccount` and friends) against a fake host.
- Not verified: a human driving the picker inside a real terminal session. Keyboard/dialog rendering still deserves one manual pass.

No real credentials are used by the tests; keys in fixtures are synthetic.

## Install

1. Extract this folder to a permanent location, such as `C:/tools/opencode-account-switcher`.
2. In your project's `opencode.json` or `opencode.jsonc`, append this folder to the V2 **plugins** array. Preserve existing settings:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["C:/tools/opencode-account-switcher"]
}
```

Use your actual extracted folder path, with forward slashes on Windows. Do not point at the ZIP or at src/tui.js. The package exports both the server entry and the TUI entry. OpenCode supplies the plugin runtime; there is no build step or npm install needed for this local package.

3. Start OpenCode once to load the plugin. Subsequent account additions and switches happen inside that running terminal.
4. If using a remote server, configure the local CLI plugin in `cli.json` as described in the official CLI plugin documentation.

## Use

| Command | Action |
|---|---|
| `/addAccount` | Choose provider, enter account name, paste API key |
| `/switchAccount` | Search/select saved accounts grouped by provider |
| `/renameAccount` | Rename a saved account |
| `/removeAccount` | Confirm removal of a saved key |
| /accountUsage | View the terminal usage report |
| /usageDashboard | Open the local visual usage dashboard |

Each command is registered once, exactly as written above. Pick it from the slash menu: OpenCode executes plugin slash commands when they are chosen from the completion list, and a name typed by hand without selecting it is sent to the model as ordinary text.

Earlier versions also registered a lowercase alias for every command. The prompt autocomplete draws one entry per name **and per alias**, so `/addAccount` and `/addaccount` both appeared as separate commands. The aliases are gone, which brings the list to six entries.

Add `alaminkhan`, then `dev.alaminkhan`, using the same provider and different keys. Adding does **not** activate the key. Run `/switchAccount` and select the account you want. The plugin does not create a new conversation or change your selected model. After a manual switch, it calls the native configuration reload when available, waits for the server to rebuild, then verifies the selected credential is still active. This avoids reusing stale provider services. If reload is unavailable or fails, it warns you to run /reload when all sessions are idle. Reload is server-wide; complete running sessions and pending permissions/forms before switching. Both accounts must have access to that model.

The picker shows all native saved API-key credentials, including keys added outside this plugin. OAuth accounts are excluded. Providers requiring extra authentication fields or special connection flows should be configured with native `/connect`; this plugin's add flow stores a plain API key only. Saving a key does not validate its entitlement: the next provider request may reject it.

## Scope and key handling

- Account activation is **per integration on the connected server**, not isolated to this conversation. Other terminals using that server can be affected. Switching another provider does not change the provider of your selected model.
- The plugin blocks switching/removal while its known sessions are running and rechecks after selection. This is a local guard, not an atomic server-wide lock; another client can begin a request concurrently.
- Keys are stored by OpenCode's native credential API. This plugin creates no extra key files and does not log credentials or insert them into model messages.
- The standard OpenCode prompt is **not masked**. The API-key dialog clearly labels this. Enter keys privately. The plugin does not promise memory zeroization or encrypted-at-rest native storage.
- Native credential listing includes secret values; they are immediately mapped to label/ID metadata for the picker and never rendered. Only a non-reversible hash is kept, to detect two labels holding one key.
- Removal deletes OpenCode's saved credential; it does not revoke the key with the provider.
- A failed operation names the failure with credential-looking strings masked. If a request completed but the response was lost, reopen the picker before retrying.
- Activation is confirmed against the server before the plugin reports success. If OpenCode does not report the credential as active, the plugin says so instead of claiming a switch that did not happen.

## When the limit stays after switching

OpenCode's provider enforces its own usage limits, which may depend on accounts, network-level checks, or other criteria. OpenCode should resolve the active credential for new requests. The switcher reloads server configuration after activation to avoid stale provider services. A switch takes effect — but only for requests sent after it, and only if the new account still has allowance. Four traps produce "I switched and it still says the limit is reached":

1. **Two labels, one key.** Saving the same API key twice creates two accounts that share one allowance. Switching between them changes nothing. The picker now marks them `same key as <label>`, `/addAccount` refuses a key that is already saved, and switching to one warns you.
2. **The account is spent too.** An account can be out of free usage while never having been used today (allowances are not a simple per-day reset for every account). Consult the provider account dashboard or check the active account using the native account picker. Local recorded limits are not proof of remaining quota.
3. **The failed turn is still retrying.** A 429 with a long `retryAfterMs` keeps the in-flight attempt on the credential that was resolved when it started. Press Escape to abort the retry, switch, then send the prompt again. The next run resolves the new credential.
4. **The limit is not the account's.** Free models are only served inside OpenCode, and network-level abuse checks can apply regardless of which account is active. If every account reports the limit, the fix is a paid model, your own provider key, or OpenCode Go — not another account.

Verify which account OpenCode really has active:

```powershell
opencode auth list
```

## Verify

With Node.js 20+:

```powershell
cd C:\tools\opencode-account-switcher
npm test
npm run check
```

Automated tests cover creation, selection, cancellation, duplicate names, active-account no-ops, removal, rename, in-flight guards, concurrent UI actions and error redaction using a fake OpenCode host.

Live smoke test:
1. Load in V2 and verify all six commands appear.
2. Add two valid keys for the same provider; confirm adding leaves the existing active account unchanged.
3. Select the first key, send a short prompt, then switch to the second key and send another in the same conversation.
4. Confirm usage under each provider account, model selection and conversation continuity.
5. Try cancelling each dialog, removing a disposable test account and switching during a running response.
6. Confirm server-wide behavior from a second terminal if you use one.

## Uninstall

Remove the package path from your plugins array and restart OpenCode. Native saved accounts remain available; remove them through OpenCode if desired.

## API references

- https://opencode.ai/v2/docs/build/plugins/cli/
- https://opencode.ai/v2/docs/cli/providers/
- https://github.com/anomalyco/opencode/blob/dev/packages/plugin/src/tui/context.ts
- https://github.com/anomalyco/opencode/blob/dev/packages/client/src/promise/generated/types.ts

The implementation uses native `credential.list/create/update/activate/remove`, `integration.list`, dialog APIs and command registration. It does not edit auth.json or the database directly.


### Local usage dashboard
Select /usageDashboard from the slash completion menu. It opens a private loopback-only web dashboard with today, seven-day and 30-day per-account counts, active status, recorded limits and estimated cooldowns. It refreshes local metadata every 15 seconds while visible; it never switches accounts or calls a model. Counts include observed HTTP responses, recorded limit events, and native per-account token usage from completed assistant steps and compaction events with a stored credential ID. The dashboard shows input, output, reasoning, cache read/write, and their aggregate. Tracking begins with this update; historical usage and unattributed calls are excluded. This is not a provider quota meter. Close OpenCode to stop the dashboard. /accountUsage remains available.
Automatic rotation is intentionally disabled: the server observes request outcomes only; only directly selecting a saved account invokes activation. Native reload does not reset provider quotas.