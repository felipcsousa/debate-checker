"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ClaimReview, FeedResponse, Turn, V2Response } from "@debate/shared";

/** Mesma chave do painel do editor (EditorAuth): quem já entrou como editor vê a prévia da v2. */
const EDITOR_TOKEN_KEY = "debate_editor_token";

export type V2Status = "idle" | "loading" | "ready" | "unavailable" | "error";

export interface V2State {
  status: V2Status;
  data: V2Response | null;
}

/** Há token do editor neste navegador? Sem ele, a prévia da v2 (antes de publicada) não existe. */
export function hasEditorToken(): boolean {
  return editorToken() !== "";
}

/** Token do editor guardado neste navegador ("" sem ele). */
export function editorToken(): string {
  try {
    return localStorage.getItem(EDITOR_TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

/** O que o `useFeed` já tem da v2 (turnos e revisões mesclados por id) e como entregar a ele a base da prévia. */
export interface V2Feed {
  /** a v2 está publicada para todos (debate.v2_published) */
  published: boolean;
  /** o feed já respondeu pelo menos uma vez */
  loaded: boolean;
  turns: Turn[];
  claimReviews: ClaimReview[];
  apply: (partial: Partial<FeedResponse>) => void;
}

/**
 * Análise v2 do debate. Quem entrega os dados é sempre o feed (`useFeed`): turnos e revisões chegam pelo
 * snapshot e pelo mesmo poll das falas. Com a v2 publicada, nada é buscado aqui (o `useFeed` refaz o snapshot
 * quando a publicação acontece no meio da sessão) e o estado fica "ready" assim que o feed carrega.
 * Só a prévia do editor (v2 ainda não publicada, token neste navegador) busca `/api/debates/<slug>/v2` uma vez
 * e entrega ao feed (`apply`); sem token, ou com token que o servidor não reconhece, o estado é "unavailable".
 * Falha de rede ("error") deixa tentar de novo na próxima vez que `enabled` for ligado.
 */
export function useV2(slug: string, enabled: boolean, feed: V2Feed): V2State {
  const [base, setBase] = useState<V2Status>("idle");
  const started = useRef(false);
  const alive = useRef(true);
  const { apply, published, loaded, turns, claimReviews } = feed;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    if (!enabled || published || started.current) return;
    const token = editorToken();
    if (!token) {
      setBase("unavailable");
      return;
    }
    started.current = true;
    setBase("loading");
    fetch(`/api/debates/${encodeURIComponent(slug)}/v2`, {
      // Revalida sempre: a prévia do editor não pode ficar com a base de minutos atrás.
      cache: "no-cache",
      headers: { "x-editor-token": token },
    })
      .then(async (res): Promise<V2Status> => {
        if (res.status === 404 || res.status === 401) {
          // Pode virar publicada (published muda e o efeito roda de novo) ou o token ser trocado.
          started.current = false;
          return "unavailable";
        }
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as V2Response;
        if (alive.current) apply({ turns: data.turns ?? [], claim_reviews: data.claim_reviews ?? [] });
        return "ready";
      })
      .catch((): V2Status => {
        started.current = false;
        return "error";
      })
      .then((next) => {
        if (alive.current) setBase(next);
      });
  }, [slug, enabled, published, apply]);

  const status: V2Status = !enabled ? "idle" : published ? (loaded ? "ready" : "loading") : base;
  return useMemo<V2State>(
    () => (status === "ready" ? { status, data: { published, turns, claim_reviews: claimReviews } } : { status, data: null }),
    [status, published, turns, claimReviews],
  );
}
