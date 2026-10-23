import type { ReactNode } from "react";
import "@/styles/editor.css";
import "@/styles/editor-shell.css";
import "@/styles/editor-home.css";

/** Painel do editor: só aqui entra a folha de estilo do editor (não vaza para as páginas públicas). */
export default function EditorLayout({ children }: { children: ReactNode }) {
  return children;
}
