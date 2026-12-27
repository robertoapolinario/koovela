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

const CATALOGS: Record<string, unknown> = {
  'salao-agata': {
    price_display: 'public',
    groups: [
      {
        name: 'Cabelos',
        items: [
          {
            kind: 'service',
            id: '0190f0a1-0000-7000-8000-0000000000e1',
            name: 'Corte feminino',
            duration_min: 45,
            price: { amount_cents: 8000, currency: 'BRL' },
            price_kind: 'fixed',
            photos: [],
          },
          {
            kind: 'service',
            id: '0190f0a1-0000-7000-8000-0000000000e2',
            name: 'Escova modelada',
            duration_min: 40,
            price: { amount_cents: 6000, currency: 'BRL' },
            price_kind: 'from',
            photos: [],
          },
        ],
      },
      {
        name: 'Combos',
        items: [
          {
            kind: 'combo',
            id: '0190f0a1-0000-7000-8000-0000000000a1',
            name: 'Corte + Escova',
            duration_min: 90,
            price: { amount_cents: 12000, currency: 'BRL' },
            price_kind: 'fixed',
            savings: { amount_cents: 2000, currency: 'BRL' },
            photos: [],
          },
        ],
      },
      {
        name: 'Pacotes de sessões',
        items: [
          {
            kind: 'package',
            id: '0190f0a1-0000-7000-8000-0000000000a3',
            name: '5 Escovas',
            duration_min: 40,
            price: { amount_cents: 25000, currency: 'BRL' },
            price_kind: 'fixed',
            price_per_session: { amount_cents: 5000, currency: 'BRL' },
            savings: { amount_cents: 5000, currency: 'BRL' },
            sessions: 5,
            validity_days: 90,
            sell_channel: 'online_and_on_site',
            photos: [],
          },
        ],
      },
    ],
  },
  'clinica-sorriso': {
    price_display: 'never',
    groups: [
      {
        name: 'Consultas',
        items: [
          {
            kind: 'service',
            id: '0190f0a1-0000-7000-8000-0000000000e9',
            name: 'Avaliação odontológica',
            duration_min: 45,
            photos: [],
          },
        ],
      },
    ],
  },
};

const ITEMS: Record<string, unknown> = {
  'salao-agata/service/0190f0a1-0000-7000-8000-0000000000e1': {
    kind: 'service',
    id: '0190f0a1-0000-7000-8000-0000000000e1',
    name: 'Corte feminino',
    duration_min: 45,
    price: { amount_cents: 8000, currency: 'BRL' },
    price_kind: 'fixed',
    photos: [],
    price_display: 'public',
    description: 'Corte personalizado com lavagem.',
    branches: [{ branch_id: '0190f0a1-0000-7000-8000-0000000000c1', name: 'Centro', slug: 'centro' }],
  },
  'salao-agata/package/0190f0a1-0000-7000-8000-0000000000a3': {
    kind: 'package',
    id: '0190f0a1-0000-7000-8000-0000000000a3',
    name: '5 Escovas',
    duration_min: 40,
    price: { amount_cents: 25000, currency: 'BRL' },
    price_kind: 'fixed',
    price_per_session: { amount_cents: 5000, currency: 'BRL' },
    savings: { amount_cents: 5000, currency: 'BRL' },
    sessions: 5,
    validity_days: 90,
    sell_channel: 'online_and_on_site',
    photos: [],
    price_display: 'public',
    description: 'Pacote com 5 escovas válidas em todas as unidades.',
    branches: [{ branch_id: '0190f0a1-0000-7000-8000-0000000000c1', name: 'Centro', slug: 'centro' }],
    refund_rule: 'proportional_unused',
    refund_fee: null,
  },
  'clinica-sorriso/service/0190f0a1-0000-7000-8000-0000000000e9': {
    kind: 'service',
    id: '0190f0a1-0000-7000-8000-0000000000e9',
    name: 'Avaliação odontológica',
    duration_min: 45,
    photos: [],
    price_display: 'never',
    description: 'Avaliação clínica completa.',
    branches: [{ branch_id: '0190f0a1-0000-7000-8000-0000000000c1', name: 'Consultório', slug: null }],
  },
};

// Spec 016 (US2): o Studio Bela mostra avaliações, o Studio Novo ainda tem poucas; os outros, nenhuma (404, função desligada).
const RATED_PRO = '01950000-0000-7000-8000-000000000092';
const NEW_PRO = '01950000-0000-7000-8000-000000000093';
const rating = (average: number | null, count_12m: number) => ({ average, count_12m });
const review = (n: number, over: Record<string, unknown> = {}) => ({
  review_id: `01950000-0000-7000-8000-0000000003${String(n).padStart(2, '0')}`,
  rating: 5,
  tags: ['result'],
  comment: `Comentário ${n}`,
  author_display: 'Ana S.',
  service_month: '2026-11',
  item_id: '0190f0a1-0000-7000-8000-0000000000a1',
  professional_id: RATED_PRO,
  edited: false,
  ...over,
});
const RATINGS: Record<string, unknown> = {
  'studio-bela': {
    visible: true,
    business: rating(4.9, 127),
    branches: [{ branch_id: '0190f0a1-0000-7000-8000-0000000000c1', ...rating(4.9, 120) }, { branch_id: '0190f0a1-0000-7000-8000-0000000000c2', ...rating(null, 2) }],
    professionals: [{ professional_id: RATED_PRO, ...rating(4.9, 86) }, { professional_id: NEW_PRO, ...rating(null, 2) }],
  },
  'studio-novo': { visible: true, business: rating(null, 4), branches: [], professionals: [] },
  'clinica-sorriso': { visible: false, business: rating(null, 0), branches: [], professionals: [] },
};
const REVIEWS: Record<string, unknown> = {
  'studio-bela?': { summary: rating(4.9, 127), items: [review(1), review(2, { rating: 4, author_display: 'cliente Koovela', edited: true, professional_id: null })], next_cursor: 'c2' },
  'studio-bela?c2': { summary: rating(4.9, 127), items: [review(3)], next_cursor: null },
  'studio-novo?': { summary: rating(null, 4), items: [review(4)], next_cursor: null },
};
for (const slug of ['studio-bela', 'studio-novo']) {
  PAGES[slug] = { ...(PAGES['salao-agata'] as object), name: slug === 'studio-bela' ? 'Studio Bela' : 'Studio Novo' };
  CATALOGS[slug] = CATALOGS['salao-agata'];
}
const TEAM = [
  { professional_id: RATED_PRO, display_name: 'Júlia Ramos', specialties: ['Cabelo'] },
  { professional_id: NEW_PRO, display_name: 'Bia Nova', specialties: ['Unhas'] },
].map((p) => ({ ...p, photo_url: null, bio: null, branch_ids: ['0190f0a1-0000-7000-8000-0000000000c1'], council: null, registration_number: null, registration_uf: null }));

createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (url.pathname === '/v1/health') return res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok","version":"mock","checked_at":"2026-11-30T00:00:00Z","checks":[]}');

  const reviewsMatch = /^\/v1\/public\/([a-z0-9-]+)\/(ratings|reviews)$/.exec(url.pathname);
  if (reviewsMatch) {
    const s = reviewsMatch[1] as string;
    const body = reviewsMatch[2] === 'ratings' ? RATINGS[s] : REVIEWS[`${s}?${url.searchParams.get('cursor') ?? ''}`];
    return res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? { status: 404 }));
  }

  const itemMatch = /^\/v1\/public\/([a-z0-9-]+)\/catalog\/items\/(service|combo|package)\/([0-9a-f-]+)$/.exec(url.pathname);
  if (itemMatch) {
    const item = ITEMS[`${itemMatch[1]}/${itemMatch[2]}/${itemMatch[3]}`];
    if (!item) return res.writeHead(404, { 'content-type': 'application/problem+json' }).end('{"status":404}');
    return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(item));
  }

  const prosMatch = /^\/v1\/public\/([a-z0-9-]+)\/professionals$/.exec(url.pathname);
  if (prosMatch) {
    const s = prosMatch[1] as string;
    if (s === 'clinica-sorriso') {
      return res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          items: [
            {
              professional_id: '01950000-0000-7000-8000-000000000091',
              display_name: 'Dra. Helena Costa',
              photo_url: null,
              bio: 'Ortodontia clínica',
              specialties: ['Ortodontia'],
              branch_ids: ['0190f0a1-0000-7000-8000-0000000000c1'],
              council: 'CRO',
              registration_number: '12345',
              registration_uf: 'SP',
            },
          ],
        }),
      );
    }
    if (s === 'studio-bela') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ items: TEAM }));
    if (s === 'salao-agata') {
      return res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          items: [
            {
              professional_id: '01950000-0000-7000-8000-000000000092',
              display_name: 'Camila Manicure',
              photo_url: null,
              bio: 'Esmaltação em gel',
              specialties: ['Gel'],
              branch_ids: ['0190f0a1-0000-7000-8000-0000000000b1'],
              council: null,
              registration_number: null,
              registration_uf: null,
            },
          ],
        }),
      );
    }
    return res.writeHead(200, { 'content-type': 'application/json' }).end('{"items":[]}');
  }

  const catMatch = /^\/v1\/public\/([a-z0-9-]+)\/catalog$/.exec(url.pathname);
  if (catMatch) {
    const cat = CATALOGS[catMatch[1] as string];
    if (!cat) return res.writeHead(404, { 'content-type': 'application/problem+json' }).end('{"status":404}');
    return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(cat));
  }

  const m = /^\/v1\/public\/([a-z0-9-]+)$/.exec(url.pathname);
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
