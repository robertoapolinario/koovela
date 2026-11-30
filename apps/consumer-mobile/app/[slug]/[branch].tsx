import { useLocalSearchParams } from 'expo-router';
import { BusinessPage } from '../../components/BusinessPage.tsx';

/** C04 da filial pelo link universal `koovela.com/{slug}/{filial}` (spec 005, T052). */
export default function BranchScreen() {
  const { slug, branch, src } = useLocalSearchParams<{ slug: string; branch: string; src?: string }>();
  return <BusinessPage slug={String(slug)} branch={String(branch)} src={src} />;
}
