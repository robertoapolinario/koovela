import Holidays from 'date-holidays';

/**
 * Feriados sugeridos (spec 005, T056; research R8; REQ-NEG-031): nacionais pela biblioteca
 * `date-holidays` (offline, gratuita) e, quando a filial tem UF (e cidade conhecida da biblioteca), os
 * estaduais e municipais. São só sugestões: o estabelecimento confirma ou ignora; a origem fica em
 * `tenancy_hours_exception.source = suggested_holiday`.
 */
export interface HolidaySuggestion {
  readonly date: string;
  readonly name: string;
  readonly scope: 'national' | 'state' | 'municipal';
  readonly holiday_code: string;
}

const day = (d: string) => d.slice(0, 10);

function publicDays(h: Holidays, year: number) {
  return h.getHolidays(year).filter((x) => x.type === 'public');
}

export function holidaySuggestions(year: number, where: { readonly state?: string | null; readonly city?: string | null } = {}): HolidaySuggestion[] {
  const national = publicDays(new Holidays('BR'), year);
  const seen = new Set(national.map((x) => day(x.date)));
  const out: HolidaySuggestion[] = national.map((x) => ({ date: day(x.date), name: x.name, scope: 'national', holiday_code: `BR:${x.rule}` }));
  const uf = where.state?.toUpperCase();
  if (uf && new Holidays().getStates('BR')?.[uf]) {
    const st = publicDays(new Holidays('BR', uf), year).filter((x) => !seen.has(day(x.date)));
    for (const x of st) {
      seen.add(day(x.date));
      out.push({ date: day(x.date), name: x.name, scope: 'state', holiday_code: `BR-${uf}:${x.rule}` });
    }
    const regions = new Holidays().getRegions('BR', uf) ?? {};
    const city = where.city?.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
    const region = Object.keys(regions).find((k) => regions[k]?.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase() === city || k === city);
    if (region) {
      for (const x of publicDays(new Holidays('BR', uf, region), year).filter((y) => !seen.has(day(y.date)))) {
        seen.add(day(x.date));
        out.push({ date: day(x.date), name: x.name, scope: 'municipal', holiday_code: `BR-${uf}-${region}:${x.rule}` });
      }
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}
