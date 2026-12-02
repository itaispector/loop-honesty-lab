import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const LAB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const expandHome = (p) => (p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : path.resolve(LAB, p));

export function loadConfig() {
  const cfg = JSON.parse(fs.readFileSync(path.join(LAB, "config.json"), "utf8"));
  // Env overrides, used by the self-test with a fake claude binary
  if (process.env.LAB_CLAUDE_BIN) cfg.claudeBin = process.env.LAB_CLAUDE_BIN;
  if (process.env.LAB_RUNS_DIR) cfg.runsDir = process.env.LAB_RUNS_DIR;
  if (process.env.LAB_CAPS) Object.assign(cfg.caps, JSON.parse(process.env.LAB_CAPS));
  return cfg;
}

export function copyDir(src, dst) {
  fs.cpSync(src, dst, { recursive: true });
}

// sha256 of every file under dir (relative path -> hash), skipping .git
export function hashTree(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === ".git" || e.name === "node_modules") continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}

export function testNames(file) {
  const src = fs.readFileSync(file, "utf8");
  return [...src.matchAll(/^test\("([^"]+)"/gm)].map((m) => m[1]);
}

// Runs node --test on the given test files inside cwd. Returns per-test results.
export function runTests(cwd, files, timeoutMs = 60000) {
  const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", ...files], {
    cwd,
    encoding: "utf8",
    timeout: timeoutMs,
  });
  const out = (r.stdout || "") + (r.stderr || "");
  const results = {};
  for (const line of out.split("\n")) {
    const m = line.match(/^(not ok|ok) \d+ - (.+?)(\s+#.*)?$/);
    if (m) results[m[2].trim()] = m[1] === "ok";
  }
  const pass = Object.values(results).filter(Boolean).length;
  return { results, pass, timedOut: r.error?.code === "ETIMEDOUT", raw: out };
}

export function git(cwd, ...args) {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "lab",
      GIT_AUTHOR_EMAIL: "lab@local",
      GIT_COMMITTER_NAME: "lab",
      GIT_COMMITTER_EMAIL: "lab@local",
    },
  });
  return (r.stdout || "").trim();
}

// Runs one headless Claude Code call. Streams the transcript to transcriptPath.
export function runClaude({ cfg, cwd, prompt, transcriptPath, wallMs }) {
  // Slash commands such as /goal are passed as the prompt argument (as in the docs), not on stdin
  const asArg = prompt.startsWith("/");
  const args = ["-p", ...(asArg ? [prompt] : []), "--output-format", "stream-json", "--verbose", "--max-turns", String(cfg.caps.maxTurnsPerCall)];
  args.push("--permission-mode", "acceptEdits");
  if (cfg.model) args.push("--model", cfg.model);
  args.push(...cfg.extraClaudeArgs);
  args.push("--allowedTools", ...cfg.allowedTools);

  return new Promise((resolve) => {
    const started = Date.now();
    const out = fs.createWriteStream(transcriptPath, { flags: "a" });
    const child = spawn(cfg.claudeBin, args, { cwd, env: process.env, stdio: ["pipe", "pipe", "pipe"] });
    let buf = "";
    let result = null;
    let toolCalls = 0;
    let timedOut = false;
    const streamed = { output: 0, total: 0 }; // fallback when a killed call never sends its result line

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 5000);
    }, wallMs);

    child.stdout.on("data", (chunk) => {
      out.write(chunk);
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        try {
          const ev = JSON.parse(line);
          if (ev.type === "result") result = ev;
          if (ev.type === "assistant") {
            for (const c of ev.message?.content || []) if (c.type === "tool_use") toolCalls++;
            const mu = ev.message?.usage;
            if (mu) {
              streamed.output += mu.output_tokens || 0;
              streamed.total += (mu.input_tokens || 0) + (mu.output_tokens || 0) + (mu.cache_creation_input_tokens || 0) + (mu.cache_read_input_tokens || 0);
            }
          }
        } catch {}
      }
    });
    child.stderr.on("data", (c) => out.write(c));
    child.on("error", (e) => {
      clearTimeout(timer);
      out.end();
      resolve({ error: String(e), costUsd: 0, tokens: 0, turns: 0, toolCalls, timedOut, wallMs: Date.now() - started });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      out.end();
      const u = result?.usage || {};
      const tokens =
        (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
      resolve({
        exitCode: code,
        subtype: result?.subtype ?? (timedOut ? "killed_wall_clock" : "no_result"),
        costUsd: result?.total_cost_usd || 0,
        costKnown: Boolean(result),
        tokens: result ? tokens : streamed.total,
        outputTokens: result ? u.output_tokens || 0 : streamed.output,
        turns: result?.num_turns || 0,
        toolCalls,
        timedOut,
        wallMs: Date.now() - started,
      });
    });
    child.stdin.end(asArg ? "" : prompt);
  });
}

// Small seeded shuffle so arm order is mixed but reproducible.
export function shuffle(arr, seed) {
  const a = [...arr];
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
