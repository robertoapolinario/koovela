# Imagem do executor único de migrações (spec 002, T049; research R4; REQ-TEN-030). Base por digest,
# usuário não root. Roda `pnpm koovela migrate` no host de aplicação, antes da troca de versão dos
# processos (koovela-deploy). Leva o repositório com as dependências de produção do CLI: as
# migrações de cada domínio são arquivos .ts carregados do disco (o Node 24 remove os tipos).
FROM node@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS build
WORKDIR /src
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --prod --filter "@koovela/cli..."

FROM node@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
# Patches de segurança da distro publicados depois do digest base (portão Trivy do CI); o npm,
# o corepack e o yarn embutidos na imagem não são usados em runtime e saem da superfície de ataque.
RUN apt-get update && apt-get upgrade -y --no-install-recommends && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /src/ /app/
USER node
ENTRYPOINT ["node", "tools/koovela-cli/src/cli.ts"]
CMD ["migrate", "--help"]
