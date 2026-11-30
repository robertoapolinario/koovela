import { useLocalSearchParams } from 'expo-router';
import { BusinessPage } from '../../components/BusinessPage.tsx';

/** C04 pelo link universal `koovela.com/{slug}` (spec 005, T052). */
export default function BusinessScreen() {
  const { slug, src } = useLocalSearchParams<{ slug: string; src?: string }>();
  return <BusinessPage slug={String(slug)} src={src} />;
}
