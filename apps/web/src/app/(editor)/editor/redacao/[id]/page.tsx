import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Desk } from "@/components/backoffice/Desk";
import "@/styles/backoffice.css";
import "@/styles/backoffice-desk.css";

export const metadata: Metadata = { title: "Mesa de checagem", robots: { index: false, follow: false } };

export default async function DeskPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^\d{1,9}$/.test(id)) notFound();
  return <Desk id={Number(id)} />;
}
