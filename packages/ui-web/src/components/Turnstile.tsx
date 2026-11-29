import { useEffect, useRef } from 'react';

/**
 * Desafio anti-robô do Cloudflare Turnstile (spec 003, REQ-IDN-011): mostrado quando a API responde
 * `identity.turnstile_required`. Usado na entrada do consumidor (W05) e no cadastro de equipe (O01).
 */
declare global {
  interface Window {
    turnstile?: { render: (el: HTMLElement, opts: { sitekey: string; language: string; callback: (token: string) => void }) => void };
  }
}

export function Turnstile({ siteKey, onToken }: { readonly siteKey: string; readonly onToken: (token: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const render = () => ref.current && window.turnstile?.render(ref.current, { sitekey: siteKey, language: 'pt-br', callback: onToken });
    if (window.turnstile) return void render();
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js';
    s.async = true;
    s.onload = render;
    document.head.appendChild(s);
  }, [siteKey, onToken]);
  return <div ref={ref} data-testid="turnstile" />;
}
