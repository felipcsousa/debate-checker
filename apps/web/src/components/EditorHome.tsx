"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Candidate, Debate } from "@debate/shared";
import { parseGloboId } from "@/lib/validate";
import { EditorGate, type EditorApi } from "./EditorAuth";
import { StatusBadge } from "./Shared";
import { EditorShell, ADMIN_USER } from "./EditorShell";
import { slugify } from "@/lib/format";

export function EditorHome() {
  return <EditorGate>{(api, logout) => <HomeInner api={api} logout={logout} />}</EditorGate>;
}

const DEFAULT_COLORS = ["#2b6cb0", "#7b3fa0", "#2f7d6d"];

function fmtDate(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

function DebateRow({ d }: { d: Debate }) {
  const when = fmtDate(d.starts_at);
  return (
    <li className="eh-row">
      <div className="eh-row-main">
        <div className="eh-row-top">
          <Link href={`/editor/${d.slug}`} className="eh-row-title">
            {d.title}
          </Link>
          <StatusBadge status={d.status} />
        </div>
        <p className="eh-row-sub">
          <span className="eh-slug">{d.slug}</span>
          {when && <span className="eh-when">Início previsto: {when}</span>}
        </p>
      </div>
      <span className="eh-row-actions">
        <Link href={`/editor/${d.slug}`} className="btn small primary">
          Abrir painel
        </Link>
        <Link href={`/d/${d.slug}`} className="btn small">
          Página pública ↗
        </Link>
      </span>
    </li>
  );
}

function HomeInner({ api, logout }: { api: EditorApi; logout: () => void }) {
  const [debates, setDebates] = useState<Debate[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [created, setCreated] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await api<{ debates: Debate[] }>("/api/debates");
    if (r.ok) {
      setDebates(r.data.debates);
      if (r.data.debates.length === 0) setShowForm(true); // lista vazia: já abre o formulário
    } else setError(r.data.error ?? "Erro ao carregar.");
  }, [api]);
  useEffect(() => void load(), []);

  const live = useMemo(() => (debates ?? []).filter((d) => d.status === "live"), [debates]);
  const others = useMemo(() => (debates ?? []).filter((d) => d.status !== "live"), [debates]);

  return (
    <EditorShell
      user={ADMIN_USER}
      onLogout={logout}
      title="Debates"
      meta={debates ? <span className="muted">{debates.length} {debates.length === 1 ? "debate" : "debates"}</span> : undefined}
      actions={
        <button className="btn primary" aria-expanded={showForm} onClick={() => {
            setCreated(null);
            setShowForm((v) => !v);
          }}>
          + Novo debate
        </button>
      }
    >
      {created && (
        <p className="form-ok" role="status">
          Debate criado. <Link href={`/editor/${created}`}>Abrir painel</Link>
        </p>
      )}

      {showForm && (
        <CreateForm
          api={api}
          onCancel={() => setShowForm(false)}
          onCreated={(slug) => {
            setShowForm(false);
            setCreated(slug);
            load();
          }}
        />
      )}

      {error && <p className="form-error">{error}</p>}
      {debates === null && !error && <p className="muted">Carregando…</p>}
      {debates && debates.length === 0 && !showForm && <p className="empty">Nenhum debate ainda.</p>}

      {live.length > 0 && (
        <section className="eh-section">
          <h2 className="eh-kicker eh-kicker-live">Ao vivo agora</h2>
          <ul className="eh-list">
            {live.map((d) => (
              <DebateRow key={d.slug} d={d} />
            ))}
          </ul>
        </section>
      )}
      {others.length > 0 && (
        <section className="eh-section">
          <h2 className="eh-kicker">{live.length > 0 ? "Outros debates" : "Todos os debates"}</h2>
          <ul className="eh-list">
            {others.map((d) => (
              <DebateRow key={d.slug} d={d} />
            ))}
          </ul>
        </section>
      )}
    </EditorShell>
  );
}

function CreateForm({ api, onCreated, onCancel }: { api: EditorApi; onCreated: (slug: string) => void; onCancel: () => void }) {
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [title, setTitle] = useState("");
  const [youtube, setYoutube] = useState("");
  const [globo, setGlobo] = useState("");
  const [source, setSource] = useState("");
  const [start, setStart] = useState("0");
  const [cands, setCands] = useState<Candidate[]>([
    { id: "", name: "", color: DEFAULT_COLORS[0] },
    { id: "", name: "", color: DEFAULT_COLORS[1] },
  ]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const setCand = (i: number, patch: Partial<Candidate>) =>
    setCands((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const candidates = cands.filter((c) => c.name.trim()).map((c) => ({ ...c, id: c.id || slugify(c.name) }));
    // Sem fonte informada, o link do YouTube serve de fonte; na falta dele, o do vídeo da Globo.
    const globoId = globo.trim() ? parseGloboId(globo) : null;
    const defaultSource = youtube.startsWith("http") ? youtube : globoId ? `https://globoplay.globo.com/v/${globoId}/` : "";
    const r = await api("/api/debates", {
      method: "POST",
      body: {
        slug,
        title,
        youtube_id: youtube,
        globo_id: globo,
        source_url: source || defaultSource,
        source_start_s: Number(start) || 0,
        candidates,
      },
    });
    setBusy(false);
    if (!r.ok) return setError(r.data.error ?? "Erro ao criar.");
    onCreated(slug);
  }

  return (
    <section className="eh-box" aria-label="Novo debate">
      <h2 className="eh-box-title">Novo debate</h2>
      <form onSubmit={submit} className="form">
        <fieldset className="eh-group">
          <legend>Debate</legend>
          <div className="eh-grid">
            <label className="field">
              <span>Título</span>
              <input
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  if (!slugTouched) setSlug(slugify(e.target.value));
                }}
                required
                maxLength={200}
                autoFocus
              />
            </label>
            <label className="field">
              <span>Endereço (slug)</span>
              <input
                value={slug}
                onChange={(e) => {
                  setSlug(e.target.value);
                  setSlugTouched(true);
                }}
                pattern="[a-z0-9][a-z0-9-]*"
                required
              />
              <small>Aparece na URL: /d/{slug || "meu-debate"}</small>
            </label>
          </div>
        </fieldset>

        <fieldset className="eh-group">
          <legend>Vídeo</legend>
          <div className="eh-grid">
            <label className="field">
              <span>Vídeo do YouTube (URL ou ID)</span>
              <input value={youtube} onChange={(e) => setYoutube(e.target.value)} placeholder="https://www.youtube.com/watch?v=…" />
            </label>
            <label className="field">
              <span>Vídeo da Globo (ID ou URL)</span>
              <input value={globo} onChange={(e) => setGlobo(e.target.value)} placeholder="11072254 ou https://globoplay.globo.com/v/11072254/" />
            </label>
          </div>
        </fieldset>

        <fieldset className="eh-group">
          <legend>Candidatos (até 3)</legend>
          {cands.map((c, i) => (
            <div key={i} className="cand-block">
              <div className="cand-row">
                <input
                  aria-label={`Nome do candidato ${i + 1}`}
                  placeholder="Nome"
                  value={c.name}
                  onChange={(e) => setCand(i, { name: e.target.value })}
                  required={i < 2}
                />
                <input
                  aria-label={`ID do candidato ${i + 1}`}
                  placeholder="id (ex.: lula)"
                  value={c.id || slugify(c.name)}
                  onChange={(e) => setCand(i, { id: e.target.value })}
                />
                <input
                  type="color"
                  aria-label={`Cor do candidato ${i + 1}`}
                  value={c.color}
                  onChange={(e) => setCand(i, { color: e.target.value })}
                />
              </div>
              <div className="cand-row cand-extra">
                <input
                  aria-label={`Partido/número do candidato ${i + 1} (opcional)`}
                  placeholder="Partido/número (opcional, ex.: PT 13)"
                  maxLength={20}
                  value={c.party ?? ""}
                  onChange={(e) => setCand(i, { party: e.target.value })}
                />
                <input
                  type="url"
                  aria-label={`URL da foto do candidato ${i + 1} (opcional)`}
                  placeholder="URL da foto (opcional, https://…)"
                  pattern="https://.*"
                  title="O endereço deve começar com https://"
                  value={c.photo_url ?? ""}
                  onChange={(e) => setCand(i, { photo_url: e.target.value })}
                />
              </div>
            </div>
          ))}
          {cands.length < 3 && (
            <button
              type="button"
              className="btn small"
              onClick={() => setCands((cs) => [...cs, { id: "", name: "", color: DEFAULT_COLORS[cs.length] }])}
            >
              + Adicionar candidato
            </button>
          )}
        </fieldset>

        <details className="eh-advanced">
          <summary>Avançado</summary>
          <div className="eh-advanced-body">
            <label className="field">
              <span>Fonte do áudio para o worker (URL do YouTube ou caminho de arquivo)</span>
              <input value={source} onChange={(e) => setSource(e.target.value)} placeholder="Se vazio, usa a URL acima" />
            </label>
            <label className="field narrow-field">
              <span>Início da captura (segundos, vídeos gravados)</span>
              <input type="number" min={0} step={1} value={start} onChange={(e) => setStart(e.target.value)} />
            </label>
          </div>
        </details>

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="eh-form-actions">
          <button className="btn primary" disabled={busy}>
            {busy ? "Criando…" : "Criar debate"}
          </button>
          <button type="button" className="btn" onClick={onCancel} disabled={busy}>
            Cancelar
          </button>
        </div>
      </form>
    </section>
  );
}
