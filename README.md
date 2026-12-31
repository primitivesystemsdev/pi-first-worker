# Save a TypeScript job from Pi

`/first-job` saves a request in SQLite. Close Pi, reopen the project and
use `/check-first-job` to see whether the save went through. You can finish
the job in a terminal and read its result by ID.
`/first-export` runs a synthetic example. [Save or check its CSV](#try-the-csv-exercise)
after closing Pi.

The queue and results stay in your project. After setup the sample needs
no network connection. Pi can still use the network, and when you pick up
your own function it runs with your permissions. Keep the folder private.

Already installed with `pi install --local`? Check the revision under
**Project packages** with `pi list`. Keep that copy and restart Pi in the
same trusted project without `-e` or `--no-extensions`.
If you already tried saving a job, [check it first](#check-the-save-after-a-restart).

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

Review the [extension](https://github.com/primitivesystemsdev/pi-first-worker/blob/694ddb114ad39604dac4d83cd4948d00fa77910c/index.js)
and its [locked dependency](https://github.com/primitivesystemsdev/pi-first-worker/blob/694ddb114ad39604dac4d83cd4948d00fa77910c/package-lock.json).
Pi extensions run with your permissions. You can [run the tests first](#verify-the-extension)
without opening Pi.

```sh
REV=694ddb114ad39604dac4d83cd4948d00fa77910c
npm_config_ignore_scripts=true pi --no-session --no-tools --no-mcp \
  --no-extensions --no-skills --no-prompt-templates --no-context-files \
  -e "git:github.com/primitivesystemsdev/pi-first-worker@${REV:?set REV}"
```

Pi fetches the Git source and installs [first-worker 0.54.0](https://www.npmjs.com/package/@primitivesystemsdev/first-worker/v/0.54.0)
in its package cache on first use. The `-e` flag loads the extension for this
invocation without adding it to your settings. You can add `--offline` after
the first successful load. Keep the cache private.

Review any trust prompt. Select **/first-job** from the slash menu. If the
command is missing, quit. Unrecognized text can reach a model. These three
commands work without a model, API key or hosted job.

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
zero completed. If `first-job/` already exists, keep the original files and
choose **/check-first-job** to check the original save. Do not submit again.

## Check the save after a restart

Quit Pi, even if the reply never appeared. Keep the original project and
`sample.json`, including spaces and line endings. From that directory,
[load the same revision](#load-the-commands-once) again. Pick
**/check-first-job** from the slash menu. Leave out the setup step that
writes the sample files.

Review `first-job/worker.mjs` and `first-job/job.json` before confirming.
The extension checks the generated worker and input parser against its
installed package. It asks the worker to compare the input and job
definition with the saved request. This check won't run your function,
resubmit the job or show the input or result. Keep the project private
and stable while you check it.

If you closed Pi or removed the extension, you can make the same
comparison from the original project with the reviewed worker.

```sh
node first-job/worker.mjs confirm report-1 < sample.json
```

Read the status before continuing. A successful command can report a conflict.

- **Pending.** The request matches. Review your module and its imports.
  If no worker is active, use the pickup command below. It runs your
  code with your normal permissions and a two-minute limit.
- **Succeeded.** The request matches and the result is ready.
  [Read the result](#read-the-result) without another pickup.
- **Conflict or error.** Stop. Keep the queue and original files. A
  different job definition or even an extra newline can change the match.
  A missing queue leaves the save unconfirmed. Don't resubmit.

Only for a matching pending request, run

```sh
node first-job/worker.mjs work-checked report-1 --timeout-ms 120000 < sample.json &&
node first-job/worker.mjs confirm report-1 < sample.json
```

### Read the result

After a `succeeded` receipt, run

```sh
node first-job/worker.mjs result-checked report-1 < sample.json &&
node first-job/worker.mjs summary
```

Expect `{"total":19}` and `{"pending":0,"completed":1}`. The checked commands
compare the input again at pickup and read time. Keep the database private
on one persistent host. It can contain inputs and results.

## Recover an interrupted job

- Lost a reply? [Check the original bytes](#check-the-save-after-a-restart)
  before pickup. Two workers can race. Keep external effects safe to repeat.
- Already using the [0.11.0 worker](https://github.com/primitivesystemsdev/pi-first-worker/tree/e1be504de35d2b9a6e2b7a60efe47f63cc183ebd#pick-up-the-same-request-after-leaving-pi)?
  Keep it with its queue and use that revision's terminal steps. Updating
  the extension leaves existing workers alone. This version refuses to run
  a different worker from `/check-first-job`.
- Workers generated before 0.11.0 lack `confirm`.
  `node first-job/worker.mjs status report-1` checks the ID alone.
  Stop if you can't establish that the input matches.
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
The CSV stays in SQLite. Even if Pi closed before showing the reply,
check the original project in a terminal. Don't repeat `/first-export`.
If that folder already exists, the command stops before the prompt.
Keep the SQLite files together. First check that `first-export/` is the
original folder. Stop if it’s a link. Review `worker.mjs` and verify
its matching `first-export.sqlite`. Stop if you're unsure.

```sh
(cd first-export && node worker.mjs status november)
```

Stop on error or if the ID and month aren't `november` and `2026-11`.
If the request is `pending`, let any running worker finish and check again.
If Pi has exited and no worker is running, finish just that request.

```sh
(cd first-export && node worker.mjs work november && node worker.mjs status november)
```

Only after `succeeded`, save a new copy if `november.csv` is unused.
Use macOS or Linux on a local disk that supports hard links.

```sh
(cd first-export && node save-csv.mjs november 2026-11 november.csv)
```

If the file already exists or you missed the save reply, check it in place.

```sh
(cd first-export && node save-csv.mjs --check november 2026-11 november.csv)
```

Expect `verified` for a byte match (100,000 rows, 2,377,880 bytes).
Stop on any error. Keep the original database and file.

## Keep the commands in one project

To use all three commands across sessions, [install the package locally](https://docs.earendil.com/pi/latest/packages).
This example uses the npm build of Pi 1.11.0 and first-worker 0.54.0.
Review the [pinned extension](https://github.com/primitivesystemsdev/pi-first-worker/tree/694ddb114ad39604dac4d83cd4948d00fa77910c)
before running this in a private project you trust.

Pi saves the pin in `.pi/settings.json`. If you commit that file, Pi can
install the extension for others who trust the project. Review any trust
prompt during install or startup. If you decline, Pi skips project commands.

```sh
REV=694ddb114ad39604dac4d83cd4948d00fa77910c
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

Look for **/first-job**, **/check-first-job** and **/first-export** in the
slash menu. If a command is missing, quit before submitting any text.

To switch revisions, change the value of `REV` in the block to the commit you
reviewed and rerun the block. Pi 1.11.0 can report a new revision as up to date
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
[finish it in a terminal](#check-the-save-after-a-restart)
even after removing the extension.

## Verify the extension

To try the sample revision without installing Pi, start in a fresh parent
directory. Use Node 24.24.0 on 24.x and npm 11. Review the files before
running the tests.

```sh
git clone --no-checkout https://github.com/primitivesystemsdev/pi-first-worker.git &&
cd pi-first-worker &&
git checkout --detach 694ddb114ad39604dac4d83cd4948d00fa77910c
```

Check `git rev-parse HEAD` against the full ID above. Stop if it differs.

```sh
npm ci --ignore-scripts --no-audit --no-fund &&
node --test index.test.js
```

The tests use simulated terminal choices and real local workers. You can
see what happens after a lost reply, a changed input or a declined save.
[Checks on the current version](https://github.com/primitivesystemsdev/pi-first-worker/actions/workflows/verify.yml)
also verify that the package tells Pi to load the file under test.

Adapted from the [Pi example](https://github.com/primitivesystemsdev/examples/tree/3faa6a3e27116377d861639d9469af1fa2569dec/examples/pi-first-export).
The [extension](index.js) and [tests](index.test.js) are first-party examples covered by the [MIT license](LICENSE).
