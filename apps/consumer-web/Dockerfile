# Web do consumidor (SSR): app.koovela.com e koovela.com. Base por digest, usuário não root.
FROM node@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530 AS build
WORKDIR /src
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
# Chave pública do Turnstile (variável TURNSTILE_SITE_KEY do repositório); vazia, fica a de teste.
ARG VITE_TURNSTILE_SITE_KEY=
# Chave pública do Web Push (variável VAPID_PUBLIC_KEY do repositório); vazia, o aviso no navegador fica desligado.
ARG VITE_VAPID_PUBLIC_KEY=
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm --filter @koovela/consumer-web build \
 && pnpm --filter @koovela/consumer-web deploy --prod --legacy /out \
 && cp -r apps/consumer-web/build /out/build

FROM node@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
# Patches de segurança da distro publicados depois do digest base (portão Trivy do CI); o npm,
# o corepack e o yarn embutidos na imagem não são usados em runtime e saem da superfície de ataque.
ARG DISTRO_PATCH_DATE=2026-12-26
RUN : "${DISTRO_PATCH_DATE}" && apt-get update && apt-get upgrade -y --no-install-recommends && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
ENV NODE_ENV=production PORT=8080
WORKDIR /app
COPY --from=build --chown=node:node /out/ /app/
USER node
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["node", "server.ts"]
