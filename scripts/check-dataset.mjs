// Quick sanity check for the dataset generator.
// Run: node scripts/check-dataset.mjs

import { generateBarItems, rankAt } from "../src/data/generateDataset.ts";

const items = generateBarItems({
  itemCount: 20,
  datasetCount: 20,
  seed: 1337,
  baseValue: 60,
  volatility: 0.45,
  maxDrift: 0.06,
  minValue: 1,
});

console.log(`Items: ${items.length}, datasets per item: ${items[0].values.length}`);
console.log("\nLabels / colors:");
for (const it of items) {
  console.log(`  ${it.id.padEnd(8)} ${it.label.padEnd(10)} ${it.color}  values: [${it.values.map((v) => Math.round(v)).join(", ")}]`);
}

console.log("\nRanking at dataset 0 (initial):");
for (const [i, r] of rankAt(items, 0).entries()) {
  console.log(`  #${i + 1}  ${r.label.padEnd(10)} ${r.color}  value=${Math.round(r.value)}`);
}

console.log("\nRanking at dataset 19 (final):");
for (const [i, r] of rankAt(items, 19).entries()) {
  console.log(`  #${i + 1}  ${r.label.padEnd(10)} ${r.color}  value=${Math.round(r.value)}`);
}

const maxVal = Math.max(...items.flatMap((it) => it.values));
console.log(`\nGlobal max value: ${Math.round(maxVal)}`);