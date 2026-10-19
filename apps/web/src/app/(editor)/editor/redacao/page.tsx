import type { Metadata } from "next";
import { Queue } from "@/components/backoffice/Queue";
import "@/styles/backoffice.css";

export const metadata: Metadata = { title: "Redação", robots: { index: false, follow: false } };

export default function RedacaoPage() {
  return <Queue />;
}
