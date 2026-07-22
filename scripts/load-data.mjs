/**
 * Build-time loader: invoked by scripts/build.mjs BEFORE the Remotion render
 * runs. Reads the source data file (xlsx/xls/csv/tsv), converts it to a JSON
 * blob, and writes it to src/data/loaded.json so the bundler can pick it up.
 *
 * Why not do this in the React component? Because Remotion's bundler runs
 * the component in a browser-like environment (webpack). Calling `node:fs`
 * from inside the component throws UnhandledSchemeError. By moving the I/O
 * to a build-time step we keep the component pure.
 */
import { existsSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { resolve, extname, join } from "node:path";
import * as XLSX from "xlsx";

const projectRoot = process.cwd();
const dataDir = join(projectRoot, "src", "data");
const arg = process.argv[2];

// 24-color palette (matches generateDataset.ts).
const PALETTE = [
  "#ef4444", "#f97316", "#f59e0b", "#eab308", "#84cc16",
  "#22c55e", "#10b981", "#14b8a6", "#06b6d4", "#0ea5e9",
  "#3b82f6", "#6366f1", "#8b5cf6", "#a855f7", "#d946ef",
  "#ec4899", "#f43f5e", "#fb7185", "#fb923c", "#facc15",
  "#a3e635", "#4ade80", "#2dd4bf", "#38bdf8",
];

function isNumericLike(s) {
  if (typeof s !== "string") return false;
  const cleaned = s.replace(/[, ]/g, "").replace(/[%]$/, "");
  if (cleaned === "" || cleaned === "-") return false;
  return !isNaN(Number(cleaned));
}

function parseNumberish(v) {
  if (v === null || v === undefined) return 0;
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  const s = String(v).trim();
  if (!s) return 0;
  const cleaned = s
    .replace(/[$€£¥₩]/g, "")
    .replace(/[, ]/g, "")
    .replace(/[%]$/, "");
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function parseCsv(text) {
  const out = [];
  let row = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        row.push(cell);
        cell = "";
      } else if (ch === "\n" || ch === "\r") {
        row.push(cell);
        cell = "";
        if (row.length > 1 || row[0] !== "") out.push(row);
        row = [];
        if (ch === "\r" && text[i + 1] === "\n") i++;
      } else {
        cell += ch;
      }
    }
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    if (row.length > 1 || row[0] !== "") out.push(row);
  }
  return out;
}

function rowsToJSON(rows) {
  if (rows.length < 2) {
    throw new Error(`File has ${rows.length} rows; need a header plus data rows.`);
  }
  const header = rows[0].map((c) => String(c ?? "").trim());
  // Detect long layout: if header has <=3 columns and column 2 is mostly
  // non-numeric, treat as (label, dataset, value).
  let isLong = false;
  if (header.length <= 3) {
    let nonNumericInCol2 = 0;
    let total = 0;
    for (let i = 1; i < rows.length; i++) {
      const cell = rows[i]?.[1];
      if (cell === undefined || cell === "") continue;
      total++;
      if (!isNumericLike(cell)) nonNumericInCol2++;
    }
    isLong = total > 0 && nonNumericInCol2 / total > 0.5;
  }
  if (isLong) {
    return parseLongJSON(header, rows);
  }
  return parseWideJSON(header, rows);
}

function parseWideJSON(header, rows) {
  const datasetLabels = header.slice(1);
  const items = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r || r.length === 0) continue;
    const label = String(r[0] ?? "").trim();
    if (!label) continue;
    const values = [];
    for (let j = 1; j < header.length; j++) {
      values.push(parseNumberish(r[j]));
    }
    if (values.every((v) => !v)) continue;
    items.push({
      id: `loaded-${i}`,
      label,
      color: PALETTE[(i - 1) % PALETTE.length],
      values,
    });
  }
  return { items, datasetLabels };
}

function parseLongJSON(header, rows) {
  const hasValueCol = header.length >= 3;
  const map = new Map();
  const datasetSet = new Set();
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r || r.length === 0) continue;
    const label = String(r[0] ?? "").trim();
    const dataset = hasValueCol
      ? String(r[1] ?? "").trim()
      : String(i - 1);
    const valueRaw = hasValueCol ? r[2] : r[1];
    if (!label) continue;
    const value = parseNumberish(valueRaw);
    if (!map.has(label)) map.set(label, new Map());
    map.get(label).set(dataset, value);
    datasetSet.add(dataset);
  }
  const datasetLabels = [];
  const seen = new Set();
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r) continue;
    const dataset = hasValueCol
      ? String(r[1] ?? "").trim()
      : String(i - 1);
    if (!seen.has(dataset)) {
      seen.add(dataset);
      datasetLabels.push(dataset);
    }
  }
  const items = [];
  let i = 0;
  for (const [label, valuesMap] of Array.from(map.entries())) {
    const values = datasetLabels.map((d) => valuesMap.get(d) ?? 0);
    if (values.every((v) => !v)) continue;
    items.push({
      id: `loaded-${i++}`,
      label,
      color: PALETTE[(i - 1) % PALETTE.length],
      values,
    });
  }
  return { items, datasetLabels };
}

function loadFromPath(srcPath) {
  const lower = srcPath.toLowerCase();
  let rows;
  if (lower.endsWith(".xlsx") || lower.endsWith(".xls")) {
    const buf = readFileSync(srcPath);
    const wb = XLSX.read(buf, { type: "buffer" });
    const sheetName = wb.SheetNames[0];
    if (!sheetName) throw new Error(`No sheets found in ${srcPath}`);
    rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], {
      header: 1,
      raw: false,
      defval: "",
    });
  } else if (lower.endsWith(".tsv")) {
    const text = readFileSync(srcPath, "utf-8");
    rows = text
      .split(/\r?\n/)
      .filter((l) => l.length > 0)
      .map((l) => l.split("\t"));
  } else if (lower.endsWith(".csv")) {
    const text = readFileSync(srcPath, "utf-8");
    rows = parseCsv(text);
  } else {
    throw new Error(`Unsupported extension on "${srcPath}".`);
  }
  const result = rowsToJSON(rows);
  if (result.items.length === 0) {
    throw new Error(`Parsed 0 items from ${srcPath}.`);
  }
  return result;
}

function main() {
  if (!arg || arg === "--synthetic" || arg === "-s") {
    // Clear loaded.json so the component falls back to the synthetic generator.
    const out = join(dataDir, "loaded.json");
    if (existsSync(out)) {
      unlinkSync(out);
      console.log(`[loader] Removed ${out} — using synthetic dataset.`);
    } else {
      console.log("[loader] No loaded.json present — using synthetic dataset.");
    }
    return;
  }
  const srcPath = resolve(arg);
  if (!existsSync(srcPath)) {
    console.error(`[loader] File not found: ${srcPath}`);
    process.exit(1);
  }
  const ext = extname(srcPath).toLowerCase();
  if (![".xlsx", ".xls", ".csv", ".tsv"].includes(ext)) {
    console.error(`[loader] Unsupported extension "${ext}".`);
    process.exit(1);
  }
  const data = loadFromPath(srcPath);
  const out = join(dataDir, "loaded.json");
  writeFileSync(out, JSON.stringify(data), "utf-8");
  console.log(
    `[loader] Wrote ${out} (${data.items.length} items, ${data.datasetLabels.length} datasets)`,
  );
}

main();