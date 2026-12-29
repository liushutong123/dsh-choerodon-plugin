# dsh-choerodon User Manual (English)

> 中文：[USAGE.zh.md](./USAGE.zh.md)

Brings Choerodon into DeepSeek Harness: account, organization and project, task board, issue read/write,
skill execution, test environments, AI companion, and model wiring.

**Frontend work:** When opening an issue session, select frontend mode and the actual frontend repository. Use the project's scripts and check page interactions. Document any missing API support for the backend team. Frontend mode skips automatic seed configuration. Backend mode remains the default.

**Switch models:** Pick a model at the top of AI Companion for the next turn, or switch back to the DSH default. Neither action changes the global DSH setting.

---

## 1. What it is for

Work inside DSH instead of tab-hopping:

- Kanban by status lane, defaulting to issues assigned to you
- Read and edit issues: status, assignee, comments, worklog, estimates, description, modules, labels, epic, sprint
- Start a session from an issue — the full issue text lands in context and the model continues from there
- Platform skills (test engineer, requirements analyst, …) load in-session, and can actually run the skill's own scripts
- Review before delivery, idempotent write-back — one timeout will not post the same comment twice
- Register local test environments (gateway, database, Redis) once, pick one when creating a session

---

## 2. Install

Requires DSH `>=0.2.3-alpha.2 <0.3.0` (compatible from 0.2.2-rc.5).

```
dsh plugin --profile <profile> add git+https://github.com/liushutong123/dsh-choerodon-plugin.git
```

Or let the agent run:

```
plugin_manager install_bundle target=git+https://github.com/liushutong123/dsh-choerodon-plugin.git
```

**Restart DSH afterwards.** The Choerodon entry appears in the sidebar, and `dsh-choerodon` shows up in
Settings → Plugins.

> Developing from source: `node_modules/dsh-choerodon` is a junction into the source tree.
> `client.js` reloads on page refresh; `index.js` is the Host half and **loads once per process — restart is required**.
> Refreshing only gives you a new UI over old tools.

---

## 3. First run

1. Sidebar → Choerodon → "Model access" → sign in. Three ways:
   - account and password
   - browser authorization (sign in on the Choerodon web page, token comes back)
   - paste an access token
2. Pick organization and project.
3. Click "Refresh and wire models". The plugin reuses one persistent conversation named `DSH Model Proxy`
   under that project and publishes the available models into the DSH model picker with a `choerodon-` prefix.
4. For real-environment testing, add environments under the "Test environments" tab (gateway URL, database, Redis).
   Credentials stay local in `$DSH_HOME/choerodon-harness/test-environments.json`; the UI only echoes whether a password exists.

**Limitation**: Choerodon model endpoints are conversation-scoped (path carries `conversations/{id}`), so each
organization + project pair reuses one proxy conversation, which is visible in the Choerodon web app.
Sign-in uses the OAuth implicit flow with no refresh token — expiry means signing in again.

---

## 4. Four options when creating a session

Open an issue on the board → session dialog, bottom section:

| Option | Effect |
|---|---|
| **Test environment** | Attach a registered environment; its address and auth mode summary go into the session's first message |
| **Allow frontend edits** | Off means interface-change docs only, no frontend repo writes |
| **Completion review** | When on, the model must pass evidence review before saying "done": no real check with `exitCode=0`, or a check that never re-passed, yields `pending` |
| **Auto write-back after review** | When on, a `complete` verdict posts the delivery comment directly instead of asking each time |

The last two default to off and are **per session** — they are injected into that session's working agreement
and do not affect other sessions.

The working agreement also always states: **Git stays local** — no `add`, no `commit`, no `push` unless you ask,
and the model must name the repo, branch, and whether uncommitted changes would be included.

---

## 5. Using it in a session

Plain language works:

```
show me my issues waiting for test
move PROJ-456 to me and advance it to In Progress
write 3 test cases for this issue and export to Excel
this one is done, write the delivery comment
```

The model picks the right tool. 26 tools are registered; the common ones:

| Task | Tool |
|---|---|
| Board / search / detail | `choerodon_board`, `choerodon_search`, `choerodon_issue` |
| Status / assignee / fields | `choerodon_update`, `choerodon_update_fields`, `choerodon_change_type` |
| Comments / worklog / estimates | `choerodon_comment`, `choerodon_worklog`, `choerodon_estimate` |
| Create / copy / delete | `choerodon_create_issue`, `choerodon_delete_issue` (delete requires `confirm: true`) |
| Development records | `choerodon_development` (branches, commits, merge requests) |
| Screenshots / attachments | `choerodon_issue_image`, `choerodon_attachment_url` |
| Branch and worktree | `choerodon_worktree` |
| Spreadsheet export | `choerodon_export_excel` |
| Skills | `use_skill`, `read_skill_file`, `run_skill_script` |

---

## 6. Delivery chain: review, then write back

### 6.1 Review

With "Completion review" enabled, the model calls `choerodon_review_completion` before delivering, passing the
commands it actually ran with their exit codes. The gate is mechanical:

- no check with `exitCode=0`, or a failed check never re-passed → `pending`
- a check without an exit code (`null`) counts as never run, not as passed
- plans, self-reports, and read-only browsing never count

The result carries `blockers` so the model knows what is missing; a delivery comment draft is produced only on `complete`.

### 6.2 Three-phase write-back

The problem with a bare `PUT` is not failure to write — it is not knowing whether it wrote. So it is split:

```
prepare   captures version and status as a baseline, issues a writeId, valid for 5 minutes
commit    actually posts the comment or transitions status
          server 4xx (400/401/403/409/422) → failed     nothing took effect, safe to re-prepare
          timeout / 5xx / connection drop   → uncertain  may have taken effect, reconcile only
reconcile re-checks by kind: status by current statusId, comment by scanning pages for the marker
```

- While a write is unverified, a new `prepare` is refused — that is the price of never double-posting
- Delivery comments end with `DSH 交付记录 · <writeId>`; reconciliation also recognises Harness's `Harness 交付记录 · <writeId>`
- Once you confirm on the web that nothing took effect, `reconcile` with `allowRetry: true` clears the block

---

## 7. Task memory

Long tasks span turns and days; compaction loses the middle. `choerodon_task_memory` persists state separately:

- Six fields: constraints, decisions, completed, next steps, key files, checks
- Array fields are **whole-group replacements**, not appends
- `pinnedNotes` and `persistentConstraints` belong to the human; tools cannot change them
- `start` opens a new goal, `activate` returns to an old one (issue binding restored), only `complete` marks completion
- The key is the issue number, not the session id — the same issue from the board and from the AI companion shares one memory

Stored at `$DSH_HOME/choerodon-harness/memory/<issue>.json` (mode 0600).

---

## 8. Asset repository (optional)

`choerodon_asset` operates a local Git repository for project rules, memory, and shared artifacts.

The repository root is resolved in this order: tool argument `path` → plugin config `assetRepoPath` →
environment variable `DSH_AGENTS_HOME`. If all three are empty the feature stays off. Anyone who already keeps
a shared rules/memory repository usually has `DSH_AGENTS_HOME` set and needs no extra configuration.

You can also point it at another repository in the plugin config:

```json
{
  "assetRepoPath": "D:/work/project-assets"
}
```

| Action | Behaviour |
|---|---|
| `status` | Branch, remote, upstream, uncommitted count, ahead/behind |
| `pull` | `fetch --prune` + `merge --ff-only`; **refuses when the worktree is dirty**, so your edits are never overwritten |
| `push` | **Off by default.** No `add`, no `commit`, no `push`; only with an explicit request plus `confirm: true`, and only already-committed commits |
| `read` | Reads a file from inside the repository |

Pushes are refused when uncommitted files look like credentials (`.env`, `.credentials.yaml`, `*.pem`, `*.pfx`).
No force push, reset, clean, or rebase.

---

## 9. Troubleshooting

**"Plugin version mismatch" banner**
`index.js` changed but the process is old. Restart DSH — refreshing the page is not enough.

**New tools are missing**
Same cause. Also check that the install path still points at your source tree (a broken junction silently installs the old version).

**A write is stuck at `uncertain`**
By design. Check the web UI for whether the comment or status actually landed:
- it landed → `choerodon_deliver` `action=reconcile`, which flips it to `done`
- it did not → same call with `allowRetry: true`, then `prepare` again

**`choerodon_development` returns `available: false`**
The devops service is absent or the account lacks permission. The tool returns the server's own message rather than
claiming "no linked records". Write the delivery comment from what the tool actually returned.

**Exported Excel opens blank or garbled**
Use `choerodon_export_excel`; do not hand-build a CSV and rename it. Headers are blue-on-white, body wraps automatically.

**A large result came back as a fragment plus an `outputId`**
The result exceeded 24,000 characters and was written to disk. Use `choerodon_read_output` with the `outputId`,
supporting `offset` / `limit` / `column` / `pattern`; the original query is not re-run.

**`c7n` commands inside a skill do nothing**
Capabilities this environment does not have (deployment, pipelines, knowledge base, Feishu) are stated plainly instead of faked.
`run_skill_script` needs `uv` locally (or `DSH_UV` pointing at it).

---

## 10. Where data lives

All under `$DSH_HOME/choerodon-harness/`, all mode 0600, each safe to delete on its own:

| Path | Content | If deleted |
|---|---|---|
| `state.json` | Sign-in credentials, device identity, recent issues | Sign in again |
| `memory/<issue>.json` | Goal ledger, six fields, evidence chain | Loses current task memory; the issue itself is untouched |
| `deliveries.json` | Write-back ledger | Loses unverified write records; existing remote comments remain |
| `outputs/<outputId>.txt` | Full truncated tool output (128 MiB / 7-day rolling) | Old `outputId`s expire; just query again |
| `test-environments.json` | Test environment list (with credentials) | Re-register environments |

Do not copy `state.json` to another machine; sign in again after installing.
