"use client";

import {
  formatLightRgb,
  formatMass,
  formatPressureKpa,
  formatTempPair,
  formatVoltage,
  type InspectReading,
} from "@/lib/alchemy/format";
import { getMaterial } from "@/lib/alchemy/materials";
import styles from "../alchemy.module.css";

export interface MicroscopeProbeProps {
  reading: InspectReading | null;
  fps: number;
  tick: number;
  activeChunks: number;
  activeCells: number;
  checksumHex: string;
}

const DEFAULT_AMBIENT_DK = 2950;
const EMPTY_CHECKSUM = "0000000000000000";
const LIGHT_CHANNEL_MAX = 4095;

/** Inspect light channels are 12-bit (0..4095); formatLightRgb expects them raw. */
function lightChannel(value: number): number {
  return Math.max(
    0,
    Math.min(LIGHT_CHANNEL_MAX, Math.round(Number.isFinite(value) ? value : 0)),
  );
}

/** CSS swatch needs 8-bit channels (0..255), scaled down from the 12-bit value. */
function lightByte(channel: number): number {
  return Math.round((channel * 255) / LIGHT_CHANNEL_MAX);
}

/** Space-padded tabular counter; catalog-style codes stay zero-padded. */
function padCount(value: number, width: number): string {
  const safe = Number.isFinite(value) ? Math.round(value) : 0;
  return String(Math.max(0, safe)).padStart(width, " ");
}

export function MicroscopeProbe({
  reading,
  fps,
  tick,
  activeChunks,
  activeCells,
  checksumHex,
}: MicroscopeProbeProps) {
  const valid = reading?.valid === true;
  const live = valid && reading ? reading : null;
  const mat = getMaterial(live ? live.mat : 0);
  const isAir = mat.id === 0;

  const tempDk = live ? live.tempDk : DEFAULT_AMBIENT_DK;
  const pressureRaw = live ? live.pressure : 0;
  const chargeSigned = live ? live.charge : 0;
  const mass = live ? live.mass : 0;
  const lr = lightChannel(live ? live.lightR : 0);
  const lg = lightChannel(live ? live.lightG : 0);
  const lb = lightChannel(live ? live.lightB : 0);
  const lrByte = lightByte(lr);
  const lgByte = lightByte(lg);
  const lbByte = lightByte(lb);

  const symbol = mat.symbol.length > 0 ? mat.symbol : "AIR";
  const idLabel = `#${String(mat.id).padStart(3, "0")}`;
  const symbolDuplicatesName = symbol.toLowerCase() === mat.name.toLowerCase();
  const specimenText = symbolDuplicatesName
    ? `${idLabel} ${mat.name}`
    : `${idLabel} ${symbol} ${mat.name}`;
  const familyText = isAir ? "ambient" : mat.familyName;

  const tempText = formatTempPair(tempDk);
  const pressureText = formatPressureKpa(pressureRaw);
  const voltageText = formatVoltage(chargeSigned);
  const lightText = formatLightRgb(lr, lg, lb);
  const massText = formatMass(mass);

  const trimmedChecksum = checksumHex.trim();
  const fullChecksum = (
    trimmedChecksum.length > 0 ? trimmedChecksum : EMPTY_CHECKSUM
  )
    .slice(0, 16)
    .padEnd(16, "0");
  const checksumPrefix = fullChecksum.slice(0, 8);

  const chunksText = padCount(activeChunks, 3);
  const cellsText = padCount(activeCells, 6);
  const fpsText = padCount(fps, 3);
  const tickText = padCount(tick, 7);
  const telemetryText = `ch ${chunksText} · ${cellsText} cells · ${fpsText} fps · tick ${tickText} · chk ${checksumPrefix}`;

  return (
    // biome-ignore lint/a11y/useSemanticElements: probe is a fixed-width readout strip; fieldset chrome would fight the row layout
    <div
      className={styles.probe}
      role="group"
      aria-label="microscope probe"
      aria-live="off"
      data-valid={valid ? "true" : "false"}
    >
      <span className={styles.probeSpecimen}>
        <span
          className={styles.probeSwatch}
          style={{ background: mat.rgb }}
          aria-hidden="true"
        />
        <span>{specimenText}</span>
        <span className={styles.probeFamily}>{familyText}</span>
      </span>
      <span
        className={`${styles.probeCell} ${styles.probeTemp}`}
        title={tempText}
      >
        <span className={styles.probeLabel}>temp</span>
        <span className={styles.probeVal}>{tempText}</span>
      </span>
      <span
        className={`${styles.probeCell} ${styles.probePress}`}
        title={pressureText}
      >
        <span className={styles.probeLabel}>press</span>
        <span className={styles.probeVal}>{pressureText}</span>
      </span>
      <span
        className={`${styles.probeCell} ${styles.probeVolt}`}
        title={voltageText}
      >
        <span className={styles.probeLabel}>volt</span>
        <span className={styles.probeVal}>{voltageText}</span>
      </span>
      <span
        className={`${styles.probeCell} ${styles.probeLight}`}
        title={lightText}
      >
        <span className={styles.probeLabel}>light</span>
        <span
          className={styles.probeSwatch}
          style={{ background: `rgb(${lrByte} ${lgByte} ${lbByte})` }}
          aria-hidden="true"
        />
        <span className={styles.probeVal}>{lightText}</span>
      </span>
      <span
        className={`${styles.probeCell} ${styles.probeMass}`}
        title={massText}
      >
        <span className={styles.probeLabel}>mass</span>
        <span className={styles.probeVal}>{massText}</span>
      </span>
      <span
        className={`${styles.probeTelemetry} ${styles.probeVal}`}
        title={fullChecksum}
      >
        <span className={styles.probeVal}>{telemetryText}</span>
      </span>
    </div>
  );
}

export default MicroscopeProbe;
