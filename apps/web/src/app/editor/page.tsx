import type { Metadata } from "next";
import { EditorHome } from "@/components/EditorHome";

export const metadata: Metadata = { title: "Painel do editor", robots: { index: false, follow: false } };

export default function EditorPage() {
  return <EditorHome />;
}
