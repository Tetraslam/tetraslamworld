"use client";

import type { LensId } from "@/lib/alchemy/scenes";
import styles from "../alchemy.module.css";

export interface LensLegendStripProps {
  lens: LensId;
}

interface LensLegendSpec {
  readonly label: string;
  readonly gradient: string;
  readonly ticks: readonly string[];
  readonly unit: string;
}

type LegendLensId = Exclude<LensId, 0>;

const LENS_LEGENDS: Record<LegendLensId, LensLegendSpec> = {
  1: {
    label: "thermal",
    gradient:
      "linear-gradient(90deg, #182a4a 0%, #4f2c68 28%, #b83a2d 56%, #e89c31 82%, #fff5d6 100%)",
    ticks: ["70 K", "295 K", "1500 K", "4000 K+"],
    unit: "blackbody",
  },
  2: {
    label: "pressure",
    gradient:
      "linear-gradient(90deg, #1e4e79 0%, #5c8db8 25%, #c8c5bc 50%, #cf7c44 75%, #8f2d1e 100%)",
    ticks: ["-kPa", "0 (101.3)", "+kPa"],
    unit: "ΔP",
  },
  3: {
    label: "optics",
    gradient:
      "linear-gradient(90deg, #14181e 0%, #3a5fa8 30%, #45a887 58%, #e2b842 82%, #f5f2e8 100%)",
    ticks: ["0", "mid", "4095"],
    unit: "lux",
  },
  4: {
    label: "electric",
    gradient:
      "linear-gradient(90deg, #2b5ca8 0%, #6994d6 28%, #222634 50%, #d97a36 72%, #f7d36a 100%)",
    ticks: ["-12.8 V", "GND", "+12.7 V"],
    unit: "potential",
  },
  5: {
    label: "ecology",
    gradient:
      "linear-gradient(90deg, #2c241b 0%, #6b4e33 25%, #4b7a47 55%, #78a85a 78%, #d9d066 100%)",
    ticks: ["inert", "soil", "flora", "O2 rich"],
    unit: "biome",
  },
};

export function LensLegendStrip({ lens }: LensLegendStripProps) {
  if (lens === 0) return null;
  const spec = LENS_LEGENDS[lens];

  return (
    <div
      className={styles.lensLegend}
      role="note"
      aria-label={`${spec.label} lens scale legend`}
    >
      <span className={styles.lensLegendLabel}>{spec.label}</span>
      <span
        className={styles.lensLegendBar}
        style={{ background: spec.gradient }}
        aria-hidden="true"
      />
      <span className={styles.lensLegendTicks}>
        {spec.ticks.map((tick) => (
          <span key={tick}>{tick}</span>
        ))}
      </span>
      <span className={styles.lensLegendUnit}>{spec.unit}</span>
    </div>
  );
}

export default LensLegendStrip;
