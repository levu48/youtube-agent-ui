import type { Metadata } from "next";

import { ProductionView } from "@/views/production-view";

export const metadata: Metadata = { title: "Production" };

export default function Page() {
  return <ProductionView />;
}
