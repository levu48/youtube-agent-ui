import type { Metadata } from "next";

import { NarrationView } from "@/views/narration-view";

export const metadata: Metadata = { title: "Narration" };

export default function Page() {
  return <NarrationView />;
}
