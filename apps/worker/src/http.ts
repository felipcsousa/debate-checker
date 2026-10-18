// Conexões HTTP do fetch global. O Node 26 usa HTTP/2 com uma única conexão por origem: uma checagem
// lenta (busca web, 30–100 s) no openrouter.ai travava todas as outras chamadas (Jev, Haiku) até
// estourarem o timeout. Com HTTP/1.1 e várias conexões, cada requisição segue independente.
import { Agent, setGlobalDispatcher } from "undici";

setGlobalDispatcher(new Agent({ allowH2: false, connections: 64, keepAliveTimeout: 30_000 }));
