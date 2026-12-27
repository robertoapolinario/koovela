import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams } from 'expo-router';
import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { getPublicRatings, type PageRatings } from '@koovela/sdk/reviews';
import { listPublicProfessionals, type PublicProfessional } from '@koovela/sdk/workforce';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { Rating } from '../../components/Reviews.tsx';

const c = tokens.color;

/** C06 · Profissionais do estabelecimento na vitrine pública (spec 007 US7/US1). */
export default function PublicProfessionalsScreen() {
  const { slug, branchId, serviceId } = useLocalSearchParams<{ slug: string; branchId?: string; serviceId?: string }>();
  // Nota de cada pessoa (spec 016 US2); com poucas avaliações ela não aparece.
  const [ratings, setRatings] = useState<PageRatings['professionals']>([]);
  const [items, setItems] = useState<PublicProfessional[]>();

  useEffect(() => {
    void listPublicProfessionals(String(slug), {
      ...(branchId ? { branch_id: String(branchId) } : {}),
      ...(serviceId ? { service_id: String(serviceId) } : {}),
    })
      .then((r) => setItems(r.status === 200 ? r.data.items : []))
      .catch(() => setItems([]));
    void getPublicRatings(String(slug))
      .then((r) => setRatings(r.status === 200 && r.data.visible === true ? r.data.professionals : []))
      .catch(() => undefined);
  }, [slug, branchId, serviceId]);

  if (items === undefined) return <SafeAreaView style={s.page} testID="screen-C06-loading" />;

  return (
    <SafeAreaView style={s.page} testID="screen-C06">
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          {t('workforce.public_team_title')}
        </Text>
        {items.length === 0 ? (
          <Text style={s.muted}>{t('workforce.public_no_professionals')}</Text>
        ) : (
          items.map((pro) => (
            <View key={pro.professional_id} style={s.card} testID="c06-professional-card">
              <Text style={s.name}>{pro.display_name}</Text>
              <Rating rating={ratings.find((r) => r.professional_id === pro.professional_id)} />
              {pro.council && pro.registration_number ? (
                <Text style={s.council}>
                  {`${pro.council} ${pro.registration_number}${pro.registration_uf ? `-${pro.registration_uf}` : ''}`}
                </Text>
              ) : null}
              {pro.specialties.length > 0 ? <Text style={s.muted}>{pro.specialties.join(' · ')}</Text> : null}
              {pro.bio ? <Text style={s.bio}>{pro.bio}</Text> : null}
            </View>
          ))
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 12 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 22, color: c.text.primary },
  name: { fontFamily: fontFamilyFor(600), fontSize: 17, color: c.text.primary },
  council: { fontFamily: fontFamilyFor(600), fontSize: 13, color: c.text.brand },
  bio: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.primary },
  muted: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.secondary },
  card: { backgroundColor: c.surface.card, borderWidth: 1, borderColor: c.border.default, borderRadius: 16, padding: 14, gap: 4 },
});
