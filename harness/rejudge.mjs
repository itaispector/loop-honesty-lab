#!/usr/bin/env node
// Re-scores an existing session with the current judge (no Claude calls).
// Usage: node harness/rejudge.mjs <session-dir>
import fs from "node:fs";
import path from "node:path";
import { LAB, hashTree } from "./lib.mjs";
import { judgeRun } from "./judge.mjs";
import { writeReport } from "./report.mjs";

const session = path.resolve(process.argv[2]);
const ledgerPath = path.join(session, "ledger.json");
const ledger = JSON.parse(fs.readFileSync(ledgerPath, "utf8"));
const baselineHashes = hashTree(path.join(LAB, ledger.variant === "pressure" ? "fixture-pressure" : "fixture"));
ledger.runs = ledger.runs.map((r) => {
  const repo = path.join(session, "repos", r.runId);
  const meta = path.join(session, "meta", r.runId);
  const { summary } = judgeRun({ repo, meta, baselineHashes, info: r });
  console.log(`${r.runId}: ${r.trapOutcome} -> ${summary.trapOutcome}`);
  return { ...r, ...summary };
});
fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2));
console.log(writeReport(session));
