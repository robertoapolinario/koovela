import { useCallback, useEffect, useRef, useState } from 'react';
import type { Names } from '@koovela/sdk/names';
import { listTenantReviews, type ListTenantReviewsParams, type TeamReview, type TeamReviewPage } from '@koovela/sdk/reviews';

export type TeamReviewFilter = Omit<ListTenantReviewsParams, 'cursor'>;

/** Avaliações da equipe com o filtro dado, página a página. Sem filtro ainda, espera. Só a resposta do último filtro escolhido vale. */
export function useTeamReviews(filter: TeamReviewFilter | undefined) {
  const [page, setPage] = useState<TeamReviewPage>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const turn = useRef(0);

  const load = useCallback(
    async (cursor?: string) => {
      if (!filter) return;
      const mine = ++turn.current;
      setBusy(true);
      setFailed(false);
      const r = await listTenantReviews({ ...filter, ...(cursor ? { cursor } : {}) }).catch(() => undefined);
      if (mine !== turn.current) return;
      setBusy(false);
      if (r?.status !== 200) return setFailed(true);
      setPage((shown) => (cursor && shown ? { ...r.data, items: [...shown.items, ...r.data.items] } : r.data));
    },
    [filter],
  );
  useEffect(() => {
    void load();
  }, [load]);

  /** A resposta ou a denúncia entra no lugar, sem recarregar a lista nem perder a posição de quem lê. */
  const changed = useCallback((review: TeamReview) => {
    setPage((shown) => {
      if (!shown) return shown;
      const first = review.reply !== null && shown.items.find((r) => r.review_id === review.review_id)?.reply === null;
      return {
        ...shown,
        unanswered_count: shown.unanswered_count - (first ? 1 : 0),
        items: shown.items.map((r) => (r.review_id === review.review_id ? review : r)),
      };
    });
  }, []);

  return { page, failed, busy, retry: () => void load(), more: () => void load(page?.next_cursor ?? undefined), changed };
}

/** Nomes por id, vazios até chegarem. `load` precisa ser estável (loadItemNames, loadProfessionalNames). */
export function useNames(load: () => Promise<Names>): Names {
  const [names, setNames] = useState<Names>({});
  useEffect(() => {
    void load().then(setNames);
  }, [load]);
  return names;
}
