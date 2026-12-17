// @vitest-environment jsdom
import axe from 'axe-core';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { ICON_PATHS } from '@koovela/design-tokens/icons';
import { allKeys } from '@koovela/i18n';
import { currentItem, groupBySection, navigation, navItems, SidebarLayout, type NavItem } from '../index.ts';

/** Estrutura das barras laterais do Figma (4:217 Painel do Cliente, 4:312 Back-office): seções, ícones, contexto e conta. */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLElement | undefined;

function mount(node: ReactNode): HTMLElement {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root?.render(<MemoryRouter initialEntries={['/agenda']}>{node}</MemoryRouter>));
  return host;
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

type RawShell = { items: { key: string; icon?: string; section?: string }[]; sections?: { key: string; label_i18n: string }[]; pattern: string };
const shells = navigation.shells as unknown as Record<string, RawShell>;

describe('contrato das barras laterais', () => {
  it.each(['tenant-web', 'admin-web', 'pro-desktop'])('%s: todo item tem ícone da biblioteca', (shell) => {
    const missing = shells[shell]!.items.filter((i) => !i.icon || !(i.icon in ICON_PATHS)).map((i) => i.key);
    expect(missing).toEqual([]);
  });

  it.each(['tenant-web', 'admin-web'])('%s: toda seção existe, tem rótulo traduzido e seus itens ficam juntos', (shell) => {
    const s = shells[shell]!;
    const keys = new Set(allKeys());
    expect(s.sections!.filter((x) => !keys.has(x.label_i18n))).toEqual([]);
    const declared = s.sections!.map((x) => x.key);
    const order = s.items.map((i) => i.section);
    expect(order.every((k) => k !== undefined && declared.includes(k))).toBe(true);
    // Na ordem do contrato, cada seção aparece uma vez só (sem partir o grupo).
    expect(groupBySection(navItems(shell as 'tenant-web')).map((g) => g.section)).toHaveLength(declared.length);
  });

  it('seções do painel na ordem do Figma', () => {
    expect(groupBySection(navItems('tenant-web', { homeKey: 'home' })).map((g) => [g.section, g.items.map((i) => i.key)])).toEqual([
      ['Visão geral', ['home']],
      ['Operação', ['agenda', 'clients', 'catalog', 'team']],
      ['Crescimento', ['loyalty', 'idle_slots', 'reviews']],
      ['Dinheiro', ['finance', 'invoices']],
      ['Rede', ['settings']],
    ]);
  });
});

describe('groupBySection', () => {
  const item = (key: string, section?: string): NavItem => ({ key, label: key, screen: 'X', path: `/${key}`, ...(section ? { section } : {}) });
  it('agrupa itens seguidos e mantém itens sem seção num grupo próprio', () => {
    expect(groupBySection([item('a', 'S1'), item('b', 'S1'), item('c'), item('d', 'S2')]).map((g) => [g.section, g.items.length])).toEqual([
      ['S1', 2],
      [undefined, 1],
      ['S2', 1],
    ]);
  });
});

describe('SidebarLayout', () => {
  const items = navItems('tenant-web', { homeKey: 'home' });

  it('logo com o nome do produto, seções rotuladas, ícones decorativos e item atual marcado', async () => {
    const el = mount(
      <SidebarLayout brand="Koovela Painel" navLabel="Navegação principal" items={items} context={<p className="kv-sidebar-context-title">Studio Bela</p>} user={{ name: 'Marina Costa', detail: 'Proprietária' }}>
        <h1>Agenda</h1>
      </SidebarLayout>,
    );
    expect(el.querySelector('.kv-brand svg')?.getAttribute('aria-label')).toBe('Koovela Painel');
    expect(el.querySelector('.kv-logo')?.getAttribute('data-variant')).toBe('positive');
    const lists = [...el.querySelectorAll('nav ul')];
    expect(lists.map((ul) => document.getElementById(ul.getAttribute('aria-labelledby') ?? '')?.textContent)).toEqual(['Visão geral', 'Operação', 'Crescimento', 'Dinheiro', 'Rede']);
    const agenda = [...el.querySelectorAll('nav a')].find((a) => a.textContent === 'Agenda')!;
    expect(agenda.getAttribute('aria-current')).toBe('page');
    expect(agenda.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(agenda.querySelector('svg')?.getAttribute('data-icon')).toBe('calendar');
    expect(el.querySelector('.kv-sidebar-context')?.textContent).toBe('Studio Bela');
    const user = el.querySelector('.kv-sidebar-user')!;
    expect(user.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Marina Costa');
    expect(user.textContent).toContain('Proprietária');
    const result = await axe.run(el, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] }, rules: { 'color-contrast': { enabled: false } } });
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });

  it('tema escuro usa o logo negativo; sem contexto nem conta, nada aparece no lugar', () => {
    const el = mount(
      <SidebarLayout brand="Koovela Gestão" navLabel="Navegação principal" items={navItems('admin-web', { homeKey: 'overview' })} theme="dark">
        <h1>Visão geral</h1>
      </SidebarLayout>,
    );
    expect(el.querySelector('.kv-logo')?.getAttribute('data-variant')).toBe('negative');
    expect(el.querySelector('.kv-sidebar-context')).toBeNull();
    expect(el.querySelector('.kv-sidebar-user')).toBeNull();
  });
});

describe('trilha da barra superior', () => {
  const items = navItems('tenant-web', { homeKey: 'home' });
  it.each([
    ['/', 'Início'],
    ['/agenda', 'Agenda'],
    ['/settings/policy', 'Configurações'],
    ['/onboarding/o01', undefined],
  ])('%s → %s', (path, label) => {
    expect(currentItem(items, path)?.label).toBe(label);
  });

  it('aparece no cabeçalho da página aberta', () => {
    const el = mount(
      <SidebarLayout brand="Koovela Painel" navLabel="Navegação principal" items={items}>
        <h1>Agenda</h1>
      </SidebarLayout>,
    );
    expect(el.querySelector('header .kv-header-trail')?.textContent).toBe('Agenda');
  });
});

describe('abas dos apps', () => {
  it.each([
    ['consumer-mobile', ['home', 'calendar', 'repeat', 'gift', 'user']],
    ['pro-mobile', ['calendar', 'wallet', 'flag', 'user']],
  ])('%s: ícones do Figma (4:114 e 4:199)', (shell, icons) => {
    expect(shells[shell]!.items.map((i) => i.icon)).toEqual(icons);
    expect(icons.every((i) => i in ICON_PATHS)).toBe(true);
  });
});
