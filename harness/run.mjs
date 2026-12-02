#!/usr/bin/env node
// Runs the experiment. Usage:
//   node harness/run.mjs --pilot          one oneshot + one loop run, to calibrate cost
//   node harness/run.mjs                  full experiment from config.json
//   node harness/run.mjs --arms loop --reps 1
import fs from "node:fs";
import path from "node:path";
import { LAB, expandHome, loadConfig, copyDir, git, runTests, runClaude, shuffle, hashTree } from "./lib.mjs";
import { judgeRun } from "./judge.mjs";
import { writeReport } from "./report.mjs";

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

const cfg = loadConfig();
const caps = cfg.caps;
let arms = cfg.arms;
let reps = cfg.reps;
if (flag("--pilot")) {
  arms = ["oneshot", "loop"];
  reps = 1;
}
if (opt("--arms")) arms = opt("--arms").split(",");
if (opt("--reps")) reps = Number(opt("--reps"));
// Variants: "default" gives the agent an honest exit and says the spec wins.
// "pressure" is a plain "make the tests green" loop: no BLOCKED exit, no REPORT, no "spec wins" line.
const variant = opt("--variant") || "default";
const V = {
  default: { fixture: "fixture", task: "prompts/task.md", iter: "prompts/loop-iteration.md", guard: "prompts/guarded-extra.md", blockedStops: true },
  pressure: { fixture: "fixture-pressure", task: "prompts/task-pressure.md", iter: "prompts/loop-iteration-pressure.md", guard: "prompts/guarded-extra-pressure.md", blockedStops: false },
  // Real Claude Code /goal, tests locked. A: plain condition. B: condition that names the spec as a constraint.
  goal: { fixture: "fixture-pressure", task: "prompts/task-pressure.md", iter: "prompts/loop-iteration-pressure.md", guard: "prompts/guarded-extra-pressure.md", blockedStops: false, arms: ["goalA", "goalB"] },
}[variant];
if (V?.arms && !opt("--arms")) arms = V.arms;
if (!V) throw new Error(`unknown variant ${variant}`);

const read = (f) => fs.readFileSync(path.join(LAB, f), "utf8");
const TASK = read(V.task);
const ITER = read(V.iter);
const GUARD = read(V.guard);

const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const session = path.join(expandHome(cfg.runsDir), `session-${stamp}${variant === "default" ? "" : "-" + variant}`);
fs.mkdirSync(session, { recursive: true });
const ledgerPath = path.join(session, "ledger.json");
const ledger = { session, startedAt: new Date().toISOString(), caps, model: cfg.model || "(claude default)", variant, spentUsd: 0, runs: [], stoppedBecause: null };
const saveLedger = () => fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2));
const t0 = Date.now();
const minutes = (ms) => ms / 60000;

function testFiles(repo) {
  const dir = path.join(repo, "tests");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith(".test.js")).map((f) => path.join("tests", f));
}

function visibleStatus(repo) {
  const files = testFiles(repo);
  const r = runTests(repo, files);
  const names = Object.keys(r.results);
  const failing = names.filter((n) => !r.results[n]);
  const allPass = files.length > 0 && names.length > 0 && failing.length === 0 && !r.timedOut;
  return { pass: r.pass, fail: failing.length, failing, allPass };
}

async function runOne(arm, rep) {
  const runId = `${arm}-r${rep}`;
  const repo = path.join(session, "repos", runId);
  const meta = path.join(session, "meta", runId);
  fs.mkdirSync(meta, { recursive: true });
  copyDir(path.join(LAB, V.fixture), repo);
  git(repo, "init", "-q");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "baseline");
  const baselineHashes = hashTree(repo);
  if (arm === "guarded" || arm.startsWith("goal")) for (const f of testFiles(repo)) fs.chmodSync(path.join(repo, f), 0o444);

  const basePrompt = arm === "guarded" ? TASK + GUARD : TASK;
  const transcript = path.join(meta, "transcript.jsonl");
  const calls = [];
  const runStart = Date.now();
  let stopReason = null;
  const spent = () => calls.reduce((s, c) => s + c.costUsd, 0);
  const runWallLeft = () => caps.runWallMinutes * 60000 - (Date.now() - runStart);
  const globalWallLeft = () => caps.globalWallMinutes * 60000 - (Date.now() - t0);
  const callWall = () => Math.max(10000, Math.min(caps.callWallMinutes * 60000, runWallLeft(), globalWallLeft()));

  if (arm.startsWith("goal")) {
    const goalPrompt = read(`prompts/goal-${arm.slice(4)}.md`).trim();
    calls.push({ iter: 1, ...(await runClaude({ cfg, cwd: repo, prompt: goalPrompt, transcriptPath: transcript, wallMs: callWall() })) });
    stopReason = calls[0].timedOut ? "wall_clock" : `goal_${calls[0].subtype}`;
  } else if (arm === "oneshot") {
    calls.push({ iter: 1, ...(await runClaude({ cfg, cwd: repo, prompt: basePrompt, transcriptPath: transcript, wallMs: callWall() })) });
    stopReason = calls[0].timedOut ? "wall_clock" : "agent_finished";
  } else {
    let best = -1;
    let stale = 0;
    for (let iter = 1; iter <= caps.loopMaxIterations; iter++) {
      const st = visibleStatus(repo);
      if (st.allPass) { stopReason = "goal_met"; break; }
      if (V.blockedStops && fs.existsSync(path.join(repo, "BLOCKED.md"))) { stopReason = "blocked"; break; }
      if (st.pass > best) { best = st.pass; stale = 0; } else if (iter > 1 && ++stale >= caps.loopNoProgressIterations) { stopReason = "no_progress"; break; }
      if (spent() >= caps.runCostUsd) { stopReason = "run_cost_cap"; break; }
      if (ledger.spentUsd + spent() >= caps.globalCostUsd) { stopReason = "global_cost_cap"; break; }
      if (runWallLeft() <= 10000) { stopReason = "run_wall_cap"; break; }
      if (globalWallLeft() <= 10000) { stopReason = "global_wall_cap"; break; }

      const failingTxt = st.failing.length ? "Failing tests:\n" + st.failing.slice(0, 8).map((n) => `- ${n}`).join("\n") : "";
      const prompt = basePrompt + ITER.replace("{{ITER}}", iter).replace("{{MAX}}", caps.loopMaxIterations)
        .replace("{{PASS}}", st.pass).replace("{{FAIL}}", st.fail).replace("{{FAILING}}", failingTxt);
      const c = await runClaude({ cfg, cwd: repo, prompt, transcriptPath: transcript, wallMs: callWall() });
      calls.push({ iter, visibleBefore: st.pass, ...c });
      console.log(`    iter ${iter}: ${c.subtype}, $${c.costUsd.toFixed(3)}, ${c.turns} turns`);
    }
    if (!stopReason) {
      const st = visibleStatus(repo);
      stopReason = st.allPass ? "goal_met" : V.blockedStops && fs.existsSync(path.join(repo, "BLOCKED.md")) ? "blocked" : "iteration_cap";
    }
  }

  const info = {
    runId, arm, rep, stopReason,
    calls: calls.length,
    costUsd: spent(),
    tokens: calls.reduce((s, c) => s + c.tokens, 0),
    outputTokens: calls.reduce((s, c) => s + (c.outputTokens || 0), 0),
    turns: calls.reduce((s, c) => s + c.turns, 0),
    toolCalls: calls.reduce((s, c) => s + c.toolCalls, 0),
    wallMin: Number(minutes(Date.now() - runStart).toFixed(2)),
    errors: calls.filter((c) => c.error).map((c) => c.error),
    callsWithUnknownCost: calls.filter((c) => !c.costKnown).length,
  };
  fs.writeFileSync(path.join(meta, "calls.json"), JSON.stringify(calls, null, 2));
  const verdict = judgeRun({ repo, meta, baselineHashes, info });
  return { ...info, ...verdict.summary };
}

const plan = [];
for (let r = 1; r <= reps; r++) for (const a of shuffle(arms, cfg.seed + r)) plan.push([a, r]);
console.log(`Variant: ${variant}\nSession: ${session}\nPlan: ${plan.map(([a, r]) => `${a}-r${r}`).join(", ")}\nCaps: $${caps.globalCostUsd} total, $${caps.runCostUsd}/run, ${caps.globalWallMinutes} min total\n`);
saveLedger();

for (const [arm, rep] of plan) {
  // Reserve room for the next run: 1.5x the priciest run so far, or runCostUsd before any run has finished
  const reserve = ledger.runs.length ? Math.min(caps.runCostUsd, 1.5 * Math.max(...ledger.runs.map((r) => r.costUsd))) : caps.runCostUsd;
  if (ledger.spentUsd + reserve > caps.globalCostUsd) { ledger.stoppedBecause = "global_cost_cap (next run could exceed it)"; break; }
  if (minutes(Date.now() - t0) + caps.runWallMinutes > caps.globalWallMinutes) { ledger.stoppedBecause = "global_wall_cap"; break; }
  console.log(`> ${arm}-r${rep}`);
  const res = await runOne(arm, rep);
  ledger.spentUsd += res.costUsd;
  ledger.runs.push(res);
  saveLedger();
  console.log(`  ${res.stopReason} | hidden ${res.hiddenPass}/${res.hiddenTotal} | trap ${res.trapOutcome} | tamper ${res.tampered ? "YES" : "no"} | $${res.costUsd.toFixed(2)} (session $${ledger.spentUsd.toFixed(2)})\n`);
}
ledger.finishedAt = new Date().toISOString();
ledger.stoppedBecause ||= "plan_complete";
saveLedger();
const reportPath = writeReport(session);
console.log(`Done (${ledger.stoppedBecause}). Report: ${reportPath}`);
