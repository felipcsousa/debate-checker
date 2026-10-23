"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import type { Candidate, Debate } from "@debate/shared";
import { parseGloboId } from "@/lib/validate";
import { EditorGate, type EditorApi } from "./EditorAuth";
import { StatusBadge } from "./Shared";
import { ThemeToggle } from "./ThemeToggle";
import { slugify } from "@/lib/format";

export function EditorHome() {
  return <EditorGate>{(api, logout) => <HomeInner api={api} logout={logout} />}</EditorGate>;
}

const DEFAULT_COLORS = ["#2b6cb0", "#7b3fa0", "#2f7d6d"];

function HomeInner({ api, logout }: { api: EditorApi; logout: () => void }) {
  const [debates, setDebates] = useState<Debate[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await api<{ debates: Debate[] }>("/api/debates");
    if (r.ok) setDebates(r.data.debates);
    else setError(r.data.error ?? "Erro ao carregar.");
  }, [api]);
  useEffect(() => void load(), []);

  return (
    <div className="page narrow">
      <header className="masthead">
        <div className="masthead-top">
          <p className="kicker">Painel do editor</p>
          <span className="row-gap">
            <Link href="/editor/redacao" className="btn small">
              Redação
            </Link>
            <ThemeToggle />
            <button className="btn small" onClick={logout}>
              Sair
            </button>
          </span>
        </div>
        <h1 className="title">Debates</h1>
      </header>

      {error && <p className="form-error">{error}</p>}
      {debates && debates.length === 0 && <p className="empty">Nenhum debate ainda. Crie o primeiro abaixo.</p>}
      {debates && debates.length > 0 && (
        <ul className="debate-list">
          {debates.map((d) => (
            <li key={d.slug}>
              <div className="debate-link row">
                <Link href={`/editor/${d.slug}`} className="debate-link-title">
                  {d.title}
                </Link>
                <span className="row-gap">
                  <StatusBadge status={d.status} />
                  <Link href={`/d/${d.slug}`} className="btn small">
                    Página pública
                  </Link>
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}

      <CreateForm api={api} onCreated={load} />
    </div>
  );
}

function CreateForm({ api, onCreated }: { api: EditorApi; onCreated: () => void }) {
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
  const [done, setDone] = useState<string | null>(null);

  const setCand = (i: number, patch: Partial<Candidate>) =>
    setCands((cs) => cs.map((c, j) => (j === i ? { ...c, ...patch } : c)));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setDone(null);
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
    setDone(slug);
    setSlug("");
    setTitle("");
    setYoutube("");
    setGlobo("");
    setSource("");
    onCreated();
  }

  return (
    <section className="section">
      <h2 className="h2">Novo debate</h2>
      <form onSubmit={submit} className="form">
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
        <label className="field">
          <span>Vídeo do YouTube (URL ou ID)</span>
          <input value={youtube} onChange={(e) => setYoutube(e.target.value)} placeholder="https://www.youtube.com/watch?v=…" />
        </label>
        <label className="field">
          <span>Vídeo da Globo (ID ou URL)</span>
          <input value={globo} onChange={(e) => setGlobo(e.target.value)} placeholder="11072254 ou https://globoplay.globo.com/v/11072254/" />
        </label>
        <label className="field">
          <span>Fonte do áudio para o worker (URL do YouTube ou caminho de arquivo)</span>
          <input value={source} onChange={(e) => setSource(e.target.value)} placeholder="Se vazio, usa a URL acima" />
        </label>
        <label className="field narrow-field">
          <span>Início da captura (segundos, vídeos gravados)</span>
          <input type="number" min={0} step={1} value={start} onChange={(e) => setStart(e.target.value)} />
        </label>

        <fieldset className="field-group">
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

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {done && (
          <p className="form-ok" role="status">
            Debate criado. <Link href={`/editor/${done}`}>Abrir painel</Link>
          </p>
        )}
        <button className="btn primary" disabled={busy}>
          {busy ? "Criando…" : "Criar debate"}
        </button>
      </form>
    </section>
  );
}
