/**
 * Tempos de propagação das flags (spec 004; REQ-FLG-005: até 60 s, sem deploy):
 * a borda lê o snapshot do Redis a cada 5 s e os clientes buscam `GET /v1/flags` a cada 50 s.
 */
export const EDGE_POLL_MS = 5_000;
export const CLIENT_POLL_MS = 50_000;
