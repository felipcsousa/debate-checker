import type { Metadata, Viewport } from "next";
import Script from "next/script";
import type { ReactNode } from "react";
import { THEME_BOOT_SCRIPT } from "@/lib/theme";

const GA_MEASUREMENT_ID = "G-D7HWB0QDER";
const GA_HOSTNAME = "www.debates.cc";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.PUBLIC_BASE_URL?.trim() || "https://www.debates.cc"),
  title: { default: "Checagem ao vivo de debates", template: "%s · Checagem ao vivo" },
  description:
    "Acompanhe debates presidenciais com transcrição, notas de qualidade das respostas e checagem de fatos geradas por inteligência artificial.",
  // Imagem: app/opengraph-image.tsx (cartão neutro); páginas de debate/checagem têm a sua.
  openGraph: { type: "website", siteName: "Checagem ao vivo", locale: "pt_BR" },
  twitter: { card: "summary_large_image" },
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
      <body>
        {children}
        {/* Google tag (gtag.js): só no domínio de produção, para dev local e o endereço antigo não sujarem o GA. */}
        <Script id="google-analytics" strategy="afterInteractive">
          {`if (location.hostname === '${GA_HOSTNAME}') {
window.dataLayer = window.dataLayer || [];
window.gtag = function gtag(){dataLayer.push(arguments);};
gtag('js', new Date());
gtag('config', '${GA_MEASUREMENT_ID}');
var s = document.createElement('script');
s.async = true;
s.src = 'https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}';
document.head.appendChild(s);
}`}
        </Script>
      </body>
    </html>
  );
}
