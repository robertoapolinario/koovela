/** app.koovela.com (e app-stg.koovela.com, app.koovela.localhost) → shell; o resto → páginas públicas. */
export const isAppHost = (request: Request): boolean => /^app(-stg)?\./.test(new URL(request.url).hostname);
