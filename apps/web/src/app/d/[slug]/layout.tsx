// Mesmo layout da home (fontes e folhas de estilo públicas). /d fica fora do grupo (public) de
// propósito: dentro de um grupo de rotas o Next acrescenta um sufixo às rotas de imagem OG
// (/d/<slug>/opengraph-image-<hash>), e os links de compartilhamento apontam para o caminho fixo.
export { default } from "../../(public)/layout";
