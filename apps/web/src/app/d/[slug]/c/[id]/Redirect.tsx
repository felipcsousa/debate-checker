"use client";

import { useEffect } from "react";

/** Leva humanos para a página do debate; crawlers não executam JS e ficam com as tags OG. */
export function Redirect({ to }: { to: string }) {
  useEffect(() => {
    window.location.replace(to);
  }, [to]);
  return null;
}
