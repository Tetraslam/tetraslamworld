"use client";

import type { LensId } from "@/lib/alchemy/scenes";
import styles from "../alchemy.module.css";

export interface LensLegendStripProps {
  lens: LensId;
}

interface RampLensLegendSpec {
  readonly kind: "ramp";
  readonly label: string;
  readonly gradient: string;
  readonly ticks: readonly string[];
  readonly unit: string;
}

interface SwatchLensLegendSpec {
  readonly kind: "swatches";
  readonly label: string;
  readonly swatches: readonly {
    readonly label: string;
    readonly color: string;
  }[];
  readonly unit: string;
}

type LensLegendSpec = RampLensLegendSpec | SwatchLensLegendSpec;

type LegendLensId = Exclude<LensId, 0>;

const LENS_LEGENDS: Record<LegendLensId, LensLegendSpec> = {
  1: {
    kind: "ramp",
    label: "thermal",
    gradient:
      "linear-gradient(90deg, #0e0f4b 0%, #312235 19%, #ad263e 41%, #fa9a21 71%, #fffbd9 100%)",
    ticks: ["50 K", "295 K", "1500 K", "3500 K+"],
    unit: "blackbody",
  },
  2: {
    kind: "ramp",
    label: "pressure",
    gradient:
      "linear-gradient(90deg, #28a6b8 0%, #1c6a7d 25%, #23303b 50%, #c85c34 75%, #f09c5a 100%)",
    ticks: ["-kPa (teal)", "0 (slate)", "+kPa (terracotta)"],
    unit: "arrows = flow",
  },
  3: {
    kind: "ramp",
    label: "optics",
    gradient:
      "linear-gradient(90deg, #080c0e 0%, #e64545 28%, #48d960 54%, #4f98ff 78%, #fff6de 100%)",
    ticks: ["R / G / B rays", "caustics"],
    unit: "darkroom optical bench",
  },
  4: {
    kind: "ramp",
    label: "electric",
    gradient:
      "linear-gradient(90deg, #2563c9 0%, #1d418e 22%, #3ca38b 50%, #e08b2c 76%, #45e4ff 100%)",
    ticks: ["-V (blue)", "GND (mint conductors)", "+V (amber)"],
    unit: "cyan arcs",
  },
  5: {
    kind: "swatches",
    label: "ecology",
    swatches: [
      { label: "plant", color: "#4e9b4a" },
      { label: "moss", color: "#4f7352" },
      { label: "algae", color: "#3c9175" },
      { label: "coral", color: "#c87068" },
      { label: "fungus", color: "#a47a58" },
      { label: "fauna", color: "#dcc45c" },
    ],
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
      {spec.kind === "ramp" ? (
        <div className={styles.lensLegendRamp}>
          <span
            className={styles.lensLegendBar}
            style={{ background: spec.gradient }}
            aria-hidden="true"
          >
            {spec.ticks.map((tick, index) => (
              <span
                key={tick}
                className={styles.lensLegendPip}
                style={{
                  left:
                    spec.ticks.length > 1
                      ? `${(index / (spec.ticks.length - 1)) * 100}%`
                      : "0%",
                }}
              />
            ))}
          </span>
          <span className={styles.lensLegendTicks}>
            {spec.ticks.map((tick) => (
              <span key={tick}>{tick}</span>
            ))}
          </span>
        </div>
      ) : (
        <ul
          className={styles.lensLegendSwatches}
          aria-label="ecology biome swatches"
        >
          {spec.swatches.map((swatch) => (
            <li key={swatch.label} className={styles.lensLegendSwatchItem}>
              <span
                className={styles.lensLegendSwatch}
                style={{ background: swatch.color }}
                aria-hidden="true"
              />
              <span>{swatch.label}</span>
            </li>
          ))}
        </ul>
      )}
      <span className={styles.lensLegendUnit}>{spec.unit}</span>
    </div>
  );
}

export default LensLegendStrip;
