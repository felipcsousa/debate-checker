"use client";

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { AUTO_PLATFORMS, PLATFORMS, PLATFORM_LABELS, type Platform } from "@debate/shared";
import { slugify } from "@/lib/format";
import { Backoffice, type BackofficeCtx } from "./Backoffice";
import { fmtAge, useToast } from "./ui";

interface Account {
  id: number;
  person_id: string;
  platform: Platform;
  handle: string;
  url: string | null;
  mode: "auto" | "manual";
  active: boolean;
  followers: number | null;
  last_polled_at: string | null;
  last_error: string | null;
}
interface PersonRow {
  id: string;
  name: string;
  party: string | null;
  role: string | null;
  color: string | null;
  photo_url: string | null;
  active: boolean;
  accounts: Account[];
}
interface PostRow {
  id: number;
  person_id: string;
  person_name: string;
  platform: Platform;
  url: string;
  text: string;
  status: string;
  error: string | null;
  attempts: number;
  source: string;
  submitted_by: string | null;
  occurrences: number;
  created_at: string;
}

export function Redes() {
  return (
    <Backoffice title="Redes e coleta">
      {(ctx) => <RedesInner {...ctx} />}
    </Backoffice>
  );
}

/**
 * Conta ativa em modo automático com último erro registrado: é o que o resumo conta e o filtro "Só com erro" usa.
 * Conta manual não passa pelo poll e o last_error dela é resto de antes da pausa.
 */
const hasError = (a: Account) => a.active && a.mode === "auto" && !!a.last_error?.trim();

const POST_STATUS: Record<string, string> = {
  new: "na fila",
  fetching: "buscando",
  transcribing: "transcrevendo",
  extracting: "extraindo",
  done: "pronto",
  error: "erro",
  ignored: "ignorado",
};

function RedesInner({ api }: BackofficeCtx) {
  const [people, setPeople] = useState<PersonRow[] | null>(null);
  const [posts, setPosts] = useState<PostRow[] | null>(null);
  const [postStatus, setPostStatus] = useState("");
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [toastNode, toast] = useToast();

  const loadPeople = useCallback(async () => {
    const r = await api<{ people: PersonRow[] }>("/api/redacao/people");
    if (r.ok) setPeople(r.data.people);
    else toast(r.data.error ?? "Erro ao carregar pessoas.", "err");
  }, [api, toast]);
  const loadPosts = useCallback(async () => {
    const r = await api<{ posts: PostRow[] }>(`/api/redacao/posts?limit=40${postStatus ? `&status=${postStatus}` : ""}`);
    if (r.ok) setPosts(r.data.posts);
  }, [api, postStatus]);

  useEffect(() => void loadPeople(), [loadPeople]);
  useEffect(() => {
    void loadPosts();
    const t = setInterval(() => !document.hidden && void loadPosts(), 10_000);
    return () => clearInterval(t);
  }, [loadPosts]);

  const activePeople = (people ?? []).filter((p) => p.active);
  const liveAccounts = activePeople.flatMap((p) => p.accounts.filter((a) => a.active));
  const summary = {
    people: activePeople.length,
    accounts: liveAccounts.length,
    auto: liveAccounts.filter((a) => a.mode === "auto").length,
    errors: liveAccounts.filter(hasError).length,
  };
  // Com o filtro, as mesmas pessoas que o resumo conta (só ativas).
  const visiblePeople = onlyErrors ? activePeople.filter((p) => p.accounts.some(hasError)) : people ?? [];

  return (
    <>
      {toastNode}
      <section className="bo-stats" aria-label="Resumo das redes">
        <Tile label="Pessoas" value={people ? summary.people : "–"} sub="ativas" />
        <Tile label="Contas" value={people ? summary.accounts : "–"} sub="ativas" />
        <Tile label="Em modo automático" value={people ? summary.auto : "–"} sub={people ? `${summary.accounts - summary.auto} manual (por link)` : undefined} />
        <Tile label="Com erro" value={people ? summary.errors : "–"} sub="último poll falhou" alert={summary.errors > 0} />
      </section>
      <SubmitLink api={api} people={activePeople} onDone={(m) => (toast(m), void loadPosts())} onError={(m) => toast(m, "err")} />

      <section className="section">
        <h2 className="h2">Pessoas e contas</h2>
        <NewPerson api={api} onDone={() => (toast("Pessoa criada."), void loadPeople())} onError={(m) => toast(m, "err")} />
        {people && people.length > 0 && (
          <label className="check bo-only-errors">
            <input type="checkbox" checked={onlyErrors} onChange={(e) => setOnlyErrors(e.target.checked)} />
            Só com erro
          </label>
        )}
        {people && people.length === 0 && <p className="empty">Nenhuma pessoa cadastrada.</p>}
        {people && people.length > 0 && visiblePeople.length === 0 && <p className="empty">Nenhuma pessoa com conta em erro.</p>}
        <ul className="cards">
          {visiblePeople.map((p) => (
            <PersonCard key={p.id} p={p} api={api} reload={loadPeople} toast={toast} />
          ))}
        </ul>
      </section>

      <section className="section">
        <div className="masthead-top">
          <h2 className="h2">Últimos posts</h2>
          <select className="select" aria-label="Filtrar por status" value={postStatus} onChange={(e) => setPostStatus(e.target.value)}>
            <option value="">Todos os status</option>
            {Object.entries(POST_STATUS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </div>
        {posts && posts.length === 0 && <p className="empty">Nenhum post capturado ainda.</p>}
        <div className="bo-table-wrap">
          <table className="map-table bo-table">
            <thead>
              <tr>
                <th>Quando</th>
                <th>Pessoa</th>
                <th>Plataforma</th>
                <th>Texto</th>
                <th>Status</th>
                <th>Afirmações</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(posts ?? []).map((p) => (
                <tr key={p.id}>
                  <td>há {fmtAge(p.created_at)}</td>
                  <td>{p.person_name}</td>
                  <td>
                    <a href={p.url} target="_blank" rel="noopener noreferrer nofollow">
                      {PLATFORM_LABELS[p.platform] ?? p.platform}
                    </a>
                    {p.source === "editor" && <small className="muted"> · por {p.submitted_by}</small>}
                  </td>
                  <td className="bo-cell-text">{p.text || <span className="muted">—</span>}</td>
                  <td>
                    <span className={`tag bo-poststatus-${p.status}`}>{POST_STATUS[p.status] ?? p.status}</span>
                    {p.error && <small className="bo-bad-url"> {p.error}</small>}
                  </td>
                  <td>{p.occurrences}</td>
                  <td>
                    {(p.status === "error" || p.status === "ignored") && (
                      <button
                        className="btn small"
                        onClick={async () => {
                          const r = await api(`/api/redacao/posts/${p.id}/retry`, { method: "POST" });
                          if (r.ok) (toast("Post reenviado para processamento."), void loadPosts());
                          else toast(r.data.error ?? "Não foi possível reenviar.", "err");
                        }}
                      >
                        Tentar de novo
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

function Tile({ label, value, sub, alert }: { label: string; value: ReactNode; sub?: string; alert?: boolean }) {
  return (
    <div className={`bo-tile${alert ? " is-alert" : ""}`}>
      <span className="bo-tile-label">{label}</span>
      <strong className="bo-tile-value">{value}</strong>
      {sub && <span className="bo-tile-sub">{sub}</span>}
    </div>
  );
}

function SubmitLink({ api, people, onDone, onError }: { api: BackofficeCtx["api"]; people: PersonRow[]; onDone: (m: string) => void; onError: (m: string) => void }) {
  const [url, setUrl] = useState("");
  const [person, setPerson] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const r = await api<{ existing: boolean }>("/api/redacao/posts", { method: "POST", body: { url, person_id: person, text: text || undefined } });
    setBusy(false);
    if (!r.ok) return onError(r.data.error ?? "Não foi possível enviar.");
    onDone(r.data.existing ? "Esse post já estava na coleta." : "Post enviado. O worker vai buscar, transcrever e extrair as afirmações.");
    if (!r.data.existing) {
      setUrl("");
      setText("");
    }
  }

  return (
    <section className="box bo-submit">
      <h2 className="h3">Enviar post por link</h2>
      <form className="form bo-submit-form" onSubmit={submit}>
        <label className="field bo-f-url">
          <span>Link do post</span>
          <input type="url" required value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" />
        </label>
        <label className="field bo-f-who">
          <span>Quem publicou</span>
          <select className="select" required value={person} onChange={(e) => setPerson(e.target.value)}>
            <option value="">Escolha…</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field bo-f-text">
          <span>Texto do post (opcional)</span>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={20000} />
          <small>Cole aqui o texto ou a legenda quando a plataforma bloquear a leitura automática.</small>
        </label>
        <div className="btn-row bo-f-go">
          <button className="btn primary" disabled={busy || !url || !person}>
            {busy ? "Enviando…" : "Enviar para a coleta"}
          </button>
        </div>
      </form>
    </section>
  );
}

function NewPerson({ api, onDone, onError }: { api: BackofficeCtx["api"]; onDone: () => void; onError: (m: string) => void }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ id: "", name: "", party: "", role: "", color: "#2b6cb0", photo_url: "" });
  const [idTouched, setIdTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const r = await api("/api/redacao/people", { method: "POST", body: { ...f, party: f.party || null, role: f.role || null, photo_url: f.photo_url || null } });
    setBusy(false);
    if (!r.ok) return onError(r.data.error ?? "Não foi possível criar.");
    setF({ id: "", name: "", party: "", role: "", color: "#2b6cb0", photo_url: "" });
    setIdTouched(false);
    setOpen(false);
    onDone();
  }
  if (!open)
    return (
      <div className="btn-row">
        <button className="btn" onClick={() => setOpen(true)}>
          + Nova pessoa
        </button>
      </div>
    );
  return (
    <form className="form box bo-form-grid" onSubmit={submit}>
      <label className="field">
        <span>Nome</span>
        <input
          value={f.name}
          required
          maxLength={80}
          onChange={(e) => setF({ ...f, name: e.target.value, id: idTouched ? f.id : slugify(e.target.value) })}
        />
      </label>
      <label className="field">
        <span>Identificador (id)</span>
        <input
          value={f.id}
          required
          pattern="[a-z0-9][a-z0-9\-]{0,31}"
          onChange={(e) => {
            setIdTouched(true);
            setF({ ...f, id: e.target.value });
          }}
        />
      </label>
      <label className="field">
        <span>Partido</span>
        <input value={f.party} maxLength={20} onChange={(e) => setF({ ...f, party: e.target.value })} />
      </label>
      <label className="field">
        <span>Cargo</span>
        <input value={f.role} maxLength={80} placeholder="Candidato a presidente" onChange={(e) => setF({ ...f, role: e.target.value })} />
      </label>
      <label className="field">
        <span>Cor</span>
        <input type="color" value={f.color} onChange={(e) => setF({ ...f, color: e.target.value })} />
      </label>
      <label className="field">
        <span>Foto (https://…)</span>
        <input type="url" value={f.photo_url} onChange={(e) => setF({ ...f, photo_url: e.target.value })} />
      </label>
      <div className="btn-row">
        <button className="btn primary" disabled={busy}>
          Criar pessoa
        </button>
        <button type="button" className="btn" onClick={() => setOpen(false)}>
          Cancelar
        </button>
      </div>
    </form>
  );
}

function PersonCard({ p, api, reload, toast }: { p: PersonRow; api: BackofficeCtx["api"]; reload: () => Promise<void>; toast: (m: string, k?: "ok" | "err") => void }) {
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(p.accounts.length === 0); // sem contas: a linha de adicionar já nasce aberta
  const [f, setF] = useState({ name: p.name, party: p.party ?? "", role: p.role ?? "", color: p.color ?? "#2b6cb0", photo_url: p.photo_url ?? "" });

  async function patchPerson(body: Record<string, unknown>, ok: string) {
    const r = await api(`/api/redacao/people/${p.id}`, { method: "PATCH", body });
    if (r.ok) (toast(ok), setEditing(false), await reload());
    else toast(r.data.error ?? "Não foi possível salvar.", "err");
  }
  async function patchAccount(a: Account, body: Record<string, unknown>) {
    const r = await api(`/api/redacao/accounts/${a.id}`, { method: "PATCH", body });
    if (r.ok) await reload();
    else toast(r.data.error ?? "Não foi possível salvar.", "err");
  }

  return (
    <li className={`card bo-person-card${p.active ? "" : " is-hidden"}`} style={{ ["--cand" as string]: p.color ?? undefined }}>
      <div className="card-head">
        <span className="person">
          <span className="swatch" aria-hidden="true" />
          {p.name}
          <span className="muted small">
            {[p.party, p.role].filter(Boolean).join(" · ")}
            {" · "}
            {p.id}
          </span>
          {!p.active && <span className="tag">inativa</span>}
        </span>
        <span className="row-gap">
          <button className="btn small" aria-expanded={adding} onClick={() => setAdding((v) => !v)}>
            {adding ? "Cancelar" : "+ Conta"}
          </button>
          <button className="btn small" onClick={() => setEditing((v) => !v)}>
            {editing ? "Fechar" : "Editar"}
          </button>
          <button className="btn small" onClick={() => patchPerson({ active: !p.active }, p.active ? "Pessoa desativada." : "Pessoa reativada.")}>
            {p.active ? "Desativar" : "Reativar"}
          </button>
        </span>
      </div>

      {editing && (
        <form
          className="form bo-form-grid"
          onSubmit={(e) => {
            e.preventDefault();
            void patchPerson({ name: f.name, party: f.party || null, role: f.role || null, color: f.color, photo_url: f.photo_url || null }, "Pessoa atualizada.");
          }}
        >
          <label className="field">
            <span>Nome</span>
            <input value={f.name} required maxLength={80} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </label>
          <label className="field">
            <span>Partido</span>
            <input value={f.party} maxLength={20} onChange={(e) => setF({ ...f, party: e.target.value })} />
          </label>
          <label className="field">
            <span>Cargo</span>
            <input value={f.role} maxLength={80} onChange={(e) => setF({ ...f, role: e.target.value })} />
          </label>
          <label className="field">
            <span>Cor</span>
            <input type="color" value={f.color} onChange={(e) => setF({ ...f, color: e.target.value })} />
          </label>
          <label className="field">
            <span>Foto</span>
            <input type="url" value={f.photo_url} onChange={(e) => setF({ ...f, photo_url: e.target.value })} />
          </label>
          <div className="btn-row">
            <button className="btn primary">Salvar</button>
          </div>
        </form>
      )}

      <div className="bo-table-wrap">
        <table className="map-table bo-table bo-acct-table">
          <colgroup>
            <col className="bo-col-acct" />
            <col className="bo-col-mode" />
            <col className="bo-col-poll" />
            <col />
            <col className="bo-col-act" />
          </colgroup>
          <thead>
            <tr>
              <th>Conta</th>
              <th>Modo</th>
              <th>Último poll</th>
              <th>Último erro</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {p.accounts.map((a) => (
              <tr key={a.id} className={a.active ? undefined : "muted"}>
                <td>
                  <strong>{PLATFORM_LABELS[a.platform]}</strong> {a.url ? <a href={a.url} target="_blank" rel="noopener noreferrer nofollow">@{a.handle}</a> : `@${a.handle}`}
                  {!a.active && <span className="tag"> inativa</span>}
                </td>
                <td>
                  <select
                    className="select"
                    aria-label={`Modo da conta ${a.handle}`}
                    value={a.mode}
                    onChange={(e) => patchAccount(a, { mode: e.target.value })}
                  >
                    <option value="auto" disabled={!AUTO_PLATFORMS.includes(a.platform)}>
                      automático
                    </option>
                    <option value="manual">manual (por link)</option>
                  </select>
                </td>
                <td>{a.mode === "manual" ? <span className="muted">—</span> : a.last_polled_at ? `há ${fmtAge(a.last_polled_at)}` : "nunca"}</td>
                <td>{a.last_error ? <span className="bo-bad-url">{a.last_error}</span> : <span className="muted">—</span>}</td>
                <td>
                  <button className="btn small" onClick={() => patchAccount(a, { active: !a.active })}>
                    {a.active ? "Desativar" : "Reativar"}
                  </button>
                </td>
              </tr>
            ))}
            {p.accounts.length === 0 && (
              <tr>
                <td colSpan={5} className="muted">
                  Sem contas.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {adding && <NewAccount personId={p.id} api={api} onDone={async () => (toast("Conta criada."), setAdding(false), await reload())} onError={(m) => toast(m, "err")} />}
    </li>
  );
}

function NewAccount({ personId, api, onDone, onError }: { personId: string; api: BackofficeCtx["api"]; onDone: () => void; onError: (m: string) => void }) {
  const [platform, setPlatform] = useState<Platform>("bluesky");
  const [handle, setHandle] = useState("");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const r = await api("/api/redacao/accounts", {
      method: "POST",
      body: { person_id: personId, platform, handle, url: url || null, mode: AUTO_PLATFORMS.includes(platform) ? "auto" : "manual" },
    });
    setBusy(false);
    if (!r.ok) return onError(r.data.error ?? "Não foi possível criar a conta.");
    setHandle("");
    setUrl("");
    onDone();
  }
  return (
    <form className="bo-inline-form" onSubmit={submit}>
      <select className="select" aria-label="Plataforma" value={platform} onChange={(e) => setPlatform(e.target.value as Platform)}>
        {PLATFORMS.map((p) => (
          <option key={p} value={p}>
            {PLATFORM_LABELS[p]}
          </option>
        ))}
      </select>
      <input className="input" aria-label="Identificador da conta" placeholder="@handle ou id do canal" value={handle} onChange={(e) => setHandle(e.target.value)} required />
      <input className="input" aria-label="URL do perfil" type="url" placeholder="URL do perfil (opcional)" value={url} onChange={(e) => setUrl(e.target.value)} />
      <button className="btn small" disabled={busy || !handle.trim()}>
        + Conta
      </button>
    </form>
  );
}
