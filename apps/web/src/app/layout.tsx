import type { Metadata, Viewport } from "next";
import Script from "next/script";
import type { ReactNode } from "react";
import { THEME_BOOT_SCRIPT, THEME_COLOR } from "@/lib/theme";

// Contrato de direção do site público (texto do <template id="direction-contract">, 1º filho do body).
const DIRECTION_CONTRACT = `THESIS: O debate como uma noite de apuração: o placar e o que acontece agora mandam na tela; recusa o portal de notícias de cards em fundo creme.
OWN-WORLD: painel noturno grafite neutro, módulos em filete de 1px empacotados sem respiro de SaaS, números tabulares pesados em Libre Franklin, falas em Source Serif 4; cor só para candidatos e vereditos; um único sinal de ao vivo.
STORY: o eleitor vê quem vai melhor e por quê, confere a fonte de cada veredito e entende como a nota é feita.
FIRST VIEWPORT: o painel do debate em destaque (ao vivo, próximo ou último resultado) ocupa a dobra, como o telão da apuração.
SIGNATURE: trilho de blocos proporcional à duração e tempo de fala contabilizado à direita.`;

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

// Tema escuro por padrão (não segue o sistema); o claro é escolha explícita do visitante,
// aplicada antes da primeira pintura pelo script abaixo (sem piscar o tema errado).
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  colorScheme: "dark",
  themeColor: THEME_COLOR.dark,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-BR" data-theme="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body>
        {/* <template> não renderiza nada e sobrevive ao build (um comentário JSX seria removido). */}
        <template id="direction-contract" dangerouslySetInnerHTML={{ __html: DIRECTION_CONTRACT }} />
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
