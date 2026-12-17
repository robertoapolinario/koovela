// @vitest-environment jsdom
import axe from 'axe-core';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ICON_PATHS } from '@koovela/design-tokens/icons';
import { Alert, Avatar, Button, EmptyState, Field, Icon, initials, ProgressBar, Skeleton, StatusBadge, Switch } from '../index.ts';

/** Componentes da página 02 do Figma (prompt A): comportamento, papel acessível e axe sem violação. */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const css = readFileSync(join(import.meta.dirname, '../styles.css'), 'utf8');
let root: Root | undefined;
let host: HTMLElement | undefined;

function mount(node: ReactNode): HTMLElement {
  host = document.createElement('main');
  document.body.append(host);
  root = createRoot(host);
  act(() => root?.render(node));
  return host;
}

async function violations(el: HTMLElement) {
  const result = await axe.run(el, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] }, rules: { 'color-contrast': { enabled: false } } });
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' | ')}`);
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

describe('Icon', () => {
  it('desenha os traçados de brand/icons.ts e é decorativo sem rótulo', async () => {
    const el = mount(<Icon name="calendar" />);
    const svg = el.querySelector('svg');
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    expect([...el.querySelectorAll('path')].map((p) => p.getAttribute('d'))).toEqual([...ICON_PATHS.calendar]);
    expect(await violations(el)).toEqual([]);
  });

  it('com rótulo vira imagem com nome acessível', async () => {
    const el = mount(<Icon name="bell" label="Notificações" />);
    const svg = el.querySelector('svg');
    expect(svg?.getAttribute('role')).toBe('img');
    expect(svg?.getAttribute('aria-label')).toBe('Notificações');
    expect(await violations(el)).toEqual([]);
  });

  it('cor e traço vêm do CSS (currentColor), nunca do SVG', () => {
    expect(css).toMatch(/\.kv-icon \{[^}]*stroke: currentColor/);
    const el = mount(<Icon name="home" />);
    expect(el.innerHTML).not.toMatch(/#[0-9a-f]{3,8}/i);
  });
});

describe('Avatar', () => {
  it.each([
    ['Marina Costa', 'MC'],
    ['ana', 'A'],
    ['  João  da Silva ', 'JS'],
  ])('iniciais de "%s" são %s', (name, expected) => {
    expect(initials(name)).toBe(expected);
  });

  it.each([32, 40, 56, 88] as const)('tamanho %i com nome acessível completo', async (size) => {
    const el = mount(<Avatar name="Marina Costa" size={size} />);
    const avatar = el.querySelector('.kv-avatar');
    expect(avatar?.getAttribute('data-size')).toBe(String(size));
    expect(avatar?.getAttribute('aria-label')).toBe('Marina Costa');
    expect(avatar?.textContent).toBe('MC');
    expect(await violations(el)).toEqual([]);
  });
});

describe('StatusBadge', () => {
  it.each([
    ['confirmed', 'Confirmado'],
    ['pending', 'Pendente'],
    ['in_service', 'Em atendimento'],
    ['completed', 'Concluído'],
    ['cancelled', 'Cancelado'],
    ['no_show', 'No-show'],
  ] as const)('%s mostra "%s" e tem cor própria no CSS', async (status, text) => {
    const el = mount(<StatusBadge status={status} />);
    expect(el.textContent).toBe(text);
    expect(css).toContain(`.kv-status[data-status='${status}']`);
    expect(await violations(el)).toEqual([]);
  });
});

describe('Switch', () => {
  it('alterna com clique e anuncia o estado em aria-checked', async () => {
    const onChange = vi.fn();
    const el = mount(<Switch checked={false} label="Lembrete por WhatsApp" onCheckedChange={onChange} />);
    const sw = el.querySelector('[role="switch"]') as HTMLButtonElement;
    expect(sw.getAttribute('aria-checked')).toBe('false');
    act(() => sw.click());
    expect(onChange).toHaveBeenCalledWith(true);
    expect(await violations(el)).toEqual([]);
  });

  it('desabilitado não alterna', () => {
    const onChange = vi.fn();
    const el = mount(<Switch checked label="Ativo" disabled onCheckedChange={onChange} />);
    act(() => (el.querySelector('[role="switch"]') as HTMLButtonElement).click());
    expect(onChange).not.toHaveBeenCalled();
  });

  it('desligado usa border.input (≥ 3:1) e ligado surface.nav', () => {
    expect(css).toMatch(/\.kv-switch \{[^}]*background: var\(--color-border-input\)/);
    expect(css).toMatch(/\.kv-switch\[aria-checked='true'\] \{ background: var\(--color-surface-nav\)/);
  });
});

describe('Alert', () => {
  it.each([
    ['info', 'status'],
    ['success', 'status'],
    ['warning', 'alert'],
    ['error', 'alert'],
  ] as const)('%s usa role="%s" e sempre tem título', async (tone, role) => {
    const el = mount(
      <Alert tone={tone} title="Título do alerta">
        <p>Texto de apoio.</p>
      </Alert>,
    );
    const box = el.querySelector('.kv-alert');
    expect(box?.getAttribute('role')).toBe(role);
    expect(box?.getAttribute('data-tone')).toBe(tone);
    expect(el.querySelector('.kv-alert-title')?.textContent).toBe('Título do alerta');
    expect(el.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(await violations(el)).toEqual([]);
  });
});

describe('Skeleton', () => {
  it.each(['line', 'block', 'card'] as const)('%s fica ocupado e anuncia "Carregando…" só ao leitor de tela', async (shape) => {
    const el = mount(<Skeleton shape={shape} />);
    const sk = el.querySelector('.kv-skeleton');
    expect(sk?.getAttribute('aria-busy')).toBe('true');
    expect(sk?.querySelector('.kv-visually-hidden')?.textContent).toBe('Carregando…');
    expect(el.querySelectorAll('.kv-skeleton-line')).toHaveLength(shape === 'card' ? 3 : 0);
    expect(await violations(el)).toEqual([]);
  });

  it('sem animação com prefers-reduced-motion', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[^}]*\.kv-skeleton, \.kv-skeleton-line \{ animation: none; \}/);
  });
});

describe('EmptyState', () => {
  it('título em h2, texto e ação; ícone decorativo', async () => {
    const el = mount(
      <EmptyState icon="lock" title="Sem permissão" action={<Button>Voltar</Button>}>
        <p>Peça acesso ao responsável.</p>
      </EmptyState>,
    );
    expect(el.querySelector('h2')?.textContent).toBe('Sem permissão');
    expect(el.querySelector('svg')?.getAttribute('data-icon')).toBe('lock');
    expect(el.querySelector('button')?.textContent).toBe('Voltar');
    expect(await violations(el)).toEqual([]);
  });

  it('autoFocus leva o foco ao título', () => {
    const el = mount(<EmptyState title="Nada por aqui ainda" autoFocus />);
    expect(document.activeElement).toBe(el.querySelector('h2'));
  });
});

describe('Button e Field (alinhados ao Figma 3:19 e 3:33)', () => {
  it.each(['primary', 'secondary', 'ghost', 'dark'] as const)('variante %s em pílula, nos tamanhos md e lg', async (variant) => {
    const el = mount(
      <>
        <Button variant={variant}>Continuar</Button>
        <Button variant={variant} size="lg">
          Continuar
        </Button>
      </>,
    );
    const [md, lg] = [...el.querySelectorAll('button')];
    expect(md?.dataset['variant']).toBe(variant);
    expect(md?.dataset['size']).toBe('md');
    expect(lg?.dataset['size']).toBe('lg');
    expect(await violations(el)).toEqual([]);
  });

  it('desabilitado vence a variante no CSS', () => {
    expect(css.indexOf(".kv-button:disabled")).toBeGreaterThan(css.indexOf(".kv-button[data-variant='dark']"));
  });

  it('campo com erro liga a mensagem ao input', async () => {
    const el = mount(<Field label="Celular" error="Campo obrigatório" />);
    const input = el.querySelector('input');
    expect(input?.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(input?.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Campo obrigatório');
    expect(await violations(el)).toEqual([]);
  });
});

describe('ProgressBar', () => {
  it('papel progressbar com valores e preenchimento proporcional, limitado a 0–100%', async () => {
    const el = mount(<ProgressBar value={3} max={4} label="Execução" size="block" track="nav" />);
    const bar = el.querySelector('[role="progressbar"]')!;
    expect(bar.getAttribute('aria-label')).toBe('Execução');
    expect(bar.getAttribute('aria-valuenow')).toBe('3');
    expect(bar.getAttribute('aria-valuemax')).toBe('4');
    expect((bar.firstElementChild as HTMLElement).style.inlineSize).toBe('75%');
    expect(await violations(el)).toEqual([]);
  });

  it('sem total conta como concluída; acima do máximo não passa de 100%', () => {
    expect((mount(<ProgressBar value={0} max={0} label="Vazia" />).querySelector('.kv-progress-fill') as HTMLElement).style.inlineSize).toBe('100%');
    act(() => root?.unmount());
    host?.remove();
    expect((mount(<ProgressBar value={150} label="Acima" />).querySelector('.kv-progress-fill') as HTMLElement).style.inlineSize).toBe('100%');
  });
});
