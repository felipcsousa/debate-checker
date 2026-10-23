/** Contrato comum dos players de vídeo (YouTube, Globo, segunda tela): quem usa não precisa saber qual está ativo. */
export interface PlayerHandle {
  seekTo(seconds: number): void;
  /** null enquanto o player não está pronto. */
  getCurrentTime(): number | null;
  /** Em live, a ponta ao vivo em segundos desde o início da transmissão (0 até o vídeo carregar). */
  getDuration(): number | null;
  isLive(): boolean;
}
