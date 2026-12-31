import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { checkJobInput, workerRuntimeError } from "@primitivesystemsdev/first-worker/examples/check-job-input.mjs";

const run = promisify(execFile);
const cli = createRequire(import.meta.url).resolve("@primitivesystemsdev/first-worker/examples/first-worker.mjs");
const sampleLimit = 262_144;

export default function firstExport(pi) {
  register("first-export", "Create a local SQLite worker and replay a synthetic CSV export");
  register("first-job", "Queue sample.json for your TypeScript or JavaScript function without running it");
  register("check-first-job", "Check whether /first-job saved report-1 without running your function");

  function register(name, description) {
    pi.registerCommand(name, { description, handler });
    async function handler(args, ctx) {
      if (!ctx.hasUI || ctx.mode !== "tui") throw new Error(`Use /${name} in the Pi terminal.`);
      if (args.trim()) return ctx.ui.notify(`Usage: /${name}`, "warning");
      if (ctx.isProjectTrusted?.() !== true) {
        return ctx.ui.notify("Use a private project you trust in Pi.", "warning");
      }
      // Keep this extension on Node 24 and check the generator's minimum before prompting.
      if (!process.versions.node.startsWith("24.") || workerRuntimeError() ||
          process.versions.bun || process.getBuiltinModule("node:sea").isSea()) {
        return ctx.ui.notify("Run the npm version of Pi on Node 24.24.0+ (24.x).", "error");
      }

      const { cwd, signal } = ctx;
      if (signal?.aborted) return;
      const changed = () => cwd !== ctx.cwd || ctx.isProjectTrusted() !== true;
      if (typeof cwd !== "string" || !isAbsolute(cwd) || /\p{Cc}/u.test(cwd) ||
          !(await stat(cwd))?.isDirectory()) {
        return ctx.ui.notify("Open a private project directory first.", "warning");
      }
      if (signal?.aborted || changed()) return;
      async function node(at, argv, input) {
        signal?.throwIfAborted();
        if (changed()) throw new Error("Project changed");
        const task = run(process.execPath, argv, { cwd: at, env: {}, signal, timeout: 30_000, maxBuffer: 65_536 });
        if (input) await Promise.all([task, pipeline([input], task.child.stdin)]);
        return task;
      }

      if (name === "first-job") return stageJob(ctx, cwd, changed, node);
      if (name === "check-first-job") return checkJob(ctx, cwd, changed, node);
      const dir = join(cwd, "first-export");
      const recovery = "If you tried to save November, don't resubmit. Keep the original SQLite files together. " +
        "In the original first-export folder, review worker.mjs and check that first-export.sqlite belongs to it. " +
        "Only then run node worker.mjs status november. Stop on error or any ID or month other than november and 2026-11.";
      const existing = await lstat(dir).catch(error => error.code === "ENOENT" ? undefined : null);
      if (signal?.aborted || changed()) return;
      if (existing !== undefined) {
        return ctx.ui.notify(existing?.isDirectory()
          ? "first-export already exists. " + recovery
          : "Cannot create first-export. Check the path and permissions. Don't run anything there.", "error");
      }

      const yes = await ctx.ui.confirm("Create a CSV worker?",
        `Create ${dir}, save a synthetic request, process it and retry it with Node. The CSV stays in SQLite.`,
        { signal });
      if (yes !== true || signal?.aborted) return;

      if (changed()) return ctx.ui.notify("Project or trust changed. Nothing created.", "warning");

      async function worker(...argv) {
        return JSON.parse((await node(dir, ["worker.mjs", ...argv])).stdout);
      }

      let created = false;
      try {
        // The CLI creates the directory exclusively. Never execute a pre-existing worker.
        await node(cwd, [cli, "--init"]);
        created = true;
        const request = { id: "november", month: "2026-11" };
        assert.deepEqual(await worker("request", request.id, request.month), { ...request, status: "pending" });
        const result = await worker("work-next");
        assert.deepEqual(result, {
          ...request, status: "succeeded", rows: 100_000, bytes: 2_377_880,
          sha256: "0521686ea4ff8ff6890666933705c377ba11b5cbc4a9bc39f91a015d6b43b10e",
        });
        assert.deepEqual(await worker("work", request.id), result);
        assert.deepEqual(await worker("work-next"), { status: "idle" });
        ctx.ui.notify("first-export: 100000 rows. Retry returned the same SHA-256. Queue idle.\n" +
          "Inspect with cd first-export && node worker.mjs status november", "info");
      } catch {
        if (signal?.aborted) return ctx.ui.notify("Stopped. " + recovery, "warning");
        const problem = created ? "Could not verify the export. " : "Could not create first-export. ";
        ctx.ui.notify(problem + recovery, "error");
      }
    }
  }
}

async function stageJob(ctx, cwd, changed, node) {
  const { ui, signal } = ctx;
  const dir = join(cwd, "first-job");
  // A retry after a lost reply must not ask for a new function or sample.
  const existing = await lstat(dir).catch(error => error.code === "ENOENT" ? undefined : null);
  if (signal?.aborted || changed()) return;
  if (existing !== undefined) {
    return ui.notify(existing?.isDirectory()
      ? "first-job already exists. Keep it and the original sample.json. If you tried to save report-1, use /check-first-job. Don't resubmit."
      : "Cannot create first-job here. Check the path and permissions. Nothing changed.", "error");
  }

  const spec = await ui.input("ESM file and named export", "./report.mts#total", { signal });
  if (!spec || signal?.aborted || changed()) return;
  if (!spec.startsWith("./") || /[\x00-\x1f\x7f]/.test(spec))
    return ui.notify("Use ./report.mts#total or a named export from a .ts or .mjs file.", "warning");

  const hint = spec.includes(".ts#")
    ? "\nIf the nearest package.json declares CommonJS, cancel and choose an .mts file for ESM."
    : "";
  const yes = await ui.confirm("Save one pending request?",
    `Read synthetic sample.json and ${spec}. Create ${dir} and store the input in SQLite. Your function will not run.${hint}`,
    { signal });
  if (yes !== true || signal?.aborted || changed()) return;

  let problem = "Use a regular sample.json with up to 256 KiB of synthetic JSON.";
  try {
    const { bytes: input, changing } = await readRegular(join(cwd, "sample.json"), sampleLimit, signal);
    if (changing) return ui.notify("Finish saving sample.json and try again.", "warning");
    if (!input) return ui.notify(problem, "error");
    const check = checkJobInput(input);
    if (!check.ok) return ui.notify(check.error.message, "error");

    // Use only the newly generated worker for the request and readbacks. Never import the app from Pi.
    problem = "Check the relative entry and export name. Preserve any existing first-job directory.";
    await node(cwd, [cli, "--init", "--from", spec]);
    const checkSaved = "Run /check-first-job in this project. Or review first-job/worker.mjs and run on macOS or Linux\n" +
      terminal(cwd, "confirm report-1") + "\nRead the JSON status. Stop on conflict or error.";
    problem = "Save unconfirmed. Don't resubmit. " + checkSaved;
    const pending = { id: "report-1", status: "pending" };
    const request = await node(dir, ["worker.mjs", "request", pending.id], input);
    assert.deepEqual(JSON.parse(request.stdout), pending);
    const saved = await node(dir, ["worker.mjs", "confirm", pending.id], input);
    assert.deepEqual(JSON.parse(saved.stdout), pending);
    problem = "report-1 was saved, but counts are unavailable. " + checkSaved;
    const counts = JSON.parse((await node(dir, ["worker.mjs", "summary"])).stdout);
    assert.ok(Number.isSafeInteger(counts.pending) && Number.isSafeInteger(counts.completed));
    ui.notify(`Queue has ${counts.pending} pending and ${counts.completed} completed.\n` +
      guidance(cwd, "pending"), "info");
  } catch {
    ui.notify(problem, "error");
  }
}

async function checkJob(ctx, cwd, changed, node) {
  const { ui, signal } = ctx;
  const interrupted = () => signal?.aborted || changed();
  const stop = () => ui.notify("Check stopped or project trust changed. report-1 is unconfirmed.", "warning");
  try {
    const reviewed = await inspectWorker(cwd, signal);
    if (interrupted()) return stop();
    if (reviewed.problem) return ui.notify(reviewed.problem, "error");
    const unchanged = async () => (await inspectWorker(cwd, signal)).plan?.equals(reviewed.plan);

    const yes = await ui.confirm("Check report-1?",
      `Review ${join(cwd, "first-job", "worker.mjs")} and job.json first. The worker matches the installed package.\n` +
      "Compare sample.json with the saved request using the worker's read-only confirm command. Your function will not run.",
      { signal });
    if (interrupted()) return stop();
    if (yes !== true) return;

    if (!await unchanged())
      return ui.notify("first-job changed during review. Nothing was run. Review it and check again.", "error");
    const { bytes: input } = await readRegular(join(cwd, "sample.json"), sampleLimit, signal);
    if (!input || !checkJobInput(input).ok)
      return ui.notify("Restore the original sample.json, including spaces and line endings, then check again. " +
        "Don't resubmit.", "error");

    const { stdout } = await node(cwd, ["first-job/worker.mjs", "confirm", "report-1"], input);
    const status = readStatus(stdout);
    assert.ok(await unchanged());
    if (interrupted()) return stop();
    ui.notify(guidance(cwd, status), status === "conflict" ? "warning" : "info");
  } catch {
    if (interrupted()) return stop();
    ui.notify("Could not confirm report-1. Keep first-job and sample.json. Don't resubmit or run the job.", "error");
  }
}

function readStatus(stdout) {
  const receipt = JSON.parse(stdout);
  const { status, bytes, sha256 } = receipt;
  const expected = { id: "report-1", status };
  if (status === "succeeded") {
    assert.ok(Number.isSafeInteger(bytes) && bytes >= 0);
    assert.match(sha256, /^[0-9a-f]{64}$/);
    Object.assign(expected, { bytes, sha256 });
  } else {
    assert.ok(status === "pending" || status === "conflict");
  }
  assert.deepEqual(receipt, expected);
  return status;
}

function guidance(cwd, status) {
  const read = terminal(cwd, "result-checked report-1");
  if (status === "succeeded")
    return "report-1 matches sample.json and is complete. Don't run it again.\n" +
      "To recheck the input and read the result on macOS or Linux, run\n" + read;
  if (status === "conflict")
    return "report-1 exists, but sample.json or the job definition differs. Stop.\n" +
      "Keep the queue, restore the original files and check again. Don't resubmit or run the job.";
  return "report-1 is saved, matches sample.json and is pending.\n" +
    "Review first-job/job.json, your function and its imports. Only if no other worker is running, run on macOS or Linux\n" +
    terminal(cwd, "work-checked report-1 --timeout-ms 120000", "confirm report-1") +
    "\nOnly if the last status is succeeded, read the result with\n" + read;
}

// Name the project so the commands never depend on the terminal's current directory.
function terminal(cwd, ...commands) {
  return [`cd '${cwd.replaceAll("'", "'\\''")}'`,
    ...commands.map(command => `node first-job/worker.mjs ${command} < sample.json`)].join(" &&\n");
}

// Return the job definition only when the generated files match this package and the queue exists.
async function inspectWorker(cwd, signal) {
  const dir = join(cwd, "first-job");
  for (const path of [cwd, dir]) {
    const info = await stat(path);
    if (!info?.isDirectory())
      return { problem: "No original first-job folder here. Open the project where you ran /first-job." };
    if (process.getuid && (info.uid !== process.getuid() || info.mode & 0o022))
      return { problem: "Use a private project and first-job folder that you own and only you can write to." };
  }

  const queue = join(dir, "requests.sqlite");
  const main = await stat(queue);
  const sidecars = await Promise.all(["-wal", "-shm", "-journal"].map(suffix => stat(queue + suffix)));
  if (!isPlain(main) || !main.size || sidecars.some(info => info && !isPlain(info)))
    return { problem: "The original queue is missing or isn't a regular file. report-1 is unconfirmed. Don't resubmit." };

  for (const [name, source] of [["worker.mjs", "function-worker.mjs"], ["check-job-input.mjs", "check-job-input.mjs"]]) {
    const { bytes } = await readRegular(join(dir, name), 1_048_576, signal);
    if (!bytes?.equals(await readFile(join(dirname(cli), source))))
      return { problem: `first-job/${name} doesn't match this extension's package, so it was not run.\n` +
        "Keep it with its queue. Use the extension revision that created it. Don't resubmit." };
  }
  const { bytes: plan } = await readRegular(join(dir, "job.json"), 1_048_576, signal);
  return plan ? { plan } : { problem: "first-job/job.json is missing or isn't a regular file. Nothing was run." };
}

function stat(path) {
  return lstat(path).catch(() => undefined);
}

function isPlain(info) {
  return info?.isFile() && info.nlink === 1;
}

async function readRegular(file, limit, signal) {
  const info = await stat(file);
  if (!isPlain(info) || info.size > limit) return {};
  // Bound the read even if an editor replaces or extends the file.
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const current = await handle.stat();
    if (current.dev !== info.dev || current.ino !== info.ino || !isPlain(current)) return {};
    const bytes = Buffer.alloc(info.size);
    let used = 0;
    while (used < bytes.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, used, bytes.length - used);
      if (!bytesRead) break;
      used += bytesRead;
    }
    const after = await handle.stat();
    if (used !== info.size || info.size !== after.size || info.mtimeMs !== after.mtimeMs) return { changing: true };
    return { bytes };
  } finally {
    await handle.close();
  }
}
