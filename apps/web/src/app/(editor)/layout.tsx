import type { ReactNode } from "react";
import "@/styles/editor.css";

/** Painel do editor: só aqui entra a folha de estilo do editor (não vaza para as páginas públicas). */
export default function EditorLayout({ children }: { children: ReactNode }) {
  return children;
}
