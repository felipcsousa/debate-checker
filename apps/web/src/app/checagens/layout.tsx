// Mesmo layout da home (fontes e folhas de estilo públicas). Como /d, fica fora do grupo (public) de
// propósito: dentro de um grupo de rotas o Next acrescenta um sufixo à rota da imagem OG
// (/checagens/<slug>/opengraph-image-<hash>), e os metadados e os links de compartilhamento apontam para o caminho fixo.
export { default } from "../(public)/layout";
