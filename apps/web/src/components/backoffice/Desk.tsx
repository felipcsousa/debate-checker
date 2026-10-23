"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FACT_STATUS_LABELS, PLATFORM_LABELS, VERDICT_LABEL, type Source, type Verdict } from "@debate/shared";
import { EDITABLE_KEYS, LIMITS, canPublish, isHttpUrl, missingForReview, draftRev, savedWorkConflict, splitHighlight, validationBlocker, type EditableFields } from "@/lib/factcheck-flow";
import type { Detail, DeskOccurrence } from "@/lib/factchecks-editor";
import { VERDICT_HELP, VERDICT_ORDER, fmtTime } from "@/lib/format";
import { Backoffice, type BackofficeCtx } from "./Backoffice";
import { PromptDialog, VerdictPill, fmtAge, fmtCompact, fmtDateTime, useToast } from "./ui";

const POLL_MS = 5000;

export function Desk({ id }: { id: number }) {
  return (
    <Backoffice title={`Checagem #${id}`} crumbs={[{ label: "Redação", href: "/editor/redacao" }]}>
      {(ctx) => <DeskInner id={id} {...ctx} />}
    </Backoffice>
  );
}

const fieldsOf = (d: Detail): EditableFields => ({
  claim: d.fact_check.claim,
  topic: d.fact_check.topic,
  verdict: d.fact_check.verdict,
  headline: d.fact_check.headline,
  explanation: d.fact_check.explanation,
  sources: d.fact_check.sources ?? [],
});
const sameFields = (a: EditableFields, b: EditableFields) => EDITABLE_KEYS.every((k) => JSON.stringify(a[k] ?? null) === JSON.stringify(b[k] ?? null));

/** O formulário vira o objeto enviado: textos vazios viram null e linhas de fonte em branco somem. */
function normalize(f: EditableFields): EditableFields {
  return {
    claim: f.claim.trim(),
    topic: f.topic?.trim() || null,
    verdict: f.verdict,
    headline: f.headline?.trim() || null,
    explanation: f.explanation?.trim() || null,
    sources: f.sources.filter((s) => s.title.trim() || s.url.trim()).map((s) => ({ title: s.title.trim(), url: s.url.trim() })),
  };
}

/** Etapas do fluxo na ordem em que a checagem avança (descartada fica fora). */
const FLOW_STEPS = ["triage", "checking", "review", "published"] as const;

type Pending = null | { kind: "return" | "discard" | "publish" | "validate" };

function DeskInner({ id, api, me }: { id: number } & BackofficeCtx) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [form, setForm] = useState<EditableFields | null>(null);
  const [conflict, setConflict] = useState<Detail | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  const [correcting, setCorrecting] = useState(false);
  const [publicNote, setPublicNote] = useState("");
  const [internalNote, setInternalNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Pending>(null);
  // Validação rápida: título do cartão (null = ainda o da IA) e a trava de "abriu ao menos uma fonte ou o post original".
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const [checkedSource, setCheckedSource] = useState(false);
  // Outro rascunho da IA (nova checagem do worker) pede nova conferência e volta ao título dele.
  const draftKey = detail ? [detail.fact_check.ai_verdict, detail.fact_check.ai_explanation, JSON.stringify(detail.fact_check.ai_sources ?? []), detail.fact_check.ai_headline].join("\u0001") : "";
  useEffect(() => {
    setTitleDraft(null);
    setCheckedSource(false);
  }, [draftKey]);
  const [skipQuick, setSkipQuick] = useState(false); // "Editar antes de publicar": volta ao fluxo normal de edição
  const [toastNode, toast] = useToast();

  const cur = useRef<{ detail: Detail | null; form: EditableFields | null }>({ detail: null, form: null });
  cur.current = { detail, form };

  const adopt = useCallback((d: Detail) => {
    setDetail(d);
    setForm(fieldsOf(d));
    setConflict(null);
  }, []);

  useEffect(() => {
    void api<Detail>(`/api/redacao/fact-checks/${id}`).then((r) => {
      if (r.ok) adopt(r.data as Detail);
      else setMissing(r.status === 404 ? "Checagem não encontrada." : r.data.error ?? "Erro ao carregar.");
    });
  }, [api, id, adopt]);

  const dirty = useMemo(() => !!(detail && form && !sameFields(normalize(form), fieldsOf(detail))), [detail, form]);

  /** Chegou uma versão nova do servidor: segue em silêncio, avisa do conflito ou troca a tela. */
  const reconcile = useCallback(
    (fresh: Detail) => {
      const { detail: d, form: f } = cur.current;
      if (!d || !f) return adopt(fresh);
      if (fresh.fact_check.rev < d.fact_check.rev) return; // resposta atrasada de uma leitura anterior: não volta no tempo
      if (fresh.fact_check.rev === d.fact_check.rev && fresh.events.length === d.events.length) return; // notas não mexem no rev
      const editorialSame = fresh.editorial_hash === d.editorial_hash;
      const isDirty = !sameFields(normalize(f), fieldsOf(d));
      if (editorialSame) {
        setDetail(fresh); // só mudou o que a redação não edita (rascunho da IA, eventos): mantém o que está digitado
        setConflict(null);
      } else if (!isDirty) adopt(fresh);
      else setConflict(fresh);
    },
    [adopt],
  );

  useEffect(() => {
    const t = setInterval(async () => {
      if (document.hidden) return;
      const r = await api<Detail>(`/api/redacao/fact-checks/${id}`);
      if (r.ok) reconcile(r.data as Detail);
    }, POLL_MS);
    return () => clearInterval(t);
  }, [api, id, reconcile]);

  /** PATCH com a base lida (editorial_hash). Só mudança editorial vira 409; o rascunho da IA mudando não atrapalha. */
  const send = useCallback(
    async (action: string, extra: Record<string, unknown> = {}, withFields = false, override?: Partial<EditableFields>): Promise<boolean> => {
      const { detail: d, form: f } = cur.current;
      if (!d || !f) return false;
      setBusy(true);
      const r = await api<Detail & { current?: Detail | null }>(`/api/redacao/fact-checks/${id}`, {
        method: "PATCH",
        body: { action, base: d.editorial_hash, ...(withFields ? { fields: override ?? normalize(f) } : {}), ...extra },
      });
      setBusy(false);
      if (r.ok) {
        adopt(r.data as Detail);
        return true;
      }
      const fresh = (r.data as { current?: Detail | null }).current;
      if (r.status === 409 && fresh) {
        const isDirty = !sameFields(normalize(f), fieldsOf(d));
        if (isDirty) setConflict(fresh);
        else adopt(fresh);
      }
      toast(r.data.error ?? "Não foi possível concluir.", "err");
      return false;
    },
    [api, id, adopt, toast],
  );

  // A barra de fluxo quebra linha em telas estreitas: a coluna de ocorrências gruda logo abaixo dela.
  const rootRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const ready = !!detail && !!form;
  useEffect(() => {
    const bar = barRef.current;
    const root = rootRef.current;
    if (!ready || !bar || !root || typeof ResizeObserver === "undefined") return;
    const sync = () => root.style.setProperty("--flow-h", `${bar.offsetHeight}px`);
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(bar);
    return () => ro.disconnect();
  }, [ready]);

  if (missing) return <p className="empty">{missing} <Link href="/editor/redacao">Voltar à fila</Link></p>;
  if (!detail || !form) return <p className="muted">Carregando…</p>;

  const fc = detail.fact_check;
  const chief = me.role === "chefe";
  const mine = fc.assignee === me.name;
  const canWork = fc.status === "checking" && (mine || chief);
  const publishOk = canPublish(fc, me);
  const editable = canWork || (fc.status === "published" && correcting);
  const gaps = missingForReview(normalize(form));

  const setField = <K extends keyof EditableFields>(k: K, v: EditableFields[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  async function save() {
    if (await send("edit", {}, true)) toast("Salvo.");
  }

  /** O que o rascunho da IA põe no formulário. `headline`: o título já ajustado no cartão de validação; sem ele, o da IA. */
  function draftPatch(headline?: string | null): Pick<EditableFields, "verdict" | "explanation" | "sources" | "headline"> {
    return {
      verdict: fc.ai_verdict,
      explanation: (fc.ai_explanation ?? "").slice(0, LIMITS.explanation) || null,
      sources: (fc.ai_sources ?? []).slice(0, LIMITS.sources),
      headline: (headline ?? fc.ai_headline ?? "").slice(0, LIMITS.headline) || null,
    };
  }

  function useDraft() {
    if (!fc.ai_verdict) return;
    const d = draftPatch();
    setForm((f) =>
      f
        ? {
            ...f,
            verdict: d.verdict,
            explanation: d.explanation ?? f.explanation,
            sources: d.sources,
            headline: f.headline?.trim() ? f.headline : d.headline ?? f.headline,
          }
        : f,
    );
    toast("Rascunho aplicado. Revise antes de enviar.");
  }

  // Validação rápida: só o chefe, na triagem ou numa checagem que é dele, com um rascunho da IA confiável.
  // Sem trabalho salvo diferente do rascunho (só o título pode diferir): senão validar sobrescreveria o que a pessoa checou.
  const savedDiffers = savedWorkConflict(
    { verdict: fc.verdict, explanation: fc.explanation, sources: fc.sources ?? [] },
    { verdict: fc.ai_verdict, explanation: fc.ai_explanation, sources: fc.ai_sources ?? [] },
  );
  const quickOk = chief && !skipQuick && !savedDiffers && (fc.status === "triage" || (fc.status === "checking" && (mine || !fc.assignee)));
  const blocker = quickOk
    ? validationBlocker({
        ai: {
          status: fc.ai_status,
          verdict: fc.ai_verdict,
          explanation: fc.ai_explanation,
          sources: fc.ai_sources ?? [],
          confidence: fc.ai_confidence,
          headline: fc.ai_headline,
        },
      })
    : null;
  const showValidate = quickOk && blocker === null;
  const cardTitle = titleDraft ?? fc.ai_headline ?? "";

  /** "Validar e publicar": a ação assume + publica o rascunho da IA que está no servidor; daqui só vai o título do cartão. */
  async function validate(note: string) {
    const fields = { claim: form!.claim.trim(), topic: form!.topic?.trim() || null, headline: cardTitle.trim() || null };
    // O rascunho que este cartão mostrou: se a IA rechecou nesse meio-tempo, o servidor devolve 409 e a mesa recarrega.
    const draft = draftRev({ verdict: fc.ai_verdict, explanation: fc.ai_explanation, sources: fc.ai_sources ?? [], confidence: fc.ai_confidence });
    if (await send("validate", { draft, ...(note ? { note } : {}) }, true, fields)) {
      setPending(null);
      toast("Publicada.");
    }
  }

  /** "Editar antes de publicar": assume (se for da triagem), passa o rascunho e o título para o formulário e segue o fluxo normal. */
  async function editFirst() {
    if (fc.status === "triage" && !(await send("assign"))) return;
    setSkipQuick(true);
    const d = draftPatch(cardTitle);
    setForm((f) => (f ? { ...f, ...d } : f));
    toast("Rascunho aplicado. Revise antes de enviar.");
  }

  return (
    <div className="bo-desk-root" ref={rootRef}>
      {toastNode}
      <div className="bo-flow-bar" ref={barRef}>
        <div className="bo-flow-main">
          {fc.status === "discarded" ? (
            <span className="tag bo-flow-discarded">{FACT_STATUS_LABELS.discarded}</span>
          ) : (
            <ol className="bo-flow-steps" aria-label="Etapas">
              {FLOW_STEPS.map((s, i) => {
                const at = FLOW_STEPS.indexOf(fc.status as (typeof FLOW_STEPS)[number]);
                const state = i < at ? "done" : i === at ? "current" : "next";
                return (
                  <li key={s} className={`bo-flow-step is-${state}`} aria-current={state === "current" ? "step" : undefined}>
                    {state === "done" && <span aria-hidden="true">✓ </span>}
                    {FACT_STATUS_LABELS[s]}
                    {state === "done" && <span className="bo-flow-sr"> (concluída)</span>}
                  </li>
                );
              })}
            </ol>
          )}
          <div className="bo-flow-info">
            {fc.assignee && (
              <span className="small">
                Checando: <strong>{mine ? "você" : fc.assignee}</strong>
              </span>
            )}
            {fc.reviewer && (
              <span className="small">
                Revisão: <strong>{fc.reviewer === me.name ? "você" : fc.reviewer}</strong>
              </span>
            )}
            <span className="small muted">
              Prioridade {Math.round(fc.priority)} · rev {fc.rev} · criada há {fmtAge(fc.created_at)}
            </span>
            {fc.status === "published" && fc.slug && (
              <Link className="btn small" href={`/checagens/${fc.slug}`}>
                Página pública
              </Link>
            )}
          </div>
          <div className="btn-row wrap bo-flow-actions">
              {/* Com o cartão de validação, Editar e Descartar ficam nele, junto das fontes. */}
              {fc.status === "triage" && !showValidate && (
                <>
                  <button className="btn primary" disabled={busy} onClick={async () => (await send("assign")) && toast("Você assumiu esta checagem.")}>
                    Assumir
                  </button>
                  <button className="btn danger" disabled={busy} onClick={() => setPending({ kind: "discard" })}>
                    Descartar
                  </button>
                </>
              )}
              {fc.status === "checking" && canWork && (
                <>
                  <button className="btn" disabled={busy || !dirty} onClick={save}>
                    Salvar rascunho
                  </button>
                  <button
                    className="btn primary"
                    disabled={busy || gaps.length > 0}
                    onClick={async () => (await send("submit", {}, true)) && toast("Enviada para revisão.")}
                  >
                    Enviar para revisão
                  </button>
                  <button className="btn" disabled={busy || dirty} title={dirty ? "Salve antes" : undefined} onClick={async () => (await send("unassign")) && toast("Devolvida à triagem.")}>
                    Devolver à triagem
                  </button>
                  <button className="btn danger" disabled={busy} onClick={() => setPending({ kind: "discard" })}>
                    Descartar
                  </button>
                </>
              )}
              {fc.status === "checking" && !canWork && chief && (
                <button className="btn" disabled={busy} onClick={async () => (await send("assign")) && toast("Você assumiu a checagem.")}>
                  Assumir de {fc.assignee}
                </button>
              )}
              {fc.status === "review" && (
                <>
                  <button
                    className="btn primary"
                    disabled={busy || !publishOk}
                    title={publishOk ? undefined : "Quem checou não pode publicar. Peça a outra pessoa."}
                    onClick={() => setPending({ kind: "publish" })}
                  >
                    Aprovar e publicar
                  </button>
                  <button className="btn" disabled={busy} onClick={() => setPending({ kind: "return" })}>
                    Devolver
                  </button>
                </>
              )}
              {fc.status === "published" && !correcting && (
                <button className="btn" onClick={() => setCorrecting(true)}>
                  Corrigir
                </button>
              )}
              {fc.status === "discarded" && (
                <button className="btn" disabled={busy} onClick={async () => (await send("reopen")) && toast("Reaberta na triagem.")}>
                  Reabrir
                </button>
              )}
          </div>
        </div>
        <div className="bo-flow-note">
          {showValidate ? (
            <p className="hint">Rascunho da IA pronto. Abra uma fonte ou o post original, confira e valide no cartão.</p>
          ) : (
            <StatusNotice fc={fc} me={me} mine={mine} chief={chief} publishOk={publishOk} />
          )}
          {fc.status === "checking" && canWork && gaps.length > 0 && <p className="hint">Para enviar à revisão faltam: {gaps.join(", ")}.</p>}
        </div>
      </div>

      {conflict && (
        <div className="conn-error bo-conflict" role="alert">
          <strong>Outra pessoa salvou antes de você.</strong> Suas edições não foram enviadas e nada foi sobrescrito.
          <span className="btn-row wrap">
            <button className="btn small" onClick={() => adopt(conflict)}>
              Carregar a versão atual (descarta o que você digitou)
            </button>
            <button
              className="btn small"
              onClick={() => {
                setDetail(conflict);
                setConflict(null);
              }}
            >
              Manter o meu texto e continuar sobre a versão atual
            </button>
          </span>
        </div>
      )}

      <div className="bo-desk">
        {/* ------------------------------------------------------------ ocorrências */}
        <section className="bo-col" aria-label="Ocorrências">
          <h2 className="h3">
            Ocorrências <span className="tab-count">{detail.occurrences.length}</span>
          </h2>
          <p className="claim bo-claim">
            <span className="label">Afirmação</span>
            {fc.claim}
          </p>
          {detail.person && (
            <p className="person bo-person" style={{ ["--cand" as string]: detail.person.color ?? undefined }}>
              <span className="swatch" aria-hidden="true" />
              {detail.person.name}
              {detail.person.party && <span className="muted"> · {detail.person.party}</span>}
            </p>
          )}
          {detail.occurrences.length === 0 && <p className="empty">Sem ocorrências ligadas.</p>}
          <ul className="cards">
            {detail.occurrences.map((o) => (
              <Occurrence key={o.id} o={o} onOpen={() => setCheckedSource(true)} />
            ))}
          </ul>
        </section>

        {/* ------------------------------------------------------------ editor: rascunho da IA, checagem, nota */}
        <section className="bo-col" aria-label="Editor">
          {/* ---------------------------------------------------------- IA */}
          {quickOk && blocker && (
            <p className="hint bo-validate-off" role="status">
              Validação rápida indisponível: {blocker}
            </p>
          )}
          {showValidate && (
            <div className="box bo-validate">
              <h2 className="h3">Validar rascunho da IA</h2>
              <p className="row-gap">
                <VerdictPill verdict={fc.ai_verdict} extra={fc.ai_confidence != null ? `confiança ${Math.round(fc.ai_confidence * 100)}%` : undefined} />
              </p>
              <label className="field">
                <span>Título</span>
                <input value={cardTitle} onChange={(e) => setTitleDraft(e.target.value)} maxLength={LIMITS.headline} />
                <small>{cardTitle.length}/{LIMITS.headline}. Frase da conclusão, como o público vai ler.</small>
              </label>
              {fc.ai_explanation && <p className="explanation">{fc.ai_explanation}</p>}
              {fc.ai_parts.length > 0 && (
                <>
                  <h3 className="label">Fatos atômicos</h3>
                  <ul className="bo-parts">
                    {fc.ai_parts.map((p, i) => (
                      <li key={i}>
                        <VerdictPill verdict={p.verdict} /> {p.fact}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <h3 className="label">Fontes citadas</h3>
              <ul className="bo-links">
                {fc.ai_sources.map((s, i) => {
                  const href = safeHref(s.url);
                  return (
                    <li key={i}>
                      {href ? (
                        <a href={href} target="_blank" rel="noopener noreferrer nofollow" onClick={() => setCheckedSource(true)}>
                          {s.title || s.url}
                        </a>
                      ) : (
                        <span>{s.title || s.url}</span>
                      )}
                    </li>
                  );
                })}
              </ul>
              <div className="btn-row wrap">
                <button className="btn primary" disabled={busy || !checkedSource || !cardTitle.trim()} onClick={() => setPending({ kind: "validate" })}>
                  Validar e publicar
                </button>
                <button className="btn" disabled={busy} onClick={editFirst}>
                  Editar antes de publicar
                </button>
                <button className="btn danger" disabled={busy} onClick={() => setPending({ kind: "discard" })}>
                  Descartar
                </button>
              </div>
              {(!checkedSource || !cardTitle.trim()) && (
                <p className="hint bo-validate-hint">
                  {!checkedSource ? "Abra ao menos uma fonte ou o post original antes de validar." : "Escreva o título antes de validar."}
                </p>
              )}
              <p className="small">
                <button
                  className="btn small"
                  disabled={busy || fc.ai_status === "pending" || fc.ai_status === "checking"}
                  onClick={async () => (await send("recheck")) && toast("Pedido de nova checagem enviado à IA.")}
                >
                  Rechecar com IA
                </button>
              </p>
            </div>
          )}
          {!showValidate && (
          <div className="box bo-ai-box">
            <h2 className="h3">Rascunho da IA</h2>
            {fc.ai_status === "done" && fc.ai_verdict ? (
              <>
                <p className="row-gap">
                  <VerdictPill verdict={fc.ai_verdict} extra={fc.ai_confidence != null ? `confiança ${Math.round(fc.ai_confidence * 100)}%` : undefined} />
                </p>
                {fc.ai_explanation && <p className="explanation">{fc.ai_explanation}</p>}
                {fc.ai_parts.length > 0 && (
                  <>
                    <h3 className="label">Fatos atômicos</h3>
                    <ul className="bo-parts">
                      {fc.ai_parts.map((p, i) => (
                        <li key={i}>
                          <VerdictPill verdict={p.verdict} /> {p.fact}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                {fc.ai_sources.length > 0 && (
                  <>
                    <h3 className="label">Fontes citadas</h3>
                    <ul className="bo-links">
                      {fc.ai_sources.map((s, i) => {
                        const href = safeHref(s.url);
                        return (
                          <li key={i}>
                            {href ? (
                              <a href={href} target="_blank" rel="noopener noreferrer nofollow">
                                {s.title || s.url}
                              </a>
                            ) : (
                              <span>{s.title || s.url}</span>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
              </>
            ) : (
              <p className="muted">
                {fc.ai_status === "error" ? "A IA falhou nesta checagem." : fc.ai_status === "done" ? "A IA não deu veredito." : "A IA ainda está checando…"}
              </p>
            )}
            {fc.ai_status === "error" && fc.ai_error && (
              <p className="small bo-ai-error" role="status">
                <span className="label">Erro da IA</span> {fc.ai_error}
              </p>
            )}
            <div className="btn-row wrap">
              <button className="btn small" disabled={!editable || !fc.ai_verdict} onClick={useDraft} title={editable ? undefined : "Assuma a checagem para editar"}>
                Usar rascunho
              </button>
              <button
                className="btn small"
                disabled={busy || fc.status === "discarded" || fc.ai_status === "pending" || fc.ai_status === "checking"}
                onClick={async () => (await send("recheck")) && toast("Pedido de nova checagem enviado à IA.")}
              >
                Rechecar com IA
              </button>
            </div>
          </div>
          )}

          {/* Validando, o formulário só voltaria desabilitado e repetido: aparece em "Editar antes de publicar". */}
          <div className="box bo-editor" hidden={showValidate}>
            <h2 className="h3">Checagem</h2>
            <fieldset className="bo-fieldset" disabled={!editable}>
              <label className="field">
                <span>Afirmação checada</span>
                <textarea value={form.claim} onChange={(e) => setField("claim", e.target.value)} maxLength={LIMITS.claim} rows={2} />
              </label>

              <div className="field">
                <span id="verdict-label">Veredito</span>
                <div className="bo-verdicts" role="radiogroup" aria-labelledby="verdict-label">
                  {VERDICT_ORDER.map((v) => (
                    <label key={v} className={`bo-verdict-opt verdict v-${v}${form.verdict === v ? " is-on" : ""}`}>
                      <input type="radio" name="verdict" checked={form.verdict === v} onChange={() => setField("verdict", v as Verdict)} />
                      {VERDICT_LABEL[v]}
                    </label>
                  ))}
                </div>
                <small className="bo-legend">
                  {VERDICT_ORDER.map((v) => (
                    <span key={v}>
                      <strong>{VERDICT_LABEL[v]}:</strong> {VERDICT_HELP[v]}{" "}
                    </span>
                  ))}
                </small>
              </div>

              <label className="field">
                <span>Título curto</span>
                <input value={form.headline ?? ""} onChange={(e) => setField("headline", e.target.value)} maxLength={LIMITS.headline} />
                <small>{(form.headline ?? "").length}/{LIMITS.headline}. Frase da conclusão, como o público vai ler.</small>
              </label>
              <label className="field">
                <span>Explicação</span>
                <textarea value={form.explanation ?? ""} onChange={(e) => setField("explanation", e.target.value)} maxLength={LIMITS.explanation} rows={8} />
                <small>{(form.explanation ?? "").length}/{LIMITS.explanation}</small>
              </label>
              <label className="field">
                <span>Tema</span>
                <input value={form.topic ?? ""} onChange={(e) => setField("topic", e.target.value)} maxLength={LIMITS.topic} />
              </label>

              <SourcesEditor sources={form.sources} disabled={!editable} onChange={(s) => setField("sources", s)} />
            </fieldset>

            {fc.status === "published" && correcting && (
              <div className="bo-correction">
                <label className="field">
                  <span>Nota pública da correção (obrigatória, aparece na página)</span>
                  <textarea value={publicNote} onChange={(e) => setPublicNote(e.target.value)} maxLength={500} rows={3} />
                  <small>
                    {publicNote.length}/500. Mudar o veredito exige esta nota. {dirty ? "" : "Edite algum campo acima."}
                  </small>
                </label>
                <div className="btn-row wrap">
                  <button
                    className="btn primary"
                    disabled={busy || !dirty || !publicNote.trim() || gaps.length > 0}
                    onClick={async () => {
                      if (await send("correct", { note: publicNote.trim() }, true)) {
                        setCorrecting(false);
                        setPublicNote("");
                        toast("Correção publicada.");
                      }
                    }}
                  >
                    Publicar correção
                  </button>
                  <button
                    className="btn"
                    onClick={() => {
                      setCorrecting(false);
                      setPublicNote("");
                      setForm(fieldsOf(detail));
                    }}
                  >
                    Cancelar
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* ---------------------------------------------------------- nota interna */}
          <div className="box">
            <label className="field">
              <span>Nota interna (só a redação vê)</span>
              <textarea value={internalNote} onChange={(e) => setInternalNote(e.target.value)} maxLength={LIMITS.note} rows={2} />
            </label>
            <div className="btn-row">
              <button
                className="btn small"
                disabled={busy || !internalNote.trim()}
                onClick={async () => {
                  if (await send("note", { note: internalNote.trim() })) {
                    setInternalNote("");
                    toast("Nota registrada.");
                  }
                }}
              >
                Registrar nota
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* ---------------------------------------------------------- trilha */}
      <section className="section" aria-label="Trilha de auditoria">
        <h2 className="h3">Trilha de auditoria</h2>
        <ol className="bo-events">
          {detail.events.map((e) => (
            <li key={e.id} className={e.public ? "is-public" : undefined}>
              <span className="bo-ev-when">{fmtDateTime(e.created_at)}</span>
              <span className="bo-ev-body">
                <strong>{e.actor}</strong> · {EVENT_LABEL[e.kind] ?? e.kind}
                {e.public && <span className="tag bo-public-tag">pública</span>}
                {e.note && <span className="bo-ev-note">{e.note}</span>}
                <DiffSummary diff={e.diff} kind={e.kind} />
              </span>
            </li>
          ))}
        </ol>
      </section>

      {pending?.kind === "discard" && (
        <PromptDialog
          title="Descartar checagem"
          label="Motivo do descarte"
          confirmLabel="Descartar"
          danger
          onCancel={() => setPending(null)}
          onConfirm={async (t) => {
            if (await send("discard", { note: t })) {
              setPending(null);
              toast("Checagem descartada.");
            }
          }}
        />
      )}
      {pending?.kind === "return" && (
        <PromptDialog
          title="Devolver para checagem"
          label="O que precisa mudar? (obrigatório)"
          maxLength={LIMITS.note}
          confirmLabel="Devolver"
          onCancel={() => setPending(null)}
          onConfirm={async (t) => {
            if (await send("return", { note: t })) {
              setPending(null);
              toast("Devolvida com a sua nota.");
            }
          }}
        />
      )}
      {pending?.kind === "validate" && (
        <PromptDialog
          title="Validar e publicar"
          label={`Publicar com o veredito ${fc.ai_verdict ? VERDICT_LABEL[fc.ai_verdict] : ""}? Nota (opcional).`}
          hint="Vai ao ar agora, com o título, a explicação e as fontes da IA. A trilha registra que você validou o rascunho."
          required={false}
          maxLength={LIMITS.note}
          confirmLabel="Publicar"
          onCancel={() => setPending(null)}
          onConfirm={(t) => validate(t)}
        />
      )}
      {pending?.kind === "publish" && (
        <PromptDialog
          title="Aprovar e publicar"
          label={mine ? "Nota (opcional). Você é chefe: a publicação sem segunda pessoa será registrada." : "Nota de aprovação (opcional)"}
          required={false}
          maxLength={LIMITS.note}
          confirmLabel="Publicar"
          onCancel={() => setPending(null)}
          onConfirm={async (t) => {
            if (await send("publish", t ? { note: t } : {})) {
              setPending(null);
              toast("Checagem publicada.");
            }
          }}
        />
      )}
    </div>
  );
}

const EVENT_LABEL: Record<string, string> = {
  created: "criada",
  ai_checked: "checada pela IA",
  matched: "ligada a uma checagem existente",
  assigned: "atribuição",
  unassigned: "devolvida à triagem",
  reopened: "reaberta",
  recheck: "nova checagem da IA pedida",
  edited: "editada",
  submitted: "enviada para revisão",
  returned: "devolvida",
  published: "publicada",
  corrected: "correção publicada",
  discarded: "descartada",
  merged: "juntada",
  note: "nota",
};
const FIELD_LABEL: Record<string, string> = {
  claim: "afirmação",
  topic: "tema",
  verdict: "veredito",
  headline: "título",
  explanation: "explicação",
  sources: "fontes",
};

function DiffSummary({ diff, kind }: { diff: Record<string, unknown> | null; kind: string }) {
  if (!diff) return null;
  if (kind === "published" && typeof diff === "object") {
    if (diff.validated) return <span className="bo-ev-diff">Validada a partir do rascunho da IA ({diff.headline_edited ? "título editado" : "título da IA mantido"}).</span>;
    return diff.self_published ? <span className="bo-ev-diff">Publicada pela mesma pessoa que checou (chefe).</span> : <span className="bo-ev-diff">Checou: {String(diff.assignee)}. Revisou e publicou: {String(diff.reviewer)}.</span>;
  }
  // o worker de redes grava ai_checked com o resultado ({ verdict, sources: n, parts: n }), não com pares [antes, depois]
  if (kind === "ai_checked") {
    const v = typeof diff.verdict === "string" ? VERDICT_LABEL[diff.verdict as Verdict] : undefined;
    const n = typeof diff.sources === "number" ? diff.sources : null;
    if (!v && n === null) return null;
    return <span className="bo-ev-diff">{v ? `veredito da IA: ${v}. ` : ""}{n !== null ? `${n} fonte(s).` : ""}</span>;
  }
  const keys = Object.keys(diff).filter((k) => k in FIELD_LABEL && Array.isArray(diff[k]) && (diff[k] as unknown[]).length === 2);
  if (keys.length === 0) return null;
  return (
    <span className="bo-ev-diff">
      {keys.map((k) => {
        const [a, b] = diff[k] as [unknown, unknown];
        if (k === "verdict") return <span key={k}>veredito: {a ? VERDICT_LABEL[a as Verdict] : "—"} → {b ? VERDICT_LABEL[b as Verdict] : "—"}. </span>;
        return <span key={k}>{FIELD_LABEL[k]} alterado. </span>;
      })}
    </span>
  );
}

function StatusNotice({ fc, me, mine, chief, publishOk }: { fc: Detail["fact_check"]; me: BackofficeCtx["me"]; mine: boolean; chief: boolean; publishOk: boolean }) {
  if (fc.status === "checking" && !mine && !chief) return <p className="conn-error">Esta checagem está com {fc.assignee}. Você só pode ler, anotar e pedir nova checagem à IA.</p>;
  if (fc.status === "review" && !publishOk) return <p className="conn-error">Você fez esta checagem. Outra pessoa da redação precisa aprovar e publicar (ou devolver com nota).</p>;
  if (fc.status === "review" && fc.assignee === me.name && chief) return <p className="conn-error">Você é chefe e checou esta: pode publicar sozinho, e a trilha registra que não houve segunda pessoa.</p>;
  if (fc.status === "review") return <p className="hint">Em revisão. Leia a explicação e as fontes antes de aprovar; se faltar algo, devolva com nota.</p>;
  if (fc.status === "discarded") return <p className="conn-error">Descartada: {fc.discard_reason}</p>;
  if (fc.status === "triage") return <p className="hint">Na triagem. Assuma para poder editar.</p>;
  return null;
}

function SourcesEditor({ sources, disabled, onChange }: { sources: Source[]; disabled: boolean; onChange: (s: Source[]) => void }) {
  const set = (i: number, patch: Partial<Source>) => onChange(sources.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return (
    <div className="field">
      <span>Fontes</span>
      {sources.length === 0 && <small>Nenhuma fonte ainda.</small>}
      <ul className="bo-sources">
        {sources.map((s, i) => {
          const badUrl = s.url.trim() !== "" && !isHttpUrl(s.url.trim());
          return (
            <li key={i}>
              <input aria-label={`Título da fonte ${i + 1}`} placeholder="Título (ex.: IBGE, PIB do 4º trimestre)" value={s.title} maxLength={LIMITS.sourceTitle} onChange={(e) => set(i, { title: e.target.value })} />
              <input
                aria-label={`URL da fonte ${i + 1}`}
                aria-invalid={badUrl}
                placeholder="https://…"
                value={s.url}
                inputMode="url"
                onChange={(e) => set(i, { url: e.target.value })}
              />
              <button type="button" className="btn small" disabled={disabled} onClick={() => onChange(sources.filter((_, j) => j !== i))} aria-label={`Remover a fonte ${i + 1}`}>
                Remover
              </button>
              {badUrl && <small className="bo-bad-url">URL inválida: use um endereço http(s) completo.</small>}
            </li>
          );
        })}
      </ul>
      <div className="btn-row">
        <button type="button" className="btn small" disabled={disabled || sources.length >= LIMITS.sources} onClick={() => onChange([...sources, { title: "", url: "" }])}>
          + Adicionar fonte
        </button>
      </div>
    </div>
  );
}

function Highlighted({ text, quote }: { text: string; quote: string }) {
  return (
    <>
      {splitHighlight(text, quote).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
    </>
  );
}

function safeHref(u: string | null): string | null {
  return u && /^https?:\/\//i.test(u) ? u : null;
}

/** `onOpen`: avisa que a pessoa abriu o post original ou o arquivo (a validação rápida exige isso). Não bloqueia a navegação. */
function Occurrence({ o, onOpen }: { o: DeskOccurrence; onOpen?: () => void }) {
  const isDebate = o.platform === "debate";
  const label = o.platform ? (isDebate ? "Debate" : PLATFORM_LABELS[o.platform as keyof typeof PLATFORM_LABELS] ?? o.platform) : "Origem desconhecida";
  const m = (o.metrics ?? {}) as Record<string, number>;
  const metrics = (["views", "likes", "shares", "comments"] as const).filter((k) => typeof m[k] === "number");
  const metricLabel = { views: "visualizações", likes: "curtidas", shares: "compartilhamentos", comments: "comentários" } as const;
  const url = safeHref(o.url);
  const archive = safeHref(o.archive_url);
  return (
    <li className="card bo-occ">
      <div className="card-head">
        <span className="row-gap">
          <span className="tag">{label}</span>
          {o.deleted_at && <span className="tag bo-deleted">apagado pelo autor</span>}
          {o.edited_at && <span className="tag">editado</span>}
        </span>
        <span className="small muted">{fmtDateTime(o.posted_at)}</span>
      </div>
      <blockquote className="quote bo-post">
        <Highlighted text={o.text || o.quote} quote={o.quote} />
      </blockquote>
      {o.text && !o.text.toLowerCase().includes(o.quote.trim().toLowerCase()) && (
        <p className="small">
          <span className="label">Trecho</span>
          <mark>{o.quote}</mark>
        </p>
      )}
      {o.transcript && (
        <details className="bo-transcript">
          <summary>Transcrição</summary>
          <p>
            <Highlighted text={o.transcript} quote={o.quote} />
          </p>
        </details>
      )}
      {metrics.length > 0 && (
        <p className="small muted">
          {metrics.map((k) => `${fmtCompact(m[k])} ${metricLabel[k]}`).join(" · ")}
        </p>
      )}
      <div className="btn-row wrap">
        {url && (
          <a className="btn small" href={url} target="_blank" rel="noopener noreferrer nofollow" onClick={onOpen}>
            Original
          </a>
        )}
        {archive && (
          <a className="btn small" href={archive} target="_blank" rel="noopener noreferrer nofollow" onClick={onOpen}>
            Arquivo
          </a>
        )}
        {isDebate && o.debate_slug && (
          <Link className="btn small" href={`/d/${o.debate_slug}${o.debate_claim_id != null ? `?c=${o.debate_claim_id}` : ""}`}>
            {o.debate_title ?? "Debate"}
            {o.debate_seconds != null ? ` · ${fmtTime(o.debate_seconds)}` : ""}
          </Link>
        )}
      </div>
    </li>
  );
}
