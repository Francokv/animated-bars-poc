/**
 * Generic dataset generator for a horizontal bar-chart race animation.
 *
 * Design:
 *  - N items (default 20) tracked across T datasets (default 20).
 *  - Each item has a per-dataset "value" (acts like a yearly stock price / metric).
 *  - Each item has a stable color so the user can track it across datasets.
 *  - Generation is deterministic (seeded RNG) so renders are reproducible.
 *  - Each item carries a gentle per-item drift and random walk to look organic.
 *
 * The dataset is GENERIC: it has no domain knowledge (no "stocks", "countries",
 * "products"). The caller can rename labels and replace colors freely.
 */

export type BarItem = {
  /** Stable identifier (also used as React key). */
  id: string;
  /** Display label rendered on the bar. */
  label: string;
  /** Stable color for the bar. */
  color: string;
  /** Value per dataset index (0..datasets.length - 1). */
  values: number[];
};

// ---------- Seeded RNG (Mulberry32) -----------------------------------------
function mulberry32(seed: number) {
  let s = seed >>> 0;
  return function rand() {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- Palette ---------------------------------------------------------
// 24 perceptually-distinct hues; cycle if more than 24 items requested.
const PALETTE: string[] = [
  "#ef4444", "#f97316", "#f59e0b", "#eab308", "#84cc16",
  "#22c55e", "#10b981", "#14b8a6", "#06b6d4", "#0ea5e9",
  "#3b82f6", "#6366f1", "#8b5cf6", "#a855f7", "#d946ef",
  "#ec4899", "#f43f5e", "#fb7185", "#fb923c", "#facc15",
  "#a3e635", "#4ade80", "#2dd4bf", "#38bdf8",
];

// ---------- Public API ------------------------------------------------------

export type GenerateOptions = {
  itemCount?: number;        // default 20
  datasetCount?: number;     // default 20
  /** Base value scale (values will hover around this magnitude). */
  baseValue?: number;        // default 50
  /** Per-step volatility as a fraction of baseValue. */
  volatility?: number;       // default 0.35
  /** Per-item per-step drift as a fraction of baseValue (positive or negative). */
  maxDrift?: number;         // default 0.04
  /** Min value clamp so bars never collapse to zero visually. */
  minValue?: number;         // default 1
  /** Seed for reproducible generation. */
  seed?: number;             // default 1337
  /** Labels for the items. If shorter than itemCount, generic labels are used. */
  labels?: string[];
  /** Override colors per item id. Otherwise derived from PALETTE. */
  colors?: string[];
};

export type Dataset = {
  /** Values for a given dataset index across all items. */
  values: number[];
};

/**
 * Generate a synthetic dataset of items x datasets.
 *
 * Each item's value across time is:
 *   v[0] = baseValue * (0.6 + 0.8 * rand())     // varied starting points
 *   v[t] = clamp(v[t-1] * (1 + drift_i) + noise, minValue, +Infinity)
 *
 * The "stock price per year" semantics are baked into the time-axis, but the
 * generator itself is domain-agnostic.
 */
export function generateBarItems(opts: GenerateOptions = {}): BarItem[] {
  const {
    itemCount = 20,
    datasetCount = 20,
    baseValue = 50,
    volatility = 0.35,
    maxDrift = 0.04,
    minValue = 1,
    seed = 1337,
    labels,
    colors,
  } = opts;

  const rand = mulberry32(seed);
  const items: BarItem[] = [];

  for (let i = 0; i < itemCount; i++) {
    const id = `item-${i}`;
    const label = labels?.[i] ?? `Item ${String.fromCharCode(65 + (i % 26))}${i >= 26 ? Math.floor(i / 26) : ""}`;
    const color = colors?.[i] ?? PALETTE[i % PALETTE.length];

    // Per-item drift bias: some items trend up, some down, some flat.
    const drift = (rand() * 2 - 1) * maxDrift;

    const values: number[] = [];
    // Start with a varied starting value around baseValue.
    let prev = baseValue * (0.6 + rand() * 0.8);
    values.push(Math.max(minValue, prev));

    for (let t = 1; t < datasetCount; t++) {
      // Multiplicative drift + additive noise.
      const noise = (rand() * 2 - 1) * volatility * baseValue;
      const next = prev * (1 + drift) + noise;
      prev = Math.max(minValue, next);
      values.push(prev);
    }

    items.push({ id, label, color, values });
  }

  return items;
}

/**
 * Extract the dataset slice for a given dataset index.
 * Returns a sorted-by-value-desc snapshot of { id, label, color, value }.
 */
export type RankedEntry = {
  id: string;
  label: string;
  color: string;
  value: number;
};

export function rankAt(items: BarItem[], datasetIndex: number): RankedEntry[] {
  return items
    .map((it) => ({
      id: it.id,
      label: it.label,
      color: it.color,
      value: it.values[datasetIndex] ?? 0,
    }))
    .sort((a, b) => b.value - a.value);
}