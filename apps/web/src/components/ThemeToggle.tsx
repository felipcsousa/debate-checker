"use client";

import { useEffect, useState } from "react";
import { THEME_COLOR, applyTheme, readTheme, type Theme } from "@/lib/theme";

/**
 * Alterna escuro (padrão) / claro. O rótulo nomeia a ação: no escuro oferece "Tema claro" (e vice-versa).
 * Os dois ícones vão no HTML e o CSS mostra o certo pelo
 * <html data-theme>, então o servidor (que não sabe o tema) não causa divergência de hidratação.
 */
export function ThemeToggle({ className = "theme-toggle" }: { className?: string }) {
  const [theme, setTheme] = useState<Theme>("dark");

  useEffect(() => {
    const t = readTheme();
    setTheme(t);
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", THEME_COLOR[t]));
  }, []);

  const dark = theme === "dark";
  return (
    <button
      type="button"
      className={className}
      aria-label={dark ? "Tema claro" : "Tema escuro"}
      title={dark ? "Mudar para o tema claro" : "Mudar para o tema escuro"}
      onClick={() => {
        const next: Theme = readTheme() === "dark" ? "light" : "dark";
        applyTheme(next);
        setTheme(next);
      }}
    >
      <svg className="tt-moon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" />
      </svg>
      <svg className="tt-sun" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" focusable="false">
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" />
      </svg>
    </button>
  );
}
