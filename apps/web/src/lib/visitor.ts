"use client";

import { VISITOR_ID_RE } from "./audience";

const VISITOR_KEY = "dc-visitor";
let memoryVisitor: string | undefined;

/** Id anônimo e estável por navegador (presença, torcida e chat). */
export function visitorId(): string {
  try {
    const saved = localStorage.getItem(VISITOR_KEY);
    if (saved && VISITOR_ID_RE.test(saved)) return saved;
    const id = (memoryVisitor ??= crypto.randomUUID());
    localStorage.setItem(VISITOR_KEY, id);
    return id;
  } catch {
    return (memoryVisitor ??= crypto.randomUUID());
  }
}
