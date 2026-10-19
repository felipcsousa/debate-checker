import type { Metadata } from "next";
import { Equipe } from "@/components/backoffice/Equipe";
import "@/styles/backoffice.css";

export const metadata: Metadata = { title: "Equipe", robots: { index: false, follow: false } };

export default function EquipePage() {
  return <Equipe />;
}
