import { useEffect, useState, type ReactNode } from 'react';
import { t } from '@koovela/i18n';
import { webFlags, type ClientFlags, type FlagsFetcher } from '@koovela/platform-flags/client';
import { FlagsProvider, useFlag } from '@koovela/platform-flags/react';
import { evaluateFlagsForClient } from '@koovela/sdk/backoffice';

/**
 * Flags na web (spec 004, T037/T039): `GET /v1/flags` pelo SDK gerado, com `ETag`; a página de um
 * estabelecimento informa o slug (o tenant é resolvido na borda, nunca mandado pelo cliente).
 */
export function sdkFlagsFetcher(slug?: () => string | undefined): FlagsFetcher {
  return async (etag) => {
    const s = slug?.();
    const r = await evaluateFlagsForClient(s ? { slug: s } : undefined, etag ? { headers: { 'if-none-match': etag } } : undefined);
    // O contrato declara o 304 sem corpo; o tipo gerado não o inclui na união.
    if ((r.status as number) === 304) return { status: 304 };
    if (r.status !== 200) throw new Error(`flags indisponíveis (${String(r.status)})`);
    return { status: 200, etag: r.headers.get('etag') ?? undefined, body: r.data };
  };
}

/** Liga as flags da superfície; no servidor (SSR) valem os valores seguros. */
export function WebFlags({ children, slug }: { readonly children: ReactNode; readonly slug?: () => string | undefined }) {
  const [flags] = useState<ClientFlags | null>(() => (typeof window === 'undefined' ? null : webFlags(sdkFlagsFetcher(slug))));
  useEffect(() => {
    void flags?.start();
    return () => flags?.stop();
  }, [flags]);
  return flags ? (
    <FlagsProvider flags={flags}>
      <ExampleBanner />
      {children}
    </FlagsProvider>
  ) : (
    <>{children}</>
  );
}

/** Faixa de exemplo atrás de `platform.example_banner` (T039; valida a propagação por tenant). */
export function ExampleBanner() {
  const on = useFlag('platform.example_banner');
  if (!on) return null;
  return (
    <aside className="kv-example-banner" role="note" data-testid="example-banner">
      {t('flags.example_banner')}
    </aside>
  );
}
