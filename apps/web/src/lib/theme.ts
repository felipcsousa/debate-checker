/**
 * Tema do site: ESCURO por padrão (debate é de noite, TV na sala escura, celular como segunda tela);
 * o visitante escolhe o claro ("papel") no alternador e a escolha fica no localStorage.
 * O painel do editor (/editor) segue claro por padrão: ver THEME_BOOT_SCRIPT.
 */

export type Theme = "light" | "dark";

export const THEME_KEY = "dc-theme";

/** Cor da barra do navegador em cada tema (espelha --pv-bg em styles/public/tokens.css). */
export const THEME_COLOR: Record<Theme, string> = { light: "#f2f3f4", dark: "#121314" };

/**
 * Roda inline no <head>, antes da pintura: aplica o tema guardado em <html data-theme>.
 * Sem escolha guardada: escuro no site público e claro em /editor (o painel da redação não muda
 * de aparência; só segue a escolha explícita guardada). localStorage pode lançar (modo privado,
 * cookies bloqueados): cai no padrão da rota.
 */
export const THEME_BOOT_SCRIPT = `(function(){var t=/^\\/editor(\\/|$)/.test(location.pathname)?"light":"dark";try{var s=localStorage.getItem("${THEME_KEY}");if(s==="light"||s==="dark")t=s}catch(e){}var d=document.documentElement;d.setAttribute("data-theme",t);d.style.colorScheme=t})();`;

export function readTheme(): Theme {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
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
