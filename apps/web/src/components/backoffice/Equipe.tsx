"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { EditorRow } from "@/lib/editors";
import { Backoffice, type BackofficeCtx } from "./Backoffice";
import { fmtDateTime, useToast } from "./ui";

export function Equipe() {
  return (
    <Backoffice title="Equipe" kicker="Painel do editor">
      {(ctx) => (ctx.me.role === "chefe" ? <EquipeInner {...ctx} /> : <p className="conn-error">Só o chefe da redação gerencia a equipe.</p>)}
    </Backoffice>
  );
}

function EquipeInner({ api, me }: BackofficeCtx) {
  const [editors, setEditors] = useState<EditorRow[] | null>(null);
  const [name, setName] = useState("");
  const [role, setRole] = useState<"editor" | "chefe">("editor");
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState<{ name: string; token: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [toastNode, toast] = useToast();

  const load = useCallback(async () => {
    const r = await api<{ editors: EditorRow[] }>("/api/redacao/editors");
    if (r.ok) setEditors(r.data.editors);
    else toast(r.data.error ?? "Erro ao carregar a equipe.", "err");
  }, [api, toast]);
  useEffect(() => void load(), [load]);

  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const r = await api<{ editor: EditorRow; token: string }>("/api/redacao/editors", { method: "POST", body: { name, role } });
    setBusy(false);
    if (!r.ok) return toast(r.data.error ?? "Não foi possível criar.", "err");
    setSecret({ name: r.data.editor.name, token: r.data.token });
    setCopied(false);
    setName("");
    setRole("editor");
    void load();
  }

  async function patch(ed: EditorRow, body: Record<string, unknown>, ok: string) {
    const r = await api<{ editor: EditorRow; token: string | null }>(`/api/redacao/editors/${ed.id}`, { method: "PATCH", body });
    if (!r.ok) return toast(r.data.error ?? "Não foi possível salvar.", "err");
    if (r.data.token) {
      setSecret({ name: ed.name, token: r.data.token });
      setCopied(false);
    } else toast(ok);
    void load();
  }

  return (
    <>
      {toastNode}
      {secret && (
        <section className="box bo-secret" role="status">
          <h2 className="h3">Token de {secret.name}</h2>
          <p className="small">Copie agora e envie por um canal seguro. Ele não será mostrado de novo: no banco fica só o hash.</p>
          <code className="bo-token">{secret.token}</code>
          <div className="btn-row">
            <button
              className="btn small"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(secret.token);
                  setCopied(true);
                } catch {
                  toast("Não foi possível copiar. Selecione o texto e copie.", "err");
                }
              }}
            >
              {copied ? "Copiado" : "Copiar"}
            </button>
            <button className="btn small" onClick={() => setSecret(null)}>
              Já guardei
            </button>
          </div>
        </section>
      )}

      <section className="section">
        <h2 className="h2">Novo editor</h2>
        <form className="form bo-form-grid" onSubmit={create}>
          <label className="field">
            <span>Nome (aparece na trilha de auditoria)</span>
            <input value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={40} />
          </label>
          <label className="field">
            <span>Papel</span>
            <select className="select" value={role} onChange={(e) => setRole(e.target.value as "editor" | "chefe")}>
              <option value="editor">Editor</option>
              <option value="chefe">Chefe (pode publicar o que checou)</option>
            </select>
          </label>
          <div className="btn-row">
            <button className="btn primary" disabled={busy || name.trim().length < 2}>
              Criar e gerar token
            </button>
          </div>
        </form>
      </section>

      <section className="section">
        <h2 className="h2">Editores</h2>
        <p className="small muted">O token do ambiente (EDITOR_TOKEN) entra como &quot;admin&quot;, chefe, e não aparece aqui. Você está como {me.name}.</p>
        {editors && editors.length === 0 && <p className="empty">Nenhum editor cadastrado ainda.</p>}
        <div className="bo-table-wrap">
          <table className="map-table bo-table">
            <thead>
              <tr>
                <th>Nome</th>
                <th>Papel</th>
                <th>Criado</th>
                <th>Estado</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(editors ?? []).map((ed) => (
                <tr key={ed.id} className={ed.active ? undefined : "muted"}>
                  <td>
                    <strong>{ed.name}</strong>
                  </td>
                  <td>
                    <select className="select" aria-label={`Papel de ${ed.name}`} value={ed.role} onChange={(e) => patch(ed, { role: e.target.value }, "Papel atualizado.")}>
                      <option value="editor">Editor</option>
                      <option value="chefe">Chefe</option>
                    </select>
                  </td>
                  <td>{fmtDateTime(ed.created_at)}</td>
                  <td>{ed.active ? "ativo" : "desativado"}</td>
                  <td>
                    <span className="row-gap">
                      <button className="btn small" onClick={() => patch(ed, { active: !ed.active }, ed.active ? "Editor desativado." : "Editor reativado.")}>
                        {ed.active ? "Desativar" : "Reativar"}
                      </button>
                      <button
                        className="btn small"
                        onClick={() => {
                          if (window.confirm(`Gerar um token novo para ${ed.name}? O token atual deixa de valer.`)) void patch(ed, { rotate: true }, "");
                        }}
                      >
                        Novo token
                      </button>
                    </span>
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
