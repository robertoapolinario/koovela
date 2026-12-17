import type { ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router';
import { t } from '@koovela/i18n';
import type { NavItem } from '../nav.ts';
import { Avatar } from './Avatar.tsx';
import { Icon } from './Icon.tsx';
import { Logo } from './Logo.tsx';

/** Itens seguidos da mesma seção viram um grupo; item sem seção fica num grupo sem título. */
export function groupBySection(items: readonly NavItem[]): { section: string | undefined; items: NavItem[] }[] {
  const groups: { section: string | undefined; items: NavItem[] }[] = [];
  for (const i of items) {
    const last = groups[groups.length - 1];
    if (last && last.section === i.section) last.items.push(i);
    else groups.push({ section: i.section, items: [i] });
  }
  return groups;
}

function NavLinks({ items, hostFor }: { items: readonly NavItem[]; hostFor?: ((external: string) => string) | undefined }) {
  return items.map((i) => {
    const content = (
      <>
        {i.icon ? <Icon name={i.icon} /> : null}
        <span>{i.label}</span>
      </>
    );
    return (
      <li key={i.key}>
        {i.externalHost ? (
          <a href={`https://${hostFor ? hostFor(i.externalHost) : i.externalHost}`} rel="noopener">
            {content}
          </a>
        ) : (
          <NavLink to={i.path} end={i.path === '/' || i.path.split('/').length <= 2}>
            {content}
          </NavLink>
        )}
      </li>
    );
  });
}

function Nav({ items, label, hostFor }: { items: readonly NavItem[]; label: string; hostFor?: (external: string) => string }) {
  const groups = groupBySection(items);
  return (
    <nav className="kv-nav" aria-label={label}>
      {groups.map((g, n) =>
        g.section ? (
          <div key={`${g.section}-${n}`} className="kv-nav-group">
            <p className="kv-nav-section" id={`kv-nav-section-${n}`}>
              {g.section}
            </p>
            <ul aria-labelledby={`kv-nav-section-${n}`}>
              <NavLinks items={g.items} hostFor={hostFor} />
            </ul>
          </div>
        ) : (
          <ul key={`sem-secao-${n}`}>
            <NavLinks items={g.items} hostFor={hostFor} />
          </ul>
        ),
      )}
    </nav>
  );
}

/** Item do menu da página aberta: o de caminho mais longo que é prefixo do endereço (trilha da barra superior). */
export function currentItem(items: readonly NavItem[], pathname: string): NavItem | undefined {
  const matches = items.filter((i) => !i.externalHost && (i.path === pathname || (i.path !== '/' && pathname.startsWith(`${i.path}/`)) || (i.path === '/' && pathname === '/')));
  return matches.sort((a, b) => b.path.length - a.path.length)[0];
}

/** Conta em uso no pé da barra lateral (Figma 4:306 e 4:402): avatar de 40 px, nome e papel. */
export interface ShellUser {
  readonly name: string;
  readonly detail: string;
}

export function SkipLink() {
  return (
    <a className="kv-skip" href="#conteudo">
      {t('shell.skip_to_content')}
    </a>
  );
}

/**
 * Painel e back-office: menu lateral (Figma 4:217 Barra lateral · Painel do Cliente e 4:312 Back-office): logo,
 * seletor de contexto (filial ou ambiente), seções com ícones e a conta em uso no pé.
 */
export function SidebarLayout(props: {
  readonly brand: string;
  /** Seletor de contexto abaixo do logo (Figma 4:221 e 4:316). */
  readonly context?: ReactNode;
  readonly user?: ShellUser | undefined;
  readonly navLabel: string;
  readonly items: readonly NavItem[];
  readonly header?: ReactNode;
  readonly footer?: ReactNode;
  readonly theme?: 'light' | 'dark';
  readonly hostFor?: (external: string) => string;
  readonly children: ReactNode;
}) {
  const { pathname } = useLocation();
  const trail = currentItem(props.items, pathname)?.label;
  return (
    <div className="kv-sidebar-layout">
      <SkipLink />
      <aside className="kv-sidebar" data-theme={props.theme ?? 'light'}>
        <p className="kv-brand">
          <Logo variant={props.theme === 'dark' ? 'negative' : 'positive'} label={props.brand} />
        </p>
        {props.context ? <div className="kv-sidebar-context">{props.context}</div> : null}
        <Nav items={props.items} label={props.navLabel} {...(props.hostFor ? { hostFor: props.hostFor } : {})} />
        {props.user ? (
          <div className="kv-sidebar-user" aria-label={t('shell.user_menu')} role="group">
            <Avatar name={props.user.name} size={40} />
            <p>
              <span className="kv-sidebar-user-name">{props.user.name}</span>
              <span className="kv-sidebar-user-detail">{props.user.detail}</span>
            </p>
          </div>
        ) : null}
      </aside>
      <div>
        {props.header || trail ? (
          <header className="kv-header">
            {/* Trilha (Figma 4:408 Barra superior · Web): seção do menu em que a página está. */}
            {trail ? <p className="kv-header-trail">{trail}</p> : <span />}
            {props.header}
          </header>
        ) : null}
        <main id="conteudo" className="kv-main" tabIndex={-1}>
          {props.children}
        </main>
        {props.footer ? <footer className="kv-footer">{props.footer}</footer> : null}
      </div>
    </div>
  );
}

/** Web do consumidor: barra superior (Figma: Barra superior · Web). */
export function TopBarLayout(props: { readonly brand: string; readonly navLabel: string; readonly items: readonly NavItem[]; readonly footer?: ReactNode; readonly children: ReactNode }) {
  return (
    <>
      <SkipLink />
      <header className="kv-topbar">
        <p className="kv-brand">
          <Logo variant="positive" label={props.brand} />
        </p>
        <Nav items={props.items} label={props.navLabel} />
      </header>
      <main id="conteudo" className="kv-main" tabIndex={-1}>
        {props.children}
      </main>
      {props.footer ? <footer className="kv-footer">{props.footer}</footer> : null}
    </>
  );
}

/** Tela vazia que mostra o código da tela do protótipo (REQ-FND-063). */
export function EmptyScreen({ code, title }: { readonly code: string; readonly title: string }) {
  return (
    <section className="kv-empty" aria-labelledby="titulo-tela">
      <h1 id="titulo-tela">{title}</h1>
      <p className="kv-code" data-screen-code={code}>
        {t('shell.empty_screen', { code })}
      </p>
    </section>
  );
}
