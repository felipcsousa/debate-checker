// Proteção contra SSRF: o worker busca URLs que vêm da redação (envio por link, mídia de posts). Antes de entregá-las ao
// yt-dlp ou a um fetch, a URL precisa ser http(s) e todo endereço do host precisa ser público.
// Limite conhecido: a checagem é anterior à conexão (um DNS que muda entre a checagem e o uso, ou um redirecionamento dentro
// do yt-dlp, não são cobertos). O ambiente de produção deve também restringir a saída de rede do processo.
import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

export type LookupFn = (hostname: string) => Promise<{ address: string; family?: number }[]>;

const defaultLookup: LookupFn = (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

const blocked = new BlockList();
// IPv4
for (const [net, bits] of [
  ["0.0.0.0", 8], // "esta rede" e 0.0.0.0
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local (inclui os metadados de nuvem)
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15], // testes de desempenho
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reservado e broadcast
] as const) blocked.addSubnet(net, bits, "ipv4");
// IPv6
for (const [net, bits] of [
  ["::", 128], // não especificado
  ["::1", 128], // loopback
  ["64:ff9b::", 96], // NAT64
  ["fc00::", 7], // ULA
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
] as const) blocked.addSubnet(net, bits, "ipv6");

/** O endereço (IPv4 ou IPv6 literal) é público? Loopback, privado, link-local, ULA, CGNAT e 0.0.0.0 não são. */
export function isPublicAddress(ip: string): boolean {
  const bare = ip.replace(/^\[|\]$/g, "").split("%")[0]!;
  const family = isIP(bare);
  if (!family) return false;
  return !blocked.check(bare, family === 4 ? "ipv4" : "ipv6");
}

/** Só aceita http(s) cujo host resolve apenas para endereços públicos. Lança com a razão; devolve a URL interpretada. */
export async function assertPublicUrl(url: string, lookup: LookupFn = defaultLookup): Promise<URL> {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`URL inválida: ${url.slice(0, 80)}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error(`Só links http(s) são aceitos (recebi ${u.protocol})`);
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (!host) throw new Error(`URL sem host: ${url.slice(0, 80)}`);
  const addrs = isIP(host) ? [{ address: host }] : await lookup(host);
  if (!addrs.length) throw new Error(`Não consegui resolver o host ${host}`);
  for (const a of addrs) {
    if (!isPublicAddress(a.address)) throw new Error(`Endereço não público recusado (${host} → ${a.address})`);
  }
  return u;
}
