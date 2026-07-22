import { Composition } from "remotion";
import { BarChart, barChartSchema, buildTimeline } from "./BarChart";
import "./index.css";

/**
 * Default props drive the Studio preview AND the default CLI render.
 * Change them in src/Root.tsx or override per-render via the CLI.
 */
const defaultProps = {
  title: "Bar Chart Race",
  subtitle: "Generic items, ordered by value over time",
  datasetLabels: Array.from({ length: 20 }, (_, i) => String(2005 + i)),
  secondsPerDataset: 1.5,
  holdFrames: 15,
  topN: 10,
} as const;

export const RemotionRoot: React.FC = () => {
  // 20 datasets; the last dataset stays still for `holdFrames` before the
  // animation ends. We pre-compute the total frames so the composition
  // duration matches the actual rendered animation.
  const fps = 30;
  const datasetCount = defaultProps.datasetLabels.length;
  const { totalFrames } = buildTimeline(
    datasetCount,
    fps,
    defaultProps.secondsPerDataset,
    defaultProps.holdFrames,
  );

  return (
    <>
      <Composition
        id="BarChart"
        component={BarChart}
        durationInFrames={totalFrames}
        fps={fps}
        width={1920}
        height={1080}
        schema={barChartSchema}
        defaultProps={defaultProps}
      />
    </>
  );
};