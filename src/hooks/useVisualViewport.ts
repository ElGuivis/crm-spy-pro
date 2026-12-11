import { useEffect } from "react";

/** Diferença mínima entre a tela e a área visível para considerar o teclado aberto (barra de sugestões não conta). */
const KEYBOARD_MIN_PX = 120;

/**
 * Tela cheia no celular (Atendimentos): publica a área visível de verdade em CSS
 * (`--vv-height`, `--vv-top` e `data-keyboard="open"` no <html>), usada pela classe `app-viewport-shell`.
 *
 * Por quê: no iPhone (sobretudo o app instalado na Tela de Início) o teclado não encolhe o `100dvh`;
 * o sistema empurra a página para cima e, ao fechar, nem sempre devolve. A barra de digitação
 * ficava escondida embaixo do teclado ou fora da tela. A `visualViewport` diz o tamanho real.
 * Escreve direto no estilo (sem estado do React): o evento dispara a cada quadro da animação do teclado.
 */
export function useVisualViewport(enabled: boolean) {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!enabled || !vv) return;
    const root = document.documentElement;
    let frame = 0;

    const apply = () => {
      frame = 0;
      // zoom de pinça também encolhe a área visível: aí não mexe no layout
      if (vv.scale > 1.01) return;
      root.style.setProperty("--vv-height", `${Math.round(vv.height)}px`);
      root.style.setProperty("--vv-top", `${Math.max(0, Math.round(vv.offsetTop))}px`);
      if (root.clientHeight - vv.height > KEYBOARD_MIN_PX) root.dataset.keyboard = "open";
      else delete root.dataset.keyboard;
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(apply);
    };

    apply();
    vv.addEventListener("resize", schedule, { passive: true });
    vv.addEventListener("scroll", schedule, { passive: true });
    return () => {
      if (frame) cancelAnimationFrame(frame);
      vv.removeEventListener("resize", schedule);
      vv.removeEventListener("scroll", schedule);
      root.style.removeProperty("--vv-height");
      root.style.removeProperty("--vv-top");
      delete root.dataset.keyboard;
    };
  }, [enabled]);
}
