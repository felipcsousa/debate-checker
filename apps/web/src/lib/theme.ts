/** Tema do site: claro por padrão, escuro quando o visitante escolhe (guardado no localStorage). */

export type Theme = "light" | "dark";

export const THEME_KEY = "dc-theme";

/** Cor da barra do navegador em cada tema (espelha --pv-bg / --bg). */
export const THEME_COLOR: Record<Theme, string> = { light: "#f4f3ee", dark: "#0f0f0e" };

/**
 * Roda inline no <head>, antes da pintura: aplica o tema guardado em <html data-theme>.
 * localStorage pode lançar (modo privado, cookies bloqueados): cai no claro.
 */
export const THEME_BOOT_SCRIPT = `(function(){var t="light";try{if(localStorage.getItem("${THEME_KEY}")==="dark")t="dark"}catch(e){}var d=document.documentElement;d.setAttribute("data-theme",t);d.style.colorScheme=t})();`;

export function readTheme(): Theme {
  if (typeof document === "undefined") return "light";
  return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
}

/** Pinta o tema no <html> e na cor da barra do navegador, sem guardar nada. */
function paintTheme(t: Theme) {
  const d = document.documentElement;
  d.setAttribute("data-theme", t);
  d.style.colorScheme = t;
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", THEME_COLOR[t]));
}

/** Escolha do visitante: pinta e guarda no localStorage. */
export function applyTheme(t: Theme) {
  paintTheme(t);
  try {
    localStorage.setItem(THEME_KEY, t);
  } catch {
    /* sem armazenamento: vale só nesta visita */
  }
}

/** Tema só visual (ex.: Modo TV): não toca no localStorage; quem chamou restaura com outro paintTheme. */
export function previewTheme(t: Theme) {
  paintTheme(t);
}
