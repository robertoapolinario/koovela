import { redirect } from 'react-router';
import type { Route } from './+types/oferta.$offerId';

/** Link do aviso de vaga (spec 014): abre a fila (W19) já com a oferta. */
export const loader = ({ params }: Route.LoaderArgs) => redirect(`/fila?oferta=${encodeURIComponent(params.offerId)}`);
