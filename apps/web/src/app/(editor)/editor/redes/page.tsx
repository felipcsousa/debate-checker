import type { Metadata } from "next";
import { Redes } from "@/components/backoffice/Redes";
import "@/styles/backoffice.css";

export const metadata: Metadata = { title: "Redes e coleta", robots: { index: false, follow: false } };

export default function RedesPage() {
  return <Redes />;
}
