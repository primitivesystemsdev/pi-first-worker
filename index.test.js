import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync, chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync,
  symlinkSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import firstExport from "./index.js";

function fixture(t, name = "first-export") {
  const cwd = mkdtempSync(join(tmpdir(), "pi local export-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const commands = [];
  firstExport({ registerCommand: (name, { handler }) => commands.push({ name, handler }) });
  assert.deepEqual(commands.map(c => c.name), ["first-export", "first-job", "check-first-job"]);
  const notices = [];
  const ctx = {
    cwd, hasUI: true, mode: "tui", isProjectTrusted: () => true,
    ui: {
      confirm: async (_, message) => {
        assert.ok(message.includes(join(cwd, name)));
        return true;
      },
      notify: (_, level) => notices.push(level),
    },
  };
  const find = name => commands.find(c => c.name === name).handler;
  return { cwd, ctx, notices, command: find(name), checkCommand: find("check-first-job") };
}

// Save a real job but lose the reply, then offer /check-first-job in the same project.
async function lostReply(t) {
  const { cwd, ctx, command, checkCommand } = fixture(t, "first-job");
  const dir = join(cwd, "first-job");
  const queue = join(dir, "requests.sqlite");
  const sample = join(cwd, "sample.json");
  writeFileSync(sample, '{ "orders": [700001, 120003] }\r\n');
  writeFileSync(join(cwd, "report.mjs"), `
    import { writeFileSync } from "node:fs";
    writeFileSync(new URL("./loaded", import.meta.url), "yes");
    export const total = ({ orders }) => ({ total: orders.reduce((a, b) => a + b, 0) });
  `);
  let notice;
  ctx.ui.notify = (message, level) => { notice = { message, level }; };
  ctx.ui.input = async () => "./report.mjs#total";
  ctx.isProjectTrusted = () => !existsSync(queue);
  await command("", ctx);
  assert.match(notice.message, /Save unconfirmed[\s\S]*\/check-first-job/);
  ctx.isProjectTrusted = () => true;

  let prompts = 0;
  async function check(duringPrompt = () => true, options = {}) {
    notice = undefined;
    prompts = 0;
    const run = { ...ctx, ...options };
    run.ui = { ...ctx.ui, confirm: async (title, message, { signal }) => {
      prompts++;
      assert.ok(message.includes(dir));
      assert.equal(signal, run.signal);
      return duringPrompt(run);
    } };
    await checkCommand("", run);
    return { ...notice, prompts };
  }
  // No advice to run or read the job unless its status was confirmed.
  async function refuses(expected, duringPrompt, options) {
    const before = existsSync(queue) && readFileSync(queue);
    const result = await check(duringPrompt, options);
    assert.match(result.message, expected);
    assert.notEqual(result.level, "info");
    assert.doesNotMatch(result.message, /work-checked|result-checked|820004/);
    assert.deepEqual(existsSync(queue) && readFileSync(queue), before);
    assert.ok(!existsSync(join(cwd, "loaded")));
    return result;
  }
  return { cwd, ctx, dir, queue, sample, check, checkCommand, refuses };
}

test("the Pi manifest points to the extension exercised here", () => {
  const manifest = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
  assert.deepEqual(manifest.pi?.extensions, ["./index.js"]);
});

test("only an explicitly confirmed command in the same trusted terminal project can write", async (t) => {
  const { cwd, ctx, command } = fixture(t);
  const neverPrompt = { ...ctx.ui, confirm: () => assert.fail("unexpected confirmation") };
  const guarded = { ...ctx, ui: neverPrompt };
  await assert.rejects(command("", { ...guarded, hasUI: false }), /Pi terminal/);
  await assert.rejects(command("", { ...guarded, mode: "rpc" }), /Pi terminal/);
  await command("other-directory", guarded);
  await command("", { ...guarded, isProjectTrusted: () => false });
  await command("", { ...guarded, signal: AbortSignal.abort() });
  for (const answer of [false, undefined, "yes"]) {
    await command("", { ...ctx, ui: { ...ctx.ui, confirm: async () => answer } });
  }

  const controller = new AbortController();
  await command("", { ...ctx, signal: controller.signal, ui: {
    ...ctx.ui, confirm: async (_, message, { signal }) => {
      assert.equal(signal, controller.signal);
      controller.abort();
      return true;
    },
  } });
  const moved = { ...ctx };
  moved.ui = { ...ctx.ui, confirm: async () => {
    moved.cwd = join(cwd, "other");
    return true;
  } };
  await command("", moved);
  ctx.ui.confirm = async () => {
    ctx.isProjectTrusted = () => false;
    return true;
  };
  await command("", ctx);
  assert.deepEqual(readdirSync(cwd), []);
});

test("a fresh project saves one CSV and a repeat leaves the existing database untouched", async (t) => {
  const { cwd, ctx, notices, command } = fixture(t);
  await command("", ctx);
  assert.deepEqual(notices, ["info"]);
  const file = join(cwd, "first-export", "first-export.sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const results = db.prepare("SELECT * FROM exports").all();
    assert.equal(results.length, 1);
    const [saved] = results;
    assert.equal(saved.id, "november");
    assert.equal(saved.month, "2026-11");
    assert.equal(saved.rows, 100000);
    assert.equal(Buffer.byteLength(saved.csv), 2377880);
    assert.equal(createHash("sha256").update(saved.csv).digest("hex"), saved.sha256);
  } finally {
    db.close();
  }
  const before = readFileSync(file);
  let message;
  ctx.ui.confirm = () => assert.fail("already saved");
  ctx.ui.notify = (text, level) => { message = text; notices.push(level); };
  await command("", ctx);
  assert.deepEqual(notices, ["info", "error"]);
  assert.match(message, /already exists.*don't resubmit.*review worker\.mjs.*node worker\.mjs status november.*2026-11/);
  assert.doesNotMatch(message, /fresh private directory|work-next|work november/);
  assert.deepEqual(readFileSync(file), before);
});

test("a destination created during confirmation cannot replace the original or trigger a second export", async (t) => {
  const { cwd, ctx, command } = fixture(t);
  const dir = join(cwd, "first-export");
  const sentinel = "import { writeFileSync } from 'node:fs'; writeFileSync('ran', 'yes');";
  ctx.ui.confirm = () => {
    mkdirSync(dir);
    writeFileSync(join(dir, "worker.mjs"), sentinel);
    return true;
  };
  let reply;
  ctx.ui.notify = (message, level) => { reply = { message, level }; };
  await command("", ctx);
  assert.equal(reply.level, "error");
  assert.match(reply.message, /Could not create first-export.*don't resubmit.*status november/);
  assert.deepEqual(readdirSync(dir), ["worker.mjs"]);
  assert.equal(readFileSync(join(dir, "worker.mjs"), "utf8"), sentinel);
});

test("an existing link never runs a worker", { skip: process.platform === "win32" }, async (t) => {
  const { cwd, ctx, notices, command } = fixture(t);
  const other = join(cwd, "other");
  mkdirSync(other);
  writeFileSync(join(other, "worker.mjs"), "import { writeFileSync } from 'node:fs'; writeFileSync('ran', 'yes');");
  symlinkSync(other, join(cwd, "first-export"));
  ctx.ui.confirm = () => assert.fail("linked destination");
  ctx.ui.notify = (message, level) => {
    assert.match(message, /Don't run anything there/);
    assert.doesNotMatch(message, /node worker/);
    notices.push(level);
  };
  await command("", ctx);
  assert.deepEqual(notices, ["error"]);
  assert.deepEqual(readdirSync(other), ["worker.mjs"]);
});

test("first-job stops before setup on cancellation, a trust change or invalid input", async (t) => {
  const { cwd, ctx, command, notices } = fixture(t, "first-job");
  await assert.rejects(command("", { ...ctx, mode: "rpc" }), /first-job/);
  await command("extra", ctx);
  await command("", { ...ctx, isProjectTrusted: () => false });
  await command("", { ...ctx, signal: AbortSignal.abort() });
  assert.deepEqual(notices, ["warning", "warning"]);
  const sample = join(cwd, "sample.json");
  writeFileSync(sample, '{"amount":9007199254740993}');
  writeFileSync(join(cwd, "sum.mjs"), "export const sum = x => x.amount;");
  ctx.ui.input = async () => undefined;
  await command("", ctx);
  ctx.ui.input = async () => "./sum.mjs#sum";
  await command("", { ...ctx, ui: { ...ctx.ui, confirm: async () => false } });
  await command("", ctx);
  assert.deepEqual(notices, ["warning", "warning", "error"]);
  writeFileSync(sample, " ".repeat(262145));
  await command("", ctx);
  assert.deepEqual(notices, ["warning", "warning", "error", "error"]);
  writeFileSync(sample, '{"amount":8}');
  ctx.ui.confirm = async () => {
    ctx.isProjectTrusted = () => false;
    return true;
  };
  await command("", ctx);
  assert.deepEqual(readdirSync(cwd).sort(), ["sample.json", "sum.mjs"]);
});

test("first-job can run the suggested ESM sample in a CommonJS project", async (t) => {
  const { cwd, ctx, command, notices } = fixture(t, "first-job");
  const manifest = join(cwd, "package.json");
  writeFileSync(manifest, '{"type":"commonjs"}');
  const sample = '{"orders":[7,12]}\n';
  writeFileSync(join(cwd, "sample.json"), sample);
  writeFileSync(join(cwd, "report.mts"),
    "export function total({ orders }: { orders: number[] }) { return { total: orders.reduce((a,b) => a+b, 0) }; }");

  ctx.ui.input = async () => "./report.ts#total";
  ctx.ui.confirm = async (_, message) => {
    assert.match(message, /CommonJS.*cancel.*\.mts/);
    return false;
  };
  await command("", ctx);
  assert.ok(!existsSync(join(cwd, "first-job")));

  ctx.ui.input = async (_, hint) => hint;
  ctx.ui.confirm = async () => true;
  await command("", ctx);
  assert.deepEqual(notices, ["info"]);
  const worker = (args, input) => JSON.parse(execFileSync(process.execPath,
    ["first-job/worker.mjs", ...args], { cwd, env: {}, input, timeout: 10000 }));
  assert.equal(worker(["confirm", "report-1"], sample).status, "pending");
  assert.equal(worker(["work-next", "--id", "report-1"]).status, "succeeded");
  assert.deepEqual(worker(["result", "report-1"]), { total: 19 });
  assert.equal(readFileSync(manifest, "utf8"), '{"type":"commonjs"}');
});

test("first-job saves the original request without loading the function, then Node picks it up", async (t) => {
  const { cwd, ctx, command, notices } = fixture(t, "first-job");
  const sample = '{ "orders": [7, 12] }\r\n';
  writeFileSync(join(cwd, "sample.json"), sample);
  writeFileSync(join(cwd, "my report.ts"), `
    import { writeFileSync } from "node:fs";
    writeFileSync(new URL("./loaded", import.meta.url), "yes");
    export function total({ orders }: { orders: number[] }) {
      return { total: orders.reduce((a, b) => a + b, 0) };
    }
  `);
  ctx.ui.input = async () => "./my report.ts#total";
  await command("", ctx);
  assert.deepEqual(notices, ["info"]);
  const worker = (...args) => JSON.parse(execFileSync(process.execPath,
    ["first-job/worker.mjs", ...args], { cwd, env: {}, timeout: 10000 }));
  const confirm = input => JSON.parse(execFileSync(process.execPath,
    ["first-job/worker.mjs", "confirm", "report-1"], { cwd, env: {}, input, timeout: 10000 }));
  const database = join(cwd, "first-job", "requests.sqlite");
  const before = readFileSync(database);
  assert.deepEqual(confirm(sample), { id: "report-1", status: "pending" });
  assert.deepEqual(confirm(sample.trim()), { id: "report-1", status: "conflict" });
  assert.deepEqual(readFileSync(database), before);
  assert.deepEqual(worker("status", "report-1"), { id: "report-1", status: "pending" });
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT input FROM requests").get().input, sample);
  } finally {
    db.close();
  }
  assert.ok(!readdirSync(cwd).includes("loaded"));
  const receipt = worker("work-next");
  assert.equal(receipt.status, "succeeded");
  assert.deepEqual(confirm(sample), receipt);
  assert.deepEqual(worker("result", "report-1"), { total: 19 });
  assert.equal(readFileSync(join(cwd, "loaded"), "utf8"), "yes");
  await command("", ctx);
  assert.deepEqual(notices, ["info", "error"]);
  assert.deepEqual(worker("status", "report-1"), receipt);
  assert.deepEqual(worker("work-next"), { status: "idle" });

  const dir = join(cwd, "first-job");
  const prior = readFileSync(join(dir, "requests.sqlite"));
  const replacement = "import { writeFileSync } from 'node:fs'; writeFileSync('ran', 'yes');";
  writeFileSync(join(dir, "worker.mjs"), replacement);
  await command("", ctx);
  assert.equal(notices.at(-1), "error");
  assert.equal(readFileSync(join(dir, "worker.mjs"), "utf8"), replacement);
  assert.ok(!readdirSync(dir).includes("ran"));
  assert.deepEqual(readFileSync(join(dir, "requests.sqlite")), prior);
});

test("an interrupted readback directs the user to confirm without another save", async t => {
  const { cwd, ctx, command } = fixture(t, "first-job");
  writeFileSync(join(cwd, "report.mjs"), "export const total = n => n;");
  writeFileSync(join(cwd, "sample.json"), "19\n");
  ctx.ui.input = async () => "./report.mjs#total";
  // Interrupt between the successful save and the separate readback.
  ctx.isProjectTrusted = () => !existsSync(join(cwd, "first-job", "requests.sqlite"));
  let message;
  ctx.ui.notify = text => { message = text; };
  await command("", ctx);
  assert.match(message, /Don't resubmit/);
  assert.ok(message.includes("node first-job/worker.mjs confirm report-1 < sample.json"));
  assert.doesNotMatch(message, /work-next|work-checked/);

  // Reopening /first-job must lead back to the original request before any setup prompt.
  const queue = join(cwd, "first-job", "requests.sqlite");
  const before = readFileSync(queue);
  ctx.isProjectTrusted = () => true;
  ctx.ui.input = ctx.ui.confirm = async () => assert.fail("unexpected setup prompt");
  message = undefined;
  await command("", ctx);
  assert.match(message, /already exists.*original sample\.json.*\/check-first-job.*Don't resubmit/);
  assert.doesNotMatch(message, /work-checked|result-checked/);
  assert.deepEqual(readFileSync(queue), before);
});

test("first-job stops before setup on a dangling link", { skip: process.platform === "win32" }, async t => {
  const { cwd, ctx, command } = fixture(t, "first-job");
  const target = join(cwd, "absent");
  symlinkSync(target, join(cwd, "first-job"));
  ctx.ui.input = async () => assert.fail("unexpected setup prompt");
  let message;
  ctx.ui.notify = text => { message = text; };
  await command("", ctx);
  assert.match(message, /Cannot create first-job/);
  assert.ok(!existsSync(target));
});

test("check-first-job recovers a lost reply and its terminal commands finish the job",
  { skip: process.platform === "win32" }, async t => {
    const { cwd, queue, check } = await lostReply(t);
    // Run the printed blocks as shown, from an unrelated directory.
    const blocks = message => message.match(/^cd .*&&\n(?:node .*(?:\n|$))+/gm);
    const shell = block => execFileSync("/bin/sh", ["-c", block],
      { cwd: tmpdir(), env: { PATH: dirname(process.execPath) }, encoding: "utf8", timeout: 30000 });

    const before = readFileSync(queue);
    const pending = await check();
    assert.equal(pending.level, "info");
    assert.match(pending.message, /pending[\s\S]*no other worker is running/);
    assert.ok(pending.message.includes(
      "node first-job/worker.mjs work-checked report-1 --timeout-ms 120000 < sample.json"));
    assert.deepEqual(readFileSync(queue), before);
    assert.ok(!existsSync(join(cwd, "loaded")));

    const [pickup] = blocks(pending.message);
    shell(pickup);
    assert.ok(existsSync(join(cwd, "loaded")));

    const done = await check();
    assert.equal(done.level, "info");
    assert.ok(done.message.includes("node first-job/worker.mjs result-checked report-1 < sample.json"));
    assert.doesNotMatch(done.message, /work-checked|820004|[0-9a-f]{64}/);
    const [read] = blocks(done.message);
    assert.deepEqual(JSON.parse(shell(read)), { total: 820004 });
  });

test("check-first-job stops on different, invalid or missing input and a changed plan", async t => {
  const { dir, sample, refuses } = await lostReply(t);
  const original = readFileSync(sample, "utf8");
  writeFileSync(sample, original.trim());
  assert.equal((await refuses(/differs/)).level, "warning");
  for (const invalid of ["{", '{"amount":9007199254740993}', " ".repeat(262145)]) {
    writeFileSync(sample, invalid);
    await refuses(/Restore the original sample/);
  }
  rmSync(sample);
  await refuses(/Restore the original sample/);
  writeFileSync(sample, original);

  const job = join(dir, "job.json");
  const plan = readFileSync(job, "utf8");
  await refuses(/changed during review/, () => {
    appendFileSync(job, "\n");
    return true;
  });
  const changed = plan.replaceAll("total", "other");
  assert.notEqual(changed, plan);
  writeFileSync(job, changed);
  await refuses(/differs|Could not confirm/);
});

test("check-first-job respects cancellation and trust or directory changes", async t => {
  const { cwd, ctx, check, checkCommand, refuses } = await lostReply(t);
  await assert.rejects(checkCommand("", { ...ctx, hasUI: false }), /Pi terminal/);
  await assert.rejects(checkCommand("", { ...ctx, mode: "rpc" }), /Pi terminal/);
  await checkCommand("report-2", { ...ctx, ui: {
    confirm: () => assert.fail("unexpected confirmation"),
    notify: message => assert.equal(message, "Usage: /check-first-job"),
  } });
  assert.equal((await refuses(/project you trust/, undefined, { isProjectTrusted: () => false })).prompts, 0);
  for (const answer of [false, undefined, "yes"]) {
    const declined = await check(() => answer);
    assert.equal(declined.prompts, 1);
    assert.equal(declined.message, undefined);
  }

  const controller = new AbortController();
  await refuses(/unconfirmed/, () => {
    controller.abort();
    return true;
  }, { signal: controller.signal });
  await refuses(/unconfirmed/, run => {
    run.isProjectTrusted = () => false;
    return true;
  });
  await refuses(/unconfirmed/, run => {
    run.cwd = join(cwd, "other");
    return true;
  });
});

test("check-first-job never runs a substituted worker", async t => {
  const { cwd, dir, refuses } = await lostReply(t);
  const attack = `\nimport { writeFileSync as w } from "node:fs"; w(${JSON.stringify(join(cwd, "ran"))}, "yes");`;
  for (const name of ["worker.mjs", "check-job-input.mjs"]) {
    const file = join(dir, name);
    const original = readFileSync(file);
    appendFileSync(file, attack);
    assert.equal((await refuses(/doesn't match/)).prompts, 0);
    writeFileSync(file, original);
    await refuses(/changed during review/, () => {
      appendFileSync(file, attack);
      return true;
    });
    writeFileSync(file, original);
  }
  assert.ok(!existsSync(join(cwd, "ran")));
});

test("check-first-job rejects links, shared folders and a missing queue",
  { skip: process.platform === "win32" }, async t => {
    const { cwd, dir, queue, sample, refuses } = await lostReply(t);
    const links = [
      [join(dir, "worker.mjs"), /doesn't match/],
      [join(dir, "check-job-input.mjs"), /doesn't match/],
      [join(dir, "job.json"), /job\.json is missing/],
      [queue, /queue is missing/],
      [sample, /Restore the original sample/],
      [dir, /No original first-job/],
    ];
    for (const [path, reason] of links) {
      const moved = join(cwd, "moved");
      renameSync(path, moved);
      symlinkSync(moved, path);
      await refuses(reason);
      unlinkSync(path);
      renameSync(moved, path);
    }
    chmodSync(cwd, 0o777);
    await refuses(/only you can write/);
    chmodSync(cwd, 0o700);
    rmSync(queue);
    assert.equal((await refuses(/queue is missing/)).prompts, 0);
    assert.ok(!existsSync(queue));
  });

test("a missing project or a declined prompt cannot start a job", async (t) => {
  const { cwd, ctx, command, notices } = fixture(t, "first-job");
  const missing = join(cwd, "absent");
  await command("", { ...ctx, cwd: missing });
  assert.deepEqual(notices, ["warning"]);
  writeFileSync(join(cwd, "sample.json"), "[1]");
  writeFileSync(join(cwd, "sum.mjs"), "export const sum = ([n]) => n;");
  ctx.ui.input = async () => "./sum.mjs#sum";
  ctx.ui.confirm = async () => false;
  await command("", ctx);
  assert.deepEqual(readdirSync(cwd).sort(), ["sample.json", "sum.mjs"]);
});

test("an early exit or changed entry leaves one saved request for a later process", async (t) => {
  const { cwd, ctx, command } = fixture(t, "first-job");
  const file = join(cwd, "double.mjs");
  const source = `export function double(n) {
    if (process.env.TEST_INTERRUPTION) process.exit(0);
    return n * 2;
  }`;
  writeFileSync(file, source);
  writeFileSync(join(cwd, "sample.json"), "21");
  ctx.ui.input = async () => "./double.mjs#double";
  let message;
  ctx.ui.notify = (text) => { message = text; };
  await command("", ctx);
  assert.match(message, /1 pending and 0 completed/);
  assert.ok(message.includes("node first-job/worker.mjs confirm report-1 < sample.json"));
  assert.ok(message.includes("node first-job/worker.mjs work-checked report-1 --timeout-ms 120000 < sample.json"));
  assert.ok(message.includes("node first-job/worker.mjs result-checked report-1 < sample.json"));

  const worker = (...args) => JSON.parse(execFileSync(process.execPath,
    ["first-job/worker.mjs", ...args], { cwd, env: {}, timeout: 10000 }));
  function expectFailure(env, reason) {
    const run = spawnSync(process.execPath, ["first-job/worker.mjs", "work-next", "--id", "report-1"],
      { cwd, env, timeout: 10000, encoding: "utf8" });
    assert.equal(run.status, 1);
    assert.equal(run.stdout, "");
    assert.match(run.stderr, reason);
    assert.deepEqual(worker("summary"), { pending: 1, completed: 0 });
    assert.equal(worker("status", "report-1").status, "pending");
  }
  expectFailure({ TEST_INTERRUPTION: "1" }, /exited before returning a result/);
  writeFileSync(file, "export const double = n => n * 3;");
  expectFailure({}, /entry file changed/);
  writeFileSync(file, source);
  const receipt = worker("work-next", "--id", "report-1");
  assert.equal(receipt.status, "succeeded");
  assert.deepEqual(worker("work-next", "--id", "report-1"), receipt);
  assert.deepEqual(worker("summary"), { pending: 0, completed: 1 });
  assert.equal(worker("result", "report-1"), 42);
});
