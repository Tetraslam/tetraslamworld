import { PageHeader } from "@/components/page-header";
import styles from "./alchemy.module.css";

export default function Loading() {
  return (
    <div className={`${styles.alchemyPage} alchemyPage`} aria-busy="true">
      <output className="sr-only">loading alchemy…</output>
      <PageHeader title="alchemy" />
      <div className={styles.loadingShell} aria-hidden="true">
        <div className={styles.loadingBar} />
        <div className={styles.loadingVessel} />
        <div className={styles.loadingBench}>
          <div className={styles.loadingBar} style={{ width: "38%" }} />
          <div className={styles.loadingBar} style={{ width: "62%" }} />
          <div className={styles.loadingBar} style={{ width: "84%" }} />
        </div>
      </div>
    </div>
  );
}
