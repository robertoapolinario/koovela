import { tabBarTheme } from '@koovela/ui-native';
import { DM_SANS, fontFamilyFor } from '@koovela/ui-native/fonts';

describe('DM Sans nos apps', () => {
  it('cada peso de token usa a família da DM Sans desse peso', () => {
    expect(fontFamilyFor(400)).toBe('DMSans_400Regular');
    expect(fontFamilyFor(500)).toBe('DMSans_500Medium');
    expect(fontFamilyFor(600)).toBe('DMSans_600SemiBold');
    expect(fontFamilyFor(700)).toBe('DMSans_700Bold');
    expect(fontFamilyFor(800)).toBe(DM_SANS[700]);
    expect(fontFamilyFor(300)).toBe(DM_SANS[400]);
  });

  it('o rótulo da barra de abas usa a legenda (font.caption, peso 500) sem fontWeight', () => {
    expect(tabBarTheme.tabBarLabelStyle).toMatchObject({ fontFamily: 'DMSans_500Medium', fontSize: 12 });
    expect(tabBarTheme.tabBarLabelStyle).not.toHaveProperty('fontWeight');
  });
});
