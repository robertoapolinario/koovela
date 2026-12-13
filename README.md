# Koovela

Monorepo da plataforma Koovela (pnpm + Turborepo, TypeScript sobre Node.js 24).

## Ambiente local

O desenvolvimento roda na `dev-ws-01` (Ubuntu 24.04 ARM64 na OCI, D53 e D54), que já vem com Docker, Node.js 24
(`.nvmrc`), pnpm (`corepack`), `gh` e `cloudflared` pelo cloud-init. Acesso, sempre pelo Cloudflare Access com MFA:

- VS Code Remote-SSH: no `~/.ssh/config`, `Host dev-ws-01` com `HostName ssh-ws-dev.koovela.com`, `User ubuntu` e
  `ProxyCommand cloudflared access ssh --hostname %h`;
- navegador: https://code-dev.koovela.com.

No primeiro acesso, `gh auth login` e depois `koovela-ws-setup` (clona o código e o `koovela-specs`, liga os links e
instala os hooks). Para recriar a máquina, veja `docs/ops/runbooks/recriar-dev-ws-01.md`.

Comando único:

```sh
pnpm install
pnpm koovela up
```

O `up` confere os pré-requisitos e gera o `.env` a partir do `.env.example`, preenchendo os segredos com valores só de desenvolvimento. Em seguida sobe banco, fila, cache e proxy, roda as migrações e a semente sintética e espera a saúde de todos os componentes. Se algo falhar, a mensagem nomeia o componente.

| Endereço | O que é |
|---|---|
| http://koovela.localhost | páginas públicas |
| http://app.koovela.localhost | web do consumidor |
| http://painel.koovela.localhost | painel do cliente (`/pro` para o colaborador) |
| http://admin.koovela.localhost | back-office |
| http://api.koovela.localhost/v1/health | saúde do gateway |

Outros comandos: `pnpm koovela down`, `pnpm koovela reset` (apaga os dados locais e recria), `pnpm koovela doctor`.

Os dados locais são **sempre sintéticos**, gerados com semente fixa e marcados como sintéticos.

## Qualidade

```sh
pnpm lint && pnpm typecheck && pnpm test   # unidade
pnpm test:integration                     # integração com contêineres reais (Testcontainers)
pnpm arch:check                           # fronteiras entre domínios
pnpm env:check                            # chaves usadas × .env.example
```
