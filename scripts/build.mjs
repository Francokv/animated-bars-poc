#!/usr/bin/env node
/**
 * Build wrapper: `pnpm build <path-to-data-file>`
 *
 * Pipeline:
 *   1. Run scripts/load-data.mjs <path> to convert the input file into
 *      src/data/loaded.json (a static asset the Remotion bundler can read).
 *   2. Invoke Remotion's render command with concurrency=2.
 *
 * Accepted formats: .xlsx, .xls, .csv, .tsv.
 * Pass --synthetic (no file) to fall back to the synthetic generator.
 * Pass --help for usage.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const projectRoot = process.cwd();
const dataDir = join(projectRoot, "src", "data");
const arg = process.argv[2];
const outputArg = process.argv[3];

if (!existsSync(dataDir)) mkdirSync(dataDir, { recursive: true });

if (arg === "--help" || arg === "-h") {
  console.log(`Usage:
  pnpm build <path-to-data.{xlsx,xls,csv,tsv}> [output.mp4]
  pnpm build --synthetic [output.mp4]   # use the synthetic dataset
  pnpm build --help`);
  process.exit(0);
}

// Step 1: load data into src/data/loaded.json (or clear it).
console.log("[build] Step 1/2: load data");
const loaderArgs = arg ? [arg] : ["--synthetic"];
const loaderRes = spawnSync("node", ["scripts/load-data.mjs", ...loaderArgs], {
  stdio: "inherit",
  cwd: projectRoot,
});
if (loaderRes.status !== 0) process.exit(loaderRes.status ?? 1);

// Step 2: render via Remotion.
console.log("[build] Step 2/2: render");
const output = outputArg || "out/bar-chart.mp4";
const cmd = "npx";
const args = [
  "remotion",
  "render",
  "src/index.ts",
  "BarChart",
  output,
  "--concurrency=2",
];
console.log(`[build] Running: ${cmd} ${args.join(" ")}`);
const res = spawnSync(cmd, args, { stdio: "inherit", cwd: projectRoot });
process.exit(res.status ?? 0);