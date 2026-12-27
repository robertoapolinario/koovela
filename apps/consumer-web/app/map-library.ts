/// <reference types="vite/client" />
/**
 * MapLibre só no navegador, com o worker como arquivo do build: a biblioteca procura o worker ao lado do
 * próprio arquivo, que o Vite renomeia, e sem isto o mapa pede um endereço que não existe (404).
 */
export async function loadMapLibrary() {
  const [ml, worker] = await Promise.all([
    import('maplibre-gl'),
    import('maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'),
    import('maplibre-gl/dist/maplibre-gl.css'),
  ]);
  ml.setWorkerUrl(worker.default);
  return ml;
}
