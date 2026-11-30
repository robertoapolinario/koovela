import { createServer } from 'node:http';

/**
 * API pública simulada para o SSR da W07 no E2E e no Lighthouse CI (spec 005, T038/T046): responde
 * `GET /v1/public/{slug}` como o gateway + tenancy responderiam (página, indisponível, 301 e 404).
 */
const PORT = Number(process.env.MOCK_API_PORT ?? 4181);
const branch = (name: string, slug: string | null, address: string) => ({
  branch_id: '0190f0a1-0000-7000-8000-0000000000c1',
  name,
  slug,
  address_display: address,
  public_geo_point: { lat: -23.56, lng: -46.65 },
  timezone: 'America/Sao_Paulo',
  opening_hours_summary: ['seg 09:00–19:00', 'ter 09:00–19:00', 'qua 09:00–19:00', 'qui 09:00–21:00', 'sex 09:00–21:00', 'sáb 08:00–17:00', 'dom fechado'],
});
const PAGES: Record<string, unknown> = {
  'salao-agata': {
    status: 'published',
    business_id: '0190f0a1-0000-7000-8000-0000000000b1',
    name: 'Salão Ágata',
    vertical: { code: 'hair_salon', category: 'Salão', customer_label: 'cliente' },
    description: 'Corte, cor e escova no coração de Pinheiros.',
    logo_url: null,
    cover_url: null,
    price_display: 'public',
    health_deposit: null,
    payment_mode: 'on_site_only',
    branches: [branch('Centro', 'centro', 'R. dos Pinheiros, 870 · Pinheiros, São Paulo/SP'), { ...branch('Jardins', 'jardins', 'Jardins, São Paulo/SP'), branch_id: '0190f0a1-0000-7000-8000-0000000000c2' }],
    og: { title: 'Salão Ágata', image: 'https://cdn.koovela.com/t/x/media/m/1280.webp', city: 'São Paulo/SP' },
  },
  'clinica-sorriso': {
    status: 'published',
    business_id: '0190f0a1-0000-7000-8000-0000000000b2',
    name: 'Clínica Sorriso',
    vertical: { code: 'dentistry', category: 'Odontologia', customer_label: 'paciente' },
    description: '',
    logo_url: null,
    cover_url: null,
    price_display: 'never',
    health_deposit: { amount_cents: 2500, currency: 'BRL' },
    payment_mode: 'on_site_only',
    branches: [branch('Consultório', null, 'Bela Vista, São Paulo/SP')],
    og: { title: 'Clínica Sorriso', image: null, city: 'São Paulo/SP' },
  },
};

createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const m = /^\/v1\/public\/([a-z0-9-]+)$/.exec(url.pathname);
  if (url.pathname === '/v1/health') return res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok","version":"mock","checked_at":"2026-11-30T00:00:00Z","checks":[]}');
  if (!m) return res.writeHead(404).end();
  const slug = m[1] as string;
  const b = url.searchParams.get('branch');
  if (slug === 'slug-antigo') return res.writeHead(301, { location: `/v1/public/salao-agata${b ? `?branch=${b}` : ''}` }).end();
  if (b === 'fechada') return res.writeHead(301, { location: `/v1/public/${slug}` }).end();
  if (slug === 'despublicado') return res.writeHead(200, { 'content-type': 'application/json', 'x-robots-tag': 'noindex' }).end('{"status":"unavailable"}');
  const page = PAGES[slug];
  if (!page) return res.writeHead(404, { 'content-type': 'application/problem+json' }).end('{"status":404}');
  return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(page));
}).listen(PORT, () => console.log(`api simulada em ${PORT}`));
