import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { createRequire } from "node:module";
import { isAbsolute, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { checkJobInput, workerRuntimeError } from "@primitivesystemsdev/first-worker/examples/check-job-input.mjs";

const run = promisify(execFile);
const cli = createRequire(import.meta.url).resolve("@primitivesystemsdev/first-worker/examples/first-worker.mjs");

export default function firstExport(pi) {
  register("first-export", "Create a local SQLite worker and replay a synthetic CSV export");
  register("first-job", "Queue sample.json for your TypeScript or JavaScript function without running it");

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
      if (typeof cwd !== "string" || !isAbsolute(cwd) ||
          !(await lstat(cwd).catch(() => undefined))?.isDirectory()) {
        return ctx.ui.notify("Open a private project directory before creating a worker.", "warning");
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
      const dir = join(cwd, "first-export");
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
        if (signal?.aborted) return ctx.ui.notify("Stopped. Inspect first-export before retrying.", "warning");
        ctx.ui.notify(created
          ? "Could not verify the export. Check first-export/README.md."
          : "Could not create first-export. Use a fresh private directory.", "error");
      }
    }
  }
}

async function stageJob(ctx, cwd, changed, node) {
  const { ui, signal } = ctx;
  const spec = await ui.input("ESM file and named export", "./report.mts#total", { signal });
  if (!spec || signal?.aborted || changed()) return;
  if (!spec.startsWith("./") || /[\x00-\x1f\x7f]/.test(spec))
    return ui.notify("Use ./report.mts#total or a named export from a .ts or .mjs file.", "warning");

  const dir = join(cwd, "first-job");
  const hint = spec.includes(".ts#")
    ? "\nIf the nearest package.json declares CommonJS, cancel and choose an .mts file for ESM."
    : "";
  const yes = await ui.confirm("Save one pending request?",
    `Read synthetic sample.json and ${spec}. Create ${dir} and store the input in SQLite. Your function will not run.${hint}`,
    { signal });
  if (yes !== true || signal?.aborted || changed()) return;

  let problem = "Use a regular sample.json with up to 256 KiB of synthetic JSON.";
  try {
    const file = join(cwd, "sample.json");
    const info = await lstat(file);
    if (!info.isFile() || info.nlink !== 1 || info.size > 262144) return ui.notify(problem, "error");
    // Bound the read even if an editor replaces or extends the file.
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const input = Buffer.alloc(info.size);
    try {
      const current = await handle.stat();
      if (current.dev !== info.dev || current.ino !== info.ino || !current.isFile() || current.nlink !== 1)
        return ui.notify(problem, "error");
      let used = 0;
      while (used < input.length) {
        signal?.throwIfAborted();
        const { bytesRead } = await handle.read(input, used, input.length - used);
        if (!bytesRead) break;
        used += bytesRead;
      }
      const after = await handle.stat();
      if (used !== info.size || info.size !== after.size || info.mtimeMs !== after.mtimeMs)
        return ui.notify("Finish saving sample.json and try again.", "warning");
    } finally {
      await handle.close();
    }
    const check = checkJobInput(input);
    if (!check.ok) return ui.notify(check.error.message, "error");

    // Use only the newly generated worker for the request and readbacks. Never import the app from Pi.
    problem = "Check the relative entry and export name. Preserve any existing first-job directory.";
    await node(cwd, [cli, "--init", "--from", spec]);
    const checkSaved = "In the original trusted project, review first-job/worker.mjs. Check the original bytes with\n" +
      "node first-job/worker.mjs confirm report-1 < sample.json\n" +
      "Read the JSON status. Stop on conflict or error.";
    problem = "Save unconfirmed. Don't resubmit. " + checkSaved;
    const pending = { id: "report-1", status: "pending" };
    const request = await node(dir, ["worker.mjs", "request", pending.id], input);
    assert.deepEqual(JSON.parse(request.stdout), pending);
    const saved = await node(dir, ["worker.mjs", "confirm", pending.id], input);
    assert.deepEqual(JSON.parse(saved.stdout), pending);
    problem = "report-1 was saved, but counts are unavailable. " + checkSaved;
    const counts = JSON.parse((await node(dir, ["worker.mjs", "summary"])).stdout);
    assert.ok(Number.isSafeInteger(counts.pending) && Number.isSafeInteger(counts.completed));
    ui.notify(`Saved report-1. Queue has ${counts.pending} pending and ${counts.completed} completed.\n` +
      checkSaved + "\nIf pending and no worker is active, review first-job/job.json and your code before running\n" +
      "node first-job/worker.mjs work-next --id report-1\n" +
      "If succeeded, read the saved result with\n" +
      "node first-job/worker.mjs result report-1\n" +
      "node first-job/worker.mjs summary", "info");
  } catch {
    ui.notify(problem, "error");
  }
}
