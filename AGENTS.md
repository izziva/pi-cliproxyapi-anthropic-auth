# AGENTS.md

Decisions specific to this fork, and why they were made. Usage and configuration are in `README.md`.

## Origin

- Forked from [`router-for-me/pi-cliproxyapi-provider`](https://github.com/router-for-me/pi-cliproxyapi-provider) at v1.5.0 (`5a1641b`). It is the git remote `upstream`.
- Claude request shaping is ported from [`gotgenes/pi-anthropic-auth`](https://github.com/gotgenes/pi-anthropic-auth). This was a manual code port, not a git merge: there is no shared history and no remote, so updates are compared and ported by hand.
- See everything the fork changed with `git diff 5a1641b..HEAD`.

## Invariants

- Claude behavior applies only to models of this extension's provider (`cliproxyapi`, or the configured `providerId`) whose ID contains `claude` (case-insensitive). Other models keep the upstream provider's behavior.
- There is one pi provider and one registered API (`cliproxyapi-codex-responses`). The protocol is chosen from the model ID, not by registering a second provider or API.
- CLIProxyAPI owns Anthropic login, OAuth refresh and upstream authentication. This package never logs into Anthropic.
- Never modify the installed pi-ai files. They are shared with pi's stock providers and overwritten by updates.

## Call contract with CLIProxyAPI

| | Claude models | Other models |
| --- | --- | --- |
| Endpoint | `{root}/v1/messages?beta=true` (the Anthropic SDK adds the query) | `{root}/backend-api/codex/responses` |
| Implementation | pi-ai's own `anthropic-messages.js`, unpatched | patched copy of pi-ai's `openai-codex-responses.js` |
| `api` on assistant messages | `anthropic-messages` | `cliproxyapi-codex-responses` |
| API key header | `x-api-key` | `Authorization: Bearer` |
| System prompt | `system[]`, billing header as the first block | `instructions`, or a first `developer` input message for `gpt-` IDs |
| `service_tier` (`/fast`, `/ultrafast`) | never sent | sent when the model supports it |
| WebSocket reset on compaction | skipped, there is no WebSocket | applied |

The catalog is `{root}/v1/models?client_version=pi` for both. Dispatch is at the end of `loadCliproxyCodexStreams` in `extensions/codex-stream.ts` and covers `stream`, `streamSimple`, `rawStream` and `rawStreamSimple`; keep all four aligned, because the compat dispatcher uses the raw ones.

### How the Claude contract changed

1. v1.6.0 (`f318408`): Claude used the Codex endpoint, with the billing header prepended to `instructions`.
2. v1.7.0 and v1.7.1 (`c301ccb`, `b675bbf`): the remaining pi-anthropic-auth prompt transformations were added, still on the Codex payload.
3. `192c65a`: Claude moved to native Anthropic Messages, and the Codex-payload shaping was removed. This avoids translating Codex to Anthropic, keeps thinking signatures, `cache_control` and tool use native, and lets the ported shaping work on the format it was written for.

Before step 3, a live check showed that CLIProxyAPI's `/v1/messages` accepts both `x-api-key` and Bearer, and accepts the billing block in `system`.

Consequences to preserve:

- Claude messages are stamped `anthropic-messages`, so thinking signatures survive replay to Claude and pi drops them when switching to GPT.
- `compat` is cleared on the adapted Claude model, so the Codex mid-conversation effort flag cannot enable Anthropic betas.
- A caller's `onPayload` runs first; Claude shaping is applied to its result.

## Claude request shaping

| File | Role |
| --- | --- |
| `extensions/claude-auth.ts` | Fork-specific: model gate, billing header, adapter for `system` and `messages` |
| `extensions/system-prompt-shaping.ts`, `system-prompt-sections.ts`, `constants.ts`, `debug.ts` | Ported from pi-anthropic-auth; keep them close to the source so updates are easy to compare |

Shaping replaces pi's preamble, drops pi's `docs` section and the `tools` filler, applies the classifier text replacement, and handles mid-conversation section updates the same way. User content such as `project_context` must stay intact.

Billing header:

- It is a separate first `system` block, derived from the first user text. It is not added if already present or if there is no user text.
- The default Claude Code version is `2.1.323`; `PI_ANTHROPIC_AUTH_CLAUDE_CODE_VERSION` overrides it, and an invalid value throws.
- `cc_entrypoint` defaults to `sdk-cli`. The `entrypoint` field overrides it, is read at startup, and falls back to the default with a warning if invalid. It lives in `cliproxyapi.json`, not in a separate config file as in pi-anthropic-auth, so this package has one config file.

### pi-anthropic-auth features reviewed

Last reviewed: v3.8.0, on 2026-12-10.

| Version | Feature | Decision |
| --- | --- | --- |
| v3.6.0 | Billing header on message-thread continuations | Not ported: pi enabled threads only for `api.anthropic.com`. Recheck if pi changes this |
| v3.7.0 | Configurable `entrypoint` | Ported (`9fe844b`) |
| v3.8.0 | `oauth-transport` entry for apps other than pi | Not applicable: CLIProxyAPI handles OAuth |

Its automatic Claude Code version raise and `claude_code_version_too_old` retry are not implemented here. If a new model is rejected for that reason, set the environment variable or update the default.

## Patched Codex module

- pi-ai's Codex module is patched as text at load time because the values to change are not exported. This avoids vendoring over 1200 lines and keeps upstream protocol fixes.
- `32db3ba`: each extension load writes the patched copy to its own `mkdtemp` directory and deletes it after import. The old fixed path in `/tmp` failed with `EACCES` on one machine; the root cause was never confirmed, but the change fixed it. Do not restore the shared cache: it saved only a small file write and could expose a half-written file to a second session.
- pi 1.6 changed the Codex payload: the base prompt became the first input item, and the first effort is pinned natively. `restoreInstructions` and `reshapeNativeConfigurationUpdates` in `codex-stream.ts` map it back to the contract above. Without them, non-GPT models lose `instructions` and the first thinking level change is lost.
- Older hosts still get the injected effort code. The `pi-ai-legacy` dev dependency (pi-ai 1.3.0) exists only to test that path.
- Deleting the file is safe only while the patched module has no dynamic `import()` or `import.meta`.

## TUI

- The end-of-run notification with TPS and token usage was removed on 2026-12-30 because it was not useful. It had no setting, and none was added. Its token counters and `agent_end` handler were removed too.
- The `Elapsed` footer timer stays. The file is still `extensions/tps.ts` and the status key still `tps`; both names are historical.
- When merging `upstream`, do not bring the notification back.

## Known gaps

- `test/upstream-prompt-drift.test.ts` checks the shaping constants against the pi version in `node_modules`, (1.12.0 as of 2026-12-30), which can be older than the pi in use. After a pi update, bump the `@earendil-works` dev dependencies and run the checks: this also shows changes that break the Codex patch or its payload. At runtime, an unrecognized preamble leaves the prompt unshaped and warns once on stderr.
- Not verified live: Claude thinking output. A session alternating GPT and Claude, a mid-session GPT effort change and a non-GPT model were checked on 2026-12-30 with pi 1.12.0.

## Working on this repo

- Run `npm run check` (typecheck, lint, tests). `cache.test.ts` "waits for the remote catalog..." was seen failing intermittently before the Messages change too.
- Unit tests do not prove that CLIProxyAPI accepts a request. After changing the contract, also make a small live request to a Claude model and a GPT model; it uses quota, so ask first.
- `tools/inspect-proxy.mjs` logs metadata of the CLIProxyAPI to Anthropic leg, without prompts or credentials. `tools/anthropic-socks5.mjs` only tunnels TLS, so it shows connections, not payloads. Neither is published to npm.
- When the contract, the shaping or a decision above changes, update this file and `README.md`.
