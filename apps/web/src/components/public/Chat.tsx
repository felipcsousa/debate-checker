"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { NICK_MAX, TEXT_MAX, cleanNick, cleanText, nickValid, useChat, type ChatMessage } from "@/lib/useChat";
import { formatPix, type PixMessage } from "@/lib/pix";
import { useActivePix, usePixTiming } from "@/lib/useActivePix";
import { PixSupportButton } from "./PixSupport";

const NICK_KEY = "dc-chat-nick";
/** Intervalo mínimo entre mensagens (o servidor aceita 1 a cada 3 s). */
const COOLDOWN_S = 3;
const NOTICE_MS = 5_000;
/** Distância do fim (px) que ainda conta como "no fim" para o auto-scroll. */
const BOTTOM_SLACK = 40;
/** Apoios em destaque na faixa acima da lista; o resto (ou o que não couber) vira "+N". */
const PINS_MAX = 3;
/** A faixa ocupa no máximo esta fração do corpo do chat e deixa ao menos LIST_MIN px para a lista. */
const PINS_SHARE = 0.4;
const LIST_MIN = 120;
/** Piso da lista quando só o Pix mais recente cabe: ao menos uma linha de mensagem. */
const LIST_FLOOR = 40;
/** padding-bottom de .pv-chat-pins (crowd.css). */
const PINS_PAD_B = 6;

const hhmm = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" });

function IconSend({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M5 12h13M13 6l6 6-6 6" />
    </svg>
  );
}
function IconDown({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M12 5v14M6 13l6 6 6-6" />
    </svg>
  );
}

function Message({
  m,
  mine,
  live,
  hot,
  canModerate,
  onRemove,
}: {
  m: ChatMessage;
  mine: boolean;
  live: boolean;
  /** Pix ainda em destaque: o tingido forte decai até o leve de sempre. */
  hot: boolean;
  canModerate: boolean;
  onRemove: (m: ChatMessage) => void;
}) {
  const at = new Date(m.at);
  // Congelado na montagem: só quem chega depois da primeira carga entra com animação.
  const [fresh] = useState(live);
  // refeito quando volta a esquentar (painel reaberto): a animação recomeça do ponto certo
  const timing = usePixTiming(m, hot);
  return (
    <li className={`pv-chat-msg${mine ? " is-mine" : ""}${m.pix ? " is-pix" : ""}${hot ? " is-hot" : ""}${fresh ? " is-new" : ""}`} style={hot ? timing : undefined}>
      <time className="pv-chat-time pv-num" dateTime={at.toISOString()}>
        {hhmm.format(at)}
      </time>
      <b className="pv-chat-nick">{m.nick}</b>
      {mine && <span className="sr-only"> (você)</span>}
      {m.pix && (
        <span className="pv-chat-pix">
          <span className="sr-only"> apoiou via Pix com </span>
          {formatPix(m.pix)}
        </span>
      )}
      {m.text && (
        <>
          <span className="sr-only">: </span>
          <span className="pv-chat-text">{m.text}</span>
        </>
      )}
      {canModerate && (
        <button type="button" className="pv-chat-del" onClick={() => onRemove(m)} aria-label={`Apagar mensagem de ${m.nick}`} title="Apagar (editor)">
          apagar
        </button>
      )}
    </li>
  );
}

/** Um apoio na faixa: selo, apelido, texto em até 2 linhas e a barra do tempo que resta. */
function PixPin({ m, cut }: { m: PixMessage; cut: boolean }) {
  // montado só com o painel visível: o tempo decorrido é medido uma vez e a animação segue sozinha
  const timing = usePixTiming(m, 0);
  return (
    <li className={`pv-chat-pin${cut ? " is-cut" : ""}`} style={timing} aria-hidden={cut || undefined}>
      <span className="pv-chat-pin-head">
        <span className="pv-chat-pix">{formatPix(m.pix)}</span>
        <b className="pv-chat-nick">{m.nick}</b>
        <span className="sr-only"> apoiou via Pix</span>
      </span>
      {m.text && (
        <>
          <span className="sr-only">: </span>
          <span className="pv-chat-pin-text">{m.text}</span>
        </>
      )}
      <i className="pv-pix-bar" aria-hidden="true" />
    </li>
  );
}

/**
 * Faixa de apoios: mostra só os cartões que cabem inteiros no orçamento de altura (40% do corpo
 * do chat, deixando 120px para a lista; o mais recente entra mesmo assim se sobrar uma linha) e conta o resto no "+N". Os cortados continuam no fluxo
 * (recortados e invisíveis) para poderem ser medidos de novo quando o corpo crescer.
 */
function PixPins({ pins }: { pins: PixMessage[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const olRef = useRef<HTMLOListElement>(null);
  const [cut, setCut] = useState<{ fit: number; h: number } | null>(null);
  const shown = pins.slice(0, PINS_MAX);

  const measure = useCallback(() => {
    const el = ref.current;
    const ol = olRef.current;
    const body = el?.parentElement;
    if (!el || !ol || !body) return;
    const bodyH = body.clientHeight;
    const budget = Math.min(bodyH * PINS_SHARE, bodyH - LIST_MIN);
    // offsets relativos à faixa (position: relative); sem cartão que caiba, fica só o título
    const head = ol.offsetTop + PINS_PAD_B;
    let fit = 0;
    let h = head <= budget ? head : 0;
    for (const li of Array.from(ol.children) as HTMLElement[]) {
      const bottom = li.offsetTop + li.offsetHeight + PINS_PAD_B;
      // o Pix mais recente sempre aparece, desde que sobre uma linha de chat embaixo
      if (bottom > budget && !(fit === 0 && bottom <= bodyH - LIST_FLOOR)) break;
      fit++;
      h = bottom;
    }
    setCut((c) => (c && c.fit === fit && c.h === h ? c : { fit, h }));
  }, []);

  useLayoutEffect(measure, [measure, pins]);
  useEffect(() => {
    const body = ref.current?.parentElement;
    if (!body || !olRef.current || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(body);
    ro.observe(olRef.current);
    return () => ro.disconnect();
  }, [measure]);

  const fit = Math.min(cut?.fit ?? shown.length, shown.length);
  const extra = pins.length - fit;
  return (
    <div ref={ref} className={`pv-chat-pins${cut?.h === 0 ? " is-shut" : ""}`} style={cut ? { height: cut.h } : undefined}>
      <div className="pv-chat-pins-h" aria-hidden="true">
        <span>Apoios via Pix</span>
        {extra > 0 && <span className="pv-num">+{extra === 1 ? "1 apoio" : `${extra} apoios`}</span>}
      </div>
      <ol ref={olRef} className="pv-chat-pins-list" aria-label="Apoios via Pix">
        {shown.map((m, i) => (
          <PixPin key={m.id} m={m} cut={i >= fit} />
        ))}
      </ol>
      {extra > 0 && <p className="sr-only">e mais {extra === 1 ? "1 apoio" : `${extra} apoios`} via Pix em destaque</p>}
    </div>
  );
}

/**
 * Mini chat ao vivo: lista com auto-scroll só quando o leitor está no fim, apelido salvo
 * neste navegador e composição com contador. Só leitura com o debate encerrado.
 */
export function ChatBlock({ slug, readOnly, active }: { slug: string; readOnly: boolean; active: boolean }) {
  const chat = useChat(slug, active);
  const { messages, mineIds } = chat;
  // só com o painel visível: some ao ocultar e volta remontado, com o tempo decorrido certo
  const pins = useActivePix(messages, active);
  const hotIds = useMemo(() => new Set(pins.map((m) => m.id)), [pins]);
  const closed = readOnly || chat.open === false;
  const uid = useId();

  const [nick, setNick] = useState("");
  const [nickDraft, setNickDraft] = useState("");
  const [editingNick, setEditingNick] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [notice, setNotice] = useState<{ text: string; tone: "warn" | "info" } | null>(null);
  const [unseen, setUnseen] = useState(0);
  const [announce, setAnnounce] = useState("");
  // Primeira carga já veio: daqui em diante as mensagens novas entram animadas.
  const [live, setLive] = useState(false);

  const listRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLInputElement>(null);
  const nickRef = useRef<HTMLInputElement>(null);
  const atBottom = useRef(true);
  const forceBottom = useRef(false);
  const seenIds = useRef<Set<number>>(new Set());
  const focusInside = useRef(false);
  const pendingAnnounce = useRef(0);

  useEffect(() => {
    try {
      const saved = cleanNick(localStorage.getItem(NICK_KEY) ?? "");
      if (nickValid(saved)) setNick(saved);
    } catch {
      /* sem armazenamento */
    }
  }, []);

  useEffect(() => {
    if (chat.status !== "loading") setLive(true);
  }, [chat.status]);

  // Contagem regressiva do intervalo entre mensagens (ou do 429).
  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(t);
  }, [notice]);

  const scrollToEnd = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    atBottom.current = true;
    setUnseen(0);
  }, []);

  // Mensagens novas: desce junto só se o leitor já estava no fim; senão conta para a pílula.
  useLayoutEffect(() => {
    const seen = seenIds.current;
    // Novas = ids nunca vistos (ids menores podem chegar depois do próprio POST).
    const fresh = messages.filter((m) => !seen.has(m.id));
    if (!fresh.length) return;
    const first = seen.size === 0;
    for (const m of fresh) seen.add(m.id);
    const added = fresh.reduce((n, m) => (mineIds.has(m.id) ? n : n + 1), 0);
    if (first || atBottom.current || forceBottom.current) {
      forceBottom.current = false;
      scrollToEnd();
    } else if (added > 0) {
      setUnseen((u) => u + added);
    }
    if (!first && added > 0 && focusInside.current) pendingAnnounce.current += added;
  }, [messages, mineIds, scrollToEnd]);

  // A lista encolhe (aviso, teclado do celular, troca de apelido): quem estava no fim continua no fim.
  useEffect(() => {
    const el = listRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (atBottom.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Painel volta a aparecer (display: none apaga a rolagem): retoma no fim.
  useLayoutEffect(() => {
    if (active) scrollToEnd();
  }, [active, scrollToEnd]);

  // Leitor de tela: só avisa quantas chegaram, no máximo a cada 8 s, e só com o foco no chat.
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => {
      const n = pendingAnnounce.current;
      if (n > 0 && focusInside.current) setAnnounce(n === 1 ? "1 nova mensagem no chat" : `${n} novas mensagens no chat`);
      pendingAnnounce.current = 0;
    }, 8000);
    return () => clearInterval(t);
  }, [active]);

  const onScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < BOTTOM_SLACK;
    if (atBottom.current) setUnseen(0);
  }, []);

  const saveNick = (e: FormEvent) => {
    e.preventDefault();
    const n = cleanNick(nickDraft);
    if (!nickValid(n)) {
      setNotice({ text: `Apelido: de 2 a ${NICK_MAX} caracteres, só letras, números, espaço, _ - e ponto.`, tone: "warn" });
      nickRef.current?.focus();
      return;
    }
    setNick(n);
    setEditingNick(false);
    setNotice(null);
    try {
      localStorage.setItem(NICK_KEY, n);
    } catch {
      /* sem armazenamento: vale só nesta visita */
    }
    requestAnimationFrame(() => textRef.current?.focus());
  };

  const startNickEdit = () => {
    setNickDraft(nick);
    setEditingNick(true);
    requestAnimationFrame(() => nickRef.current?.focus());
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const t = cleanText(text);
    if (!t || sending || cooldown > 0 || closed) return;
    setSending(true);
    forceBottom.current = true;
    const r = await chat.send(nick, t);
    setSending(false);
    if (r.ok) {
      setText("");
      setNotice(null);
      setCooldown(COOLDOWN_S);
      textRef.current?.focus();
      return;
    }
    forceBottom.current = false;
    setNotice({ text: r.error, tone: r.reason === "rate" ? "info" : "warn" });
    if (r.reason === "rate") setCooldown(r.retryAfterS ?? COOLDOWN_S);
    if (r.reason === "nick") {
      setNickDraft(nick);
      setEditingNick(true);
      requestAnimationFrame(() => nickRef.current?.focus());
    }
  };

  const onRemove = useCallback(
    async (m: ChatMessage) => {
      const what = [m.pix ? `Pix de ${formatPix(m.pix)}` : "", m.text ? `“${m.text}”` : ""].filter(Boolean).join(" · ");
      if (!window.confirm(`Apagar a mensagem de ${m.nick}?\n\n${what}`)) return;
      const ok = await chat.remove(m.id);
      if (!ok) setNotice({ text: "Não deu para apagar a mensagem.", tone: "warn" });
    },
    [chat],
  );

  const left = TEXT_MAX - text.length;
  const needsNick = !nick || editingNick;
  const unavailable = chat.status === "unavailable" && messages.length === 0;

  return (
    <section
      className="pv-chat"
      aria-labelledby={`${uid}-h`}
      onFocus={() => (focusInside.current = true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) focusInside.current = false;
      }}
    >
      <div className="pv-crowd-sub">
        <h3 id={`${uid}-h`} className="pv-crowd-h">
          Chat
        </h3>
        {!unavailable && <span className="pv-crowd-meta">{closed ? "encerrado · só leitura" : "ao vivo · seja gentil"}</span>}
        {!closed && !unavailable && <PixSupportButton />}
      </div>

      <div className="pv-chat-body">
        {/* entra/sai acima da lista: o ResizeObserver dela mantém no fim quem está no fim */}
        {active && pins.length > 0 && <PixPins pins={pins} />}
        <div
          ref={listRef}
          className="pv-chat-list"
          role="log"
          aria-live="off"
          aria-label="Mensagens do chat"
          tabIndex={0}
          onScroll={onScroll}
        >
          {unavailable ? (
            <p className="pv-chat-empty">Chat indisponível no momento.</p>
          ) : chat.status === "loading" && messages.length === 0 ? (
            <div className="pv-chat-skel" aria-busy="true">
              <span className="sr-only">Carregando o chat…</span>
              <i aria-hidden="true" />
              <i aria-hidden="true" />
              <i aria-hidden="true" />
            </div>
          ) : messages.length === 0 ? (
            <p className="pv-chat-empty">{closed ? "Ninguém escreveu neste debate." : "Ninguém escreveu ainda. O que você está achando do debate?"}</p>
          ) : (
            <ol className="pv-chat-msgs">
              {messages.map((m) => (
                <Message key={m.id} m={m} mine={mineIds.has(m.id)} live={live} hot={hotIds.has(m.id)} canModerate={chat.canModerate} onRemove={onRemove} />
              ))}
            </ol>
          )}
        </div>
        {unseen > 0 && (
          <button type="button" className="pv-chat-more" onClick={scrollToEnd}>
            <IconDown />
            {unseen === 1 ? "1 nova mensagem" : `${unseen > 99 ? "99+" : unseen} novas mensagens`}
          </button>
        )}
      </div>

      <p className="sr-only" role="status">
        {announce}
      </p>

      {closed ? (
        <p className="pv-chat-closed">O debate acabou: o chat fica só para leitura.</p>
      ) : unavailable ? null : needsNick ? (
        <form className="pv-chat-form" onSubmit={saveNick}>
          {/* mesma linha de apoio do formulário de mensagem: a altura não pula ao entrar */}
          <div className="pv-chat-as">
            <span>{editingNick && nick ? "Trocar apelido" : "Para escrever, escolha um apelido"}</span>
          </div>
          <label className="sr-only" htmlFor={`${uid}-nick`}>
            Seu apelido no chat
          </label>
          <div className="pv-chat-row">
            <input
              ref={nickRef}
              id={`${uid}-nick`}
              className="pv-chat-input"
              value={nickDraft}
              onChange={(e) => setNickDraft(e.target.value)}
              placeholder="Escolha um apelido"
              maxLength={NICK_MAX}
              autoComplete="nickname"
              enterKeyHint="go"
              spellCheck={false}
            />
            <button type="submit" className="pv-chat-send is-text" disabled={cleanNick(nickDraft).length < 2}>
              {editingNick && nick ? "Salvar" : "Entrar"}
            </button>
            {editingNick && nick && (
              <button type="button" className="pv-chat-link" onClick={() => setEditingNick(false)}>
                cancelar
              </button>
            )}
          </div>
        </form>
      ) : (
        <form className="pv-chat-form" onSubmit={submit}>
          <div className="pv-chat-as">
            <span>
              como <b>{nick}</b>
            </span>
            <button type="button" className="pv-chat-link" onClick={startNickEdit} aria-label={`Trocar apelido (${nick})`}>
              trocar
            </button>
            <span className={`pv-chat-count pv-num ${left <= 20 ? "is-low" : ""}`} aria-hidden={left > 40 ? "true" : undefined}>
              {left <= 40 ? `${left}` : `${text.length}/${TEXT_MAX}`}
            </span>
          </div>
          <label className="sr-only" htmlFor={`${uid}-text`}>
            Mensagem para o chat
          </label>
          <div className="pv-chat-row">
            <input
              ref={textRef}
              id={`${uid}-text`}
              className="pv-chat-input"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Escreva uma mensagem"
              maxLength={TEXT_MAX}
              autoComplete="off"
              enterKeyHint="send"
              aria-describedby={`${uid}-rules`}
            />
            <button
              type="submit"
              className="pv-chat-send"
              disabled={sending || cooldown > 0 || cleanText(text) === ""}
              aria-label={cooldown > 0 ? `Aguarde ${cooldown} segundos` : "Enviar mensagem"}
              title={cooldown > 0 ? `Aguarde ${cooldown} s` : "Enviar"}
            >
              {cooldown > 0 ? <span className="pv-num">{cooldown}</span> : <IconSend />}
            </button>
          </div>
          <p id={`${uid}-rules`} className="sr-only">
            Até {TEXT_MAX} caracteres. Palavrões e links são bloqueados.
          </p>
        </form>
      )}

      <p className={`pv-crowd-notice ${notice?.tone === "info" ? "is-info" : ""}`} role="status" aria-live="polite">
        {notice?.text}
      </p>
    </section>
  );
}
