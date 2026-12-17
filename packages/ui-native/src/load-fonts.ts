import {
  DMSans_400Regular,
  DMSans_500Medium,
  DMSans_600SemiBold,
  DMSans_700Bold,
} from '@expo-google-fonts/dm-sans';
import { useFonts } from 'expo-font';
import { DM_SANS } from './fonts.ts';

/** Carrega a DM Sans no layout raiz; devolve true quando a fonte está pronta (ou falhou: o app segue com a do sistema). */
export function useKoovelaFonts(): boolean {
  const [loaded, error] = useFonts({
    [DM_SANS[400]]: DMSans_400Regular,
    [DM_SANS[500]]: DMSans_500Medium,
    [DM_SANS[600]]: DMSans_600SemiBold,
    [DM_SANS[700]]: DMSans_700Bold,
  });
  return loaded || error !== null;
}
