import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { THEME_BOOT_SCRIPT } from "@/lib/theme";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.PUBLIC_BASE_URL?.trim() || "https://web-0e6d74-debate.guaracloud.com"),
  title: { default: "Checagem ao vivo de debates", template: "%s · Checagem ao vivo" },
  description:
    "Acompanhe debates presidenciais com transcrição, notas de qualidade das respostas e checagem de fatos geradas por inteligência artificial.",
};

// Tema claro por padrão (não segue o sistema); o escuro é escolha explícita do visitante,
// aplicada antes da primeira pintura pelo script abaixo (sem piscar o tema errado).
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  colorScheme: "light",
  themeColor: "#f4f3ee",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-BR" data-theme="light" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
