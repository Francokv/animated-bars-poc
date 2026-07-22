import { z } from "zod";
import { useCurrentFrame, useVideoConfig, interpolate, staticFile } from "remotion";
import { generateBarItems, rankAt, type BarItem } from "./data/generateDataset";

// Side-channel: at build time the CLI wrapper writes src/data/loaded.json
// with the parsed data. We read it lazily via staticFile() so the
// bundler can resolve the path. If the file is missing the synthetic
// generator kicks in.
let cachedLoadedData: { items: BarItem[]; datasetLabels: string[] } | null = null;
function getLoadedData(): { items: BarItem[]; datasetLabels: string[] } | null {
  if (cachedLoadedData !== null) return cachedLoadedData;
  try {
    // staticFile returns a URL string; fetch it at render time.
    // We use a synchronous read via XMLHttpRequest only inside the
    // bundler's resolve context — but Remotion's bundler runs this code
    // in Node when it's part of the component tree. To stay safe we use
    // require() with the .json extension which webpack handles.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const data = require("./data/loaded.json");
    cachedLoadedData = data;
    return data;
  } catch {
    return null;
  }
}

/**
 * Configurable props for the BarChart composition.
 *
 * The chart is data-driven: a list of items, each carrying N values.
 * Each "dataset" is one snapshot in time. We render a transition between
 * consecutive datasets so the chart appears to evolve.
 *
 * Tunables:
 *   - title / subtitle: shown above the chart.
 *   - datasetLabels: e.g. ["2005", "2006", ..., "2024"] for the X axis.
 *   - secondsPerDataset: how long each transition lasts. Larger = slower.
 *   - holdFrames: frames to keep the final ranking still before moving on.
 *   - topN: only render the top N items (default 20 = render all of them).
 */
export const barChartSchema = z.object({
  title: z.string().default("Animated Bar Chart Race"),
  subtitle: z.string().default("Top items over time"),
  datasetLabels: z.array(z.string()).default(
    Array.from({ length: 20 }, (_, i) => String(2005 + i)),
  ),
  secondsPerDataset: z.number().min(0.1).max(20).default(1.5),
  holdFrames: z.number().int().min(0).max(120).default(15),
  topN: z.number().int().min(1).max(40).default(20),
  // Items loaded from a file or passed in via CLI wrapper. When present,
  // this overrides the synthetic generator and the `datasetLabels` from
  // the source file take precedence over the schema default.
  // We accept arbitrary JSON here (Remotion serializes the prop value);
  // the shape is validated inside the component.
  loadedItems: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        color: z.string(),
        values: z.array(z.number()),
      }),
    )
    .optional(),
  loadedDatasetLabels: z.array(z.string()).optional(),
});

export type BarChartProps = z.infer<typeof barChartSchema>;

/**
 * Compute the timing layout for the animation.
 *
 *   [transition 0->1] -> [transition 1->2] -> ... -> [transition (N-2)->(N-1)] -> [end hold]
 *
 * Transitions chain back-to-back: as soon as one finishes, the next begins
 * with no pause in between. Only the final dataset gets a hold of
 * `holdFrames` so the viewer can read the final ranking.
 *
 * Returns:
 *   - transitionStarts[i]: frame index where the transition from dataset i
 *     to dataset i+1 begins.
 *   - transitionFrames: length (in frames) of every transition.
 *   - endHoldFrames: length of the hold at the very end.
 *   - totalFrames: composition duration in frames.
 */
export function buildTimeline(
  datasetCount: number,
  fps: number,
  secondsPerDataset: number,
  holdFrames: number,
) {
  const transitionFrames = Math.max(1, Math.round(secondsPerDataset * fps));
  const transitionStarts: number[] = [];
  // Back-to-back transitions: no gap between them.
  for (let i = 0; i < datasetCount - 1; i++) {
    transitionStarts.push(i * transitionFrames);
  }
  return {
    transitionStarts,
    transitionFrames,
    endHoldFrames: holdFrames,
    totalFrames: (datasetCount - 1) * transitionFrames + holdFrames,
  };
}

/**
 * Get the dataset indices bracketing the current frame, and the local progress.
 *
 * Returns fromIndex = toIndex only when sitting in the END hold (past the
 * last transition). During every transition window the indices differ by 1,
 * so progress is always a fraction in [0, 1) and motion is continuous.
 */
export function currentBracket(
  frame: number,
  transitionStarts: number[],
  transitionFrames: number,
  _holdFramesUnused: number,
) {
  // Walk every transition window. Since transitions are back-to-back, any
  // frame before the last transitionStart falls inside exactly one of them.
  for (let i = 0; i < transitionStarts.length; i++) {
    const start = transitionStarts[i];
    const end = start + transitionFrames;
    if (frame >= start && frame < end) {
      const localProgress = (frame - start) / transitionFrames;
      return { fromIndex: i, toIndex: i + 1, localProgress };
    }
  }
  // Past the last transition: settled on the final dataset (end hold).
  return {
    fromIndex: transitionStarts.length,
    toIndex: transitionStarts.length,
    localProgress: 1,
  };
}

// ------------------- Component ----------------------------------------------

const ROW_HEIGHT = 38;
const ROW_GAP = 6;
const BAR_HEIGHT = ROW_HEIGHT;
const PADDING_LEFT = 200; // space for labels on the left
const PADDING_RIGHT = 60;
const PADDING_TOP = 140; // title block + big year indicator
const PADDING_BOTTOM = 90; // x-axis + dataset label

const BG = "#0b1020";
const TEXT_PRIMARY = "#f8fafc";
const TEXT_SECONDARY = "#94a3b8";
const AXIS = "#334155";

export const BarChart: React.FC<BarChartProps> = ({
  title,
  subtitle,
  datasetLabels,
  secondsPerDataset,
  holdFrames,
  topN,
  loadedItems,
  loadedDatasetLabels: loadedLabelsProp,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();

  // Decide where the items come from at render time.
  //
  // Order of preference:
  //   1. If the user passes `loadedItems` via props (loaded data injected
  //      from outside the component, e.g. via the CLI build wrapper), use
  //      it. The matching `loadedDatasetLabels` prop carries the column
  //      headers from the source file.
  //   2. If src/data/loaded.json exists (written by scripts/load-data.mjs
  //      during the build pipeline), read it.
  //   3. Otherwise, fall back to the synthetic generator with a fixed seed.
  //
  // Dataset labels precedence: `loadedLabelsProp` (prop) > labels from
  // loaded.json > `datasetLabels` (schema default).
  const loadedFromFile = getLoadedData();
  const externalItems: BarItem[] | undefined =
    loadedItems && loadedItems.length > 0
      ? (loadedItems as BarItem[])
      : loadedFromFile?.items;
  const effectiveDatasetLabels =
    loadedLabelsProp ??
    loadedFromFile?.datasetLabels ??
    datasetLabels;
  const items: BarItem[] = externalItems ?? generateBarItems({
      itemCount: 20,
      datasetCount: effectiveDatasetLabels.length,
      seed: 1337,
      baseValue: 60,
      volatility: 0.45,
      maxDrift: 0.06,
      minValue: 1,
    });

  const datasetCount = items[0].values.length;

  const { transitionStarts, transitionFrames, totalFrames } = buildTimeline(
    datasetCount,
    fps,
    secondsPerDataset,
    holdFrames,
  );

  const { fromIndex, toIndex, localProgress } = currentBracket(
    frame,
    transitionStarts,
    transitionFrames,
    0, // holdFrames no longer needed for back-to-back transitions
  );

  // Progress drives the position of every row and the value of every bar.
  //
  // Behavior:
  //   - Inside any transition window: progress is LINEAR in time, ranging
  //     from 0 (dataset `fromIndex`) to 1 (dataset `toIndex`). This gives
  //     constant velocity during the transition — no acceleration or
  //     deceleration.
  //   - Past the last transition: progress = 1, settled on the final dataset
  //     (the end hold).
  //
  // We deliberately do NOT use Remotion's `spring()` here: springs have an
  // ease-in/ease-out shape, which produces a perceptible slow-fast-slow
  // cadence across each transition. Linear interpolation gives a uniform
  // race-like motion, and is also the right primitive to expose if you
  // later want to swap in a custom easing curve.
  const progress = toIndex === fromIndex ? 1 : localProgress;

  // Snapshots at from/to dataset indices, ranked desc.
  const fromRanking = rankAt(items, fromIndex).slice(0, topN);
  const toRanking = rankAt(items, toIndex).slice(0, topN);

  // Compute value at the current animation progress for every (from, to) item pair.
  // We also need to render items that appear/disappear from the topN list, so we
  // union the ids present in either ranking.
  const idSet = new Set<string>();
  for (const r of fromRanking) idSet.add(r.id);
  for (const r of toRanking) idSet.add(r.id);

  // Compute max value for axis scaling.
  //
  // (Dynamic axis scale computed below — see `xAxisMax`.)

  const chartLeft = PADDING_LEFT;
  const chartTop = PADDING_TOP;
  const chartWidth = width - PADDING_LEFT - PADDING_RIGHT;
  const chartHeight = height - PADDING_TOP - PADDING_BOTTOM;

  const rowSlot = ROW_HEIGHT + ROW_GAP;
  const visibleRows = topN;
  const totalRowsHeight = visibleRows * rowSlot - ROW_GAP;
  const rowOffsetY = (chartHeight - totalRowsHeight) / 2;

  // For each item, compute interpolated value + target row index.
  // The target row is its position in `toRanking` (0-based). When an item is
  // not in toRanking (it fell off), it interpolates toward the row just below
  // the bottom and fades out.
  type Row = {
    id: string;
    label: string;
    color: string;
    fromValue: number;
    toValue: number;
    fromRank: number; // index in fromRanking
    toRank: number; // index in toRanking; visibleRows + 1 if absent
    inTo: boolean;
    inFrom: boolean;
  };

  const rows: Row[] = [];
  for (const id of idSet) {
    const fromEntry = fromRanking.find((r) => r.id === id);
    const toEntry = toRanking.find((r) => r.id === id);
    const fallback = items.find((it) => it.id === id)!;
    const fromValue = fromEntry?.value ?? fallback.values[fromIndex];
    const toValue = toEntry?.value ?? fallback.values[toIndex];
    const fromRank = fromEntry ? fromRanking.indexOf(fromEntry) : visibleRows + 1;
    const toRank = toEntry ? toRanking.indexOf(toEntry) : visibleRows + 1;
    rows.push({
      id,
      label: fallback.label,
      color: fallback.color,
      fromValue,
      toValue,
      fromRank,
      toRank,
      inFrom: !!fromEntry,
      inTo: !!toEntry,
    });
  }

  // Resolve rank collisions deterministically: when two items want the same
  // target rank, give precedence to the one that was higher before.
  // Sort by interpolated rank ascending (lower index = higher on the chart).
  rows.sort((a, b) => {
    const aRank = a.fromRank + (a.toRank - a.fromRank) * progress;
    const bRank = b.fromRank + (b.toRank - b.fromRank) * progress;
    if (aRank !== bRank) return aRank - bRank;
    // Stable secondary sort by id to keep behavior deterministic across frames.
    return a.id.localeCompare(b.id);
  });

  // After sorting, assign each row a discrete slot so two items never share
  // the same `top` value at the same frame. This is the key step that
  // prevents the overlap seen in mid-transition when several items are
  // close in rank.
  //
  // Slot assignment, by row's position in the sorted list:
  //   - Sorted index 0..visibleRows-1: in-chart slots 0..visibleRows-1.
  //     These are the rows that actually appear in the chart at this frame.
  //   - Sorted index >= visibleRows: clamped to `visibleRows + 1`, the slot
  //     just BELOW the visible chart, so the row animates off-screen.
  //
  // Note: this is purely a *visual* slot for animation purposes. The choice
  // of which items are "outgoing" vs "incoming" is already encoded in the
  // rows' `inFrom` / `inTo` flags and their `fromRank` / `toRank` values;
  // the opacity and value interpolation handle the rest. We don't need to
  // (and shouldn't) force outgoing items into the off-screen slot — they
  // are rendered correctly in their in-chart slot while their opacity fades
  // from 1 to 0 as progress goes from 0 to 1.
  const slotMap = new Map<string, number>();
  for (let i = 0; i < rows.length; i++) {
    const slot = i < visibleRows ? i : visibleRows + 1;
    slotMap.set(rows[i].id, slot);
  }

  // Dynamic X-axis scale: the top-ranked item in the visible chart always
  // reaches ~95% of the chart width, so it stays visually dominant.
  //
  // We interpolate between the top-1 value of `fromRanking` and the top-1
  // value of `toRanking` along the same `progress` that drives the bars.
  // The axis max is that interpolated leader value / 0.95 — this guarantees
  // the leader (and any item tied with it) fills the chart exactly.
  //
  // Why interpolate instead of using the static global max? Because the
  // dataset's leader can change drastically from year to year, and the
  // chart should look "full" at every moment. A static global axis would
  // leave the bars looking tiny in early datasets and crammed in late ones.
  //
  // Edge case: if both rankings are empty (shouldn't happen with valid data)
  // we fall back to 1 to avoid division by zero.
  const fromTop1 = fromRanking[0]?.value ?? 0;
  const toTop1 = toRanking[0]?.value ?? 0;
  const leaderValue =
    toIndex === fromIndex ? toTop1 : interpolate(progress, [0, 1], [fromTop1, toTop1]);
  const xAxisMax = Math.max(leaderValue / 0.95, 1);

  // Year indicator with crossfade between consecutive dataset labels.
  //
  // Naming: "departing" = the label we are leaving (visible at progress=0),
  // "arriving" = the label we are heading toward (visible at progress=1).
  // The departing label fades out across [0, 0.5] and is gone after.
  // The arriving label fades in across [0.5, 1] and is fully visible after.
  // Outside any transition only the final label is shown.
  const departingIndex = fromIndex;
  const arrivingIndex = toIndex;
  const arrivingLabel = effectiveDatasetLabels[arrivingIndex] ?? "";
  const departingLabel = effectiveDatasetLabels[departingIndex] ?? "";
  let arrivingOpacity: number;
  let departingOpacity: number;
  if (toIndex === fromIndex) {
    // End hold: settled on the final label.
    arrivingOpacity = 1;
    departingOpacity = 0;
  } else if (localProgress < 0.5) {
    // First half: departing fades from 1 to 0; arriving not yet visible.
    arrivingOpacity = 0;
    departingOpacity = 1 - localProgress * 2;
  } else {
    // Second half: arriving fades from 0 to 1; departing is gone.
    arrivingOpacity = (localProgress - 0.5) * 2;
    departingOpacity = 0;
  }
  const crossfading = toIndex !== fromIndex;

  // Axis ticks: 5 evenly spaced values from 0 to xAxisMax.
  const tickValues = Array.from({ length: 6 }, (_, i) =>
    Math.round((xAxisMax / 5) * i),
  );

  return (
    <div
      style={{
        width,
        height,
        backgroundColor: BG,
        fontFamily:
          "ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
        color: TEXT_PRIMARY,
        position: "relative",
        overflow: "hidden",
      }}
    >
      {/* Title block */}
      <div
        style={{
          position: "absolute",
          left: PADDING_LEFT,
          top: 28,
          right: PADDING_RIGHT,
        }}
      >
        <div
          style={{
            fontSize: 40,
            fontWeight: 700,
            letterSpacing: -0.5,
          }}
        >
          {title}
        </div>
        <div
          style={{
            fontSize: 20,
            color: TEXT_SECONDARY,
            marginTop: 4,
          }}
        >
          {subtitle}
        </div>
      </div>

      {/* Dataset indicator (year, big and prominent) with crossfade */}
      <div
        style={{
          position: "absolute",
          right: PADDING_RIGHT,
          top: 28,
          fontSize: 56,
          fontWeight: 800,
          color: TEXT_PRIMARY,
          opacity: 0.95,
          textAlign: "right",
          lineHeight: 1,
        }}
      >
        {crossfading && departingLabel !== arrivingLabel && (
          <div
            style={{
              position: "absolute",
              right: 0,
              top: 0,
              opacity: departingOpacity,
            }}
          >
            {departingLabel}
          </div>
        )}
        <div style={{ opacity: arrivingOpacity }}>{arrivingLabel}</div>
      </div>

      {/* Rows container.
          No explicit `height` and `overflow: visible` so rows animating OFF
          the bottom of the chart (slot = visibleRows + 1) can render past
          the chart's bottom edge without being clipped. */}
      <div
        style={{
          position: "absolute",
          left: chartLeft,
          top: chartTop + rowOffsetY,
          width: chartWidth,
          overflow: "visible",
        }}
      >
        {rows.map((row) => {
          const fromY = row.fromRank * rowSlot;
          const toY = row.toRank * rowSlot;
          const y = interpolate(progress, [0, 1], [fromY, toY]);

          const value = interpolate(progress, [0, 1], [row.fromValue, row.toValue]);
          const barWidth = (value / xAxisMax) * chartWidth;

          // Fade in/out for items entering/leaving the visible window.
          const opacity =
            row.inFrom && row.inTo
              ? 1
              : row.inTo
                ? interpolate(progress, [0, 1], [0, 1])
                : row.inFrom
                  ? interpolate(progress, [0, 1], [1, 0])
                  : 0;

          // Pick a discrete slot to avoid overlaps. Items that fall outside
          // the visible window (toRank >= visibleRows) are pushed well below
          // the chart so they animate out of view cleanly. The offset must be
          // larger than the chart's vertical extent to guarantee the row is
          // fully off-screen regardless of the row's own opacity.
          const slot = slotMap.get(row.id) ?? visibleRows + 1;
          const slotY = slot * rowSlot;
          const finalY = slot >= visibleRows + 1 ? chartHeight + 200 : slotY;

          return (
            <div
              key={row.id}
              style={{
                position: "absolute",
                top: finalY,
                // Container spans: label area (negative left) + bar area.
                left: -PADDING_LEFT + 16,
                right: 0,
                height: BAR_HEIGHT,
                opacity,
                willChange: "transform, top, opacity",
              }}
            >
              {/* Label, right-aligned in the left gutter */}
              <div
                style={{
                  position: "absolute",
                  left: 0,
                  top: 0,
                  width: PADDING_LEFT - 24,
                  height: BAR_HEIGHT,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "flex-end",
                  paddingRight: 12,
                  fontSize: 18,
                  fontWeight: 600,
                  color: TEXT_PRIMARY,
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                {row.label}
              </div>

              {/* Bar */}
              {(() => {
                // Show the value label inside the bar when there's enough room, otherwise
                // render it just to the right of the bar so the number is never
                // clipped against the chart edge AND never sits unreadable on a
                // fully-saturated bar background.
                //
                // Decision rule (in priority order):
                //   1. If placing the label OUTSIDE-right would push it past the
                //      chart's right edge, we must keep it INSIDE — but to ensure
                //      readability on a fully-saturated bar we anchor it to the
                //      LEFT edge of the bar with light text. (This is the "leader
                //      dominates the chart" case in the final datasets.)
                //   2. If the bar covers more than ~85% of the chart width, the
                //      label goes OUTSIDE on the right in light text (with shadow
                //      for contrast). Smaller-but-still-large bars get this.
                //   3. If the bar is too short to fit the label, it goes OUTSIDE.
                //   4. Otherwise, INSIDE on the right edge of the bar (dark text).
                const valueStr = Math.round(value).toLocaleString();
                const labelWidth = valueStr.length * 14 + 24;
                const wouldClipOutside =
                  PADDING_LEFT - 16 + Math.max(0, barWidth) + 8 + labelWidth >
                  width - PADDING_RIGHT;
                const barVeryLarge = barWidth > chartWidth * 0.85;
                const barTooSmall = barWidth < labelWidth;
                const showOutside = !wouldClipOutside && (barVeryLarge || barTooSmall);
                // If we can't show outside AND the bar is huge, anchor the label
                // inside on the LEFT edge of the bar (light text), so it's still
                // readable on any saturated color.
                const anchorInsideLeft = !showOutside && barVeryLarge;
                return (
                  <>
                    <div
                      style={{
                        position: "absolute",
                        left: PADDING_LEFT - 16,
                        top: 6,
                        height: BAR_HEIGHT - 12,
                        width: Math.max(0, barWidth),
                        backgroundColor: row.color,
                        borderRadius: 6,
                        boxShadow: `0 0 12px ${row.color}55`,
                        willChange: "width",
                      }}
                    />
                    {value >= xAxisMax * 0.04 && (
                      <div
                        style={{
                          position: "absolute",
                          left: showOutside
                            ? PADDING_LEFT - 16 + barWidth + 8
                            : anchorInsideLeft
                              ? PADDING_LEFT - 16 + 8
                              : PADDING_LEFT - 16 + barWidth - 10,
                          top: 6,
                          height: BAR_HEIGHT - 12,
                          display: "flex",
                          alignItems: "center",
                          fontSize: 16,
                          fontWeight: 700,
                          // Color & shadow depend on where the label sits:
                          //   - Outside (light bg of chart): light text + shadow
                          //   - Inside on left of huge bar (any color): light text + shadow
                          //   - Inside on right of normal bar: dark text (saturated bar is fine
                          //     since the right edge is just the colored fill)
                          color:
                            showOutside || anchorInsideLeft ? TEXT_PRIMARY : "#0b1020",
                          textShadow:
                            showOutside || anchorInsideLeft
                              ? "0 1px 3px rgba(0,0,0,0.7)"
                              : "none",
                          transform:
                            showOutside
                              ? "none"
                              : anchorInsideLeft
                                ? "none"
                                : "translateX(-100%)",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {valueStr}
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
          );
        })}
      </div>

      {/* X axis */}
      <div
        style={{
          position: "absolute",
          left: chartLeft,
          right: PADDING_RIGHT,
          bottom: 56,
          height: 1,
          backgroundColor: AXIS,
        }}
      />
      <div
        style={{
          position: "absolute",
          left: chartLeft,
          right: PADDING_RIGHT,
          bottom: 28,
          height: 28,
          display: "flex",
          justifyContent: "space-between",
          fontSize: 14,
          color: TEXT_SECONDARY,
        }}
      >
        {tickValues.map((v, i) => (
          <div key={i}>{v.toLocaleString()}</div>
        ))}
      </div>

      {/* Total frame counter for debugging in preview (optional) */}
      {/* <div style={{ position: "absolute", top: 8, right: 12, fontSize: 12, color: TEXT_SECONDARY }}>
        frame {frame}/{totalFrames}
      </div> */}
    </div>
  );
};