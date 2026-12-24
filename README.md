# Save a TypeScript job from Pi

`/first-job` saves a request in SQLite. You can quit Pi before your function
runs, finish the job from a terminal, then read the result by ID.
`/first-export` runs a complete synthetic CSV exercise instead.

## Load the commands once

Use the npm build of [Pi](https://pi.dev/) 1.11.0, Git, Node 24.24.0+ on
24.x and npm 11. Start in a private project you trust. To try the sample
first, make a fresh directory in Bash or Zsh. Stop if a command fails.

```sh
mkdir -m 700 pi-worker-demo &&
cd pi-worker-demo &&
printf '%s\n' 'export function total({ orders }: { orders: number[] }) {' \
  '  return { total: orders.reduce((a, b) => a + b, 0) }' '}' > report.mts &&
printf '%s\n' '{"orders":[7,12]}' > sample.json
```

Review the [extension](index.js) and its [one locked dependency](package-lock.json).
Extensions run with your permissions. Set `REV` to the full commit ID you
reviewed in this repository, then run

```sh
npm_config_ignore_scripts=true pi --no-session --no-tools --no-mcp \
  --no-extensions --no-skills --no-prompt-templates --no-context-files \
  -e "git:github.com/primitivesystemsdev/pi-first-worker@${REV:?set REV}"
```

Pi fetches the Git source and installs [first-worker 0.11.0](https://www.npmjs.com/package/@primitivesystemsdev/first-worker/v/0.11.0)
in its package cache on first use. The `-e` flag loads the extension for this
invocation without adding it to your settings. You can add `--offline` after
the first successful load. Keep the cache private.

Review any trust prompt. Select **/first-job** from the slash menu. If the
command is missing, quit. Unrecognized text can reach a model. Neither
command needs a model, API key or hosted job.

To use the commands across sessions, [install them for one project](#keep-the-commands-in-one-project).

## Pick up the same request after leaving Pi

Enter `./report.mts#total` for the sample. [Node treats `.mts` as ESM](https://nodejs.org/docs/latest-v24.x/api/typescript.html#determining-module-system)
even if a parent `package.json` sets `"type": "commonjs"`. In a CommonJS app,
choose `.mts` for a new TypeScript module with ESM exports before saving a
request. Keep any existing worker with its original entry and queue.

For your own job use a named export from a project-relative ESM file and put
up to 256 KiB of synthetic JSON in `sample.json`. Use a repeatable calculation.
Keep quick sums like this one inline in a real application.

Check the destination before confirming. Pi creates `first-job/`, saves
the original input as `report-1` and checks the saved bytes and job
definition without importing your function. Expect one pending job and
zero completed. The command refuses an existing worker directory.

Quit Pi. Open a fresh terminal in the same project. Review the generated
worker, `first-job/job.json`, your module and its imports. If Pi closed
before you saw a receipt, use this same check. Keep the original
`sample.json`, including spaces and line endings.

```sh
node first-job/worker.mjs confirm report-1 < sample.json
```

This reads the queue without saving a request or running the function.
Read the JSON `status` before continuing.

- `pending` means the request matches. If no worker is active, run the
  commands below. Pickup runs your code with your normal permissions.
- `succeeded` means the request matches and the result is ready. Skip
  `work-next` and run the last two commands.
- Stop on `conflict`, even though the comparison exits successfully. The
  input or job definition differs. A failed check leaves the save
  unconfirmed. Keep the original queue and don't resubmit.

```sh
node first-job/worker.mjs work-next --id report-1 &&
node first-job/worker.mjs result report-1 &&
node first-job/worker.mjs summary
```

Expect a pending receipt, a successful pickup, `{"total":19}` and
`{"pending":0,"completed":1}`. Keep the database private on one persistent
host. It can contain inputs and results.

## Recover an interrupted job

- Lost a reply? [Check the original bytes](#pick-up-the-same-request-after-leaving-pi)
  before pickup. Two workers can race. Keep external effects safe to repeat.
- Workers generated before 0.11.0 lack `confirm`. Keep the original
  worker with its queue. `node first-job/worker.mjs status report-1` checks
  the ID alone. Stop if you can't establish that the input matches.
  Updating Pi's extension leaves existing workers unchanged.
- A function that calls `process.exit(0)` before returning JSON makes
  pickup fail and leaves the request pending. Check why it exited before
  retrying. Return a JSON value for a valid empty result.
- If the entry file changed, restore its reviewed bytes and dependencies
  before pickup. The worker checks the entry file only. Review any change
  to the generated worker itself before running it.
- `summary` counts the whole queue. Running jobs still count as pending.
  A missing queue or failed read means the counts are unknown.

## Try the CSV exercise

Select **/first-export** in an empty private project and confirm.
It creates `first-export/`, generates 100,000 rows in a separate process,
retries the same export and checks the digest and an idle queue.

## Keep the commands in one project

If you use Pi here regularly, [install the package locally](https://docs.earendil.com/pi/latest/packages).
Start in a private project you already trust in Pi. Set `REV` to the
full commit ID you reviewed [above](#load-the-commands-once). This writes
`.pi/settings.json`. If you share that file, other people who trust the
project can load the extension too.

```sh
worker_repo=github.com/primitivesystemsdev/pi-first-worker
npm_config_ignore_scripts=true pi install --local "git:$worker_repo@${REV:?set REV}" &&
pi list &&
test "$(git -C ".pi/git/$worker_repo" rev-parse HEAD)" = "$REV" &&
printf 'Checked out %s\n' "$REV"
```

Look for the same commit under **Project packages** and after **Checked out**.
Restart Pi from this directory without `-e` or `--no-extensions`. The latter
hides installed extensions. Other enabled extensions can load as usual.

```sh
pi --offline --no-session --no-tools --no-mcp \
  --no-skills --no-prompt-templates --no-context-files
```

To change revisions, review another full commit and repeat the install block
with `REV` set to that commit. Pi 1.11.0 can report a new revision as up to date
when `pi update` actually kept the old pin. Keep your work outside Pi's
managed checkout. Pi replaces its contents when switching commits.

To remove the commands, quit Pi and run this from the same project.

```sh
pi remove --local git:github.com/primitivesystemsdev/pi-first-worker &&
pi list
```

The entry should disappear from **Project packages**. Pi may leave an empty
package list and `.pi/git/.gitignore`. Personal installs and the separate
`-e` cache are unaffected. A pending job stays in `first-job/`. You can
[finish it in a terminal](#pick-up-the-same-request-after-leaving-pi)
even after removing the extension.

## Verify the extension

From a reviewed checkout, run `npm ci --ignore-scripts --no-audit --no-fund`
and `npm test`. Tests use simulated terminal choices and real local workers.
The extension registers only the two slash commands.

Adapted from the [Pi example](https://github.com/primitivesystemsdev/examples/tree/3faa6a3e27116377d861639d9469af1fa2569dec/examples/pi-first-export).
The [extension](index.js) and [tests](index.test.js) are first-party examples covered by the [MIT license](LICENSE).
