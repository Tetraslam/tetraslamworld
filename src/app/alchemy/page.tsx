import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import styles from "./alchemy.module.css";
import { AlchemyStudio } from "./alchemy-client";

export const metadata: Metadata = {
  title: "alchemy",
  description:
    "a live multi-physics webassembly laboratory: pour 120 materials, strike arcs, split light, and read the fields through 6 lenses and 12 scenes.",
  alternates: { canonical: "/alchemy" },
};

export default function AlchemyPage() {
  return (
    <div className={`${styles.alchemyPage} alchemyPage`}>
      <PageHeader title="alchemy" />
      <AlchemyStudio />
    </div>
  );
}
