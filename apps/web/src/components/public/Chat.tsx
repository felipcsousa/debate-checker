"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { NICK_MAX, TEXT_MAX, cleanNick, cleanText, nickValid, useChat, type ChatMessage } from "@/lib/useChat";

const NICK_KEY = "dc-chat-nick";
/** Intervalo mínimo entre mensagens (o servidor aceita 1 a cada 3 s). */
const COOLDOWN_S = 3;
const NOTICE_MS = 5_000;
/** Distância do fim (px) que ainda conta como "no fim" para o auto-scroll. */
const BOTTOM_SLACK = 40;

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

function Message({ m, mine, live, canModerate, onRemove }: { m: ChatMessage; mine: boolean; live: boolean; canModerate: boolean; onRemove: (m: ChatMessage) => void }) {
  const at = new Date(m.at);
  // Congelado na montagem: só quem chega depois da primeira carga entra com animação.
  const [fresh] = useState(live);
  return (
    <li className={`pv-chat-msg${mine ? " is-mine" : ""}${fresh ? " is-new" : ""}`}>
      <time className="pv-chat-time pv-num" dateTime={at.toISOString()}>
        {hhmm.format(at)}
      </time>
      <b className="pv-chat-nick">{m.nick}</b>
      {mine && <span className="sr-only"> (você)</span>}
      <span className="sr-only">: </span>
      <span className="pv-chat-text">{m.text}</span>
      {canModerate && (
        <button type="button" className="pv-chat-del" onClick={() => onRemove(m)} aria-label={`Apagar mensagem de ${m.nick}`} title="Apagar (editor)">
          apagar
        </button>
      )}
    </li>
  );
}

/**
 * Mini chat ao vivo: lista com auto-scroll só quando o leitor está no fim, apelido salvo
 * neste navegador e composição com contador. Só leitura com o debate encerrado.
 */
export function ChatBlock({ slug, readOnly, active }: { slug: string; readOnly: boolean; active: boolean }) {
  const chat = useChat(slug, active);
  const { messages, mineIds } = chat;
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
      if (!window.confirm(`Apagar a mensagem de ${m.nick}?\n\n“${m.text}”`)) return;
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
      </div>

      <div className="pv-chat-body">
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
                <Message key={m.id} m={m} mine={mineIds.has(m.id)} live={live} canModerate={chat.canModerate} onRemove={onRemove} />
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
