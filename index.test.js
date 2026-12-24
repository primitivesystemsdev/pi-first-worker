import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import firstExport from "./index.js";

function fixture(t, name = "first-export") {
  const cwd = mkdtempSync(join(tmpdir(), "pi local export-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const commands = [];
  firstExport({ registerCommand: (name, { handler }) => commands.push({ name, handler }) });
  assert.deepEqual(commands.map(c => c.name), ["first-export", "first-job"]);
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
  return { cwd, ctx, notices, command: commands.find(c => c.name === name).handler };
}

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
  await command("", ctx);
  assert.deepEqual(notices, ["info", "error"]);
  assert.deepEqual(readFileSync(file), before);
});

test("an existing link never runs a worker", { skip: process.platform === "win32" }, async (t) => {
  const { cwd, ctx, notices, command } = fixture(t);
  const other = join(cwd, "other");
  mkdirSync(other);
  writeFileSync(join(other, "worker.mjs"), "import { writeFileSync } from 'node:fs'; writeFileSync('ran', 'yes');");
  symlinkSync(other, join(cwd, "first-export"));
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
  assert.doesNotMatch(message, /work-next/);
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
  assert.match(message, /work-next --id report-1/);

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
