import type { RecordsCare } from '../../records/reach.ts';
import { consumersWithActiveAlert } from '../alerts/alerts.ts';
import { tenantDbAccessDeps } from './access.ts';

/** O que a ficha e a base usam das anotações; `records` não importa este submódulo (G-IV). */
export const recordsCare: RecordsCare = {
  async attends(tdb, { now, ...who }) {
    const access = tenantDbAccessDeps(tdb);
    return !(await access.isFormerProfessional(who)) && (await access.hasActiveAttendance({ ...who, now }));
  },
  withActiveAlert: consumersWithActiveAlert,
};
