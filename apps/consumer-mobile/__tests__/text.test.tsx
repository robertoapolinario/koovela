import { render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { tokens } from '@koovela/design-tokens';
import { Text } from '@koovela/ui-native/text';

describe('Text dos apps', () => {
  it('sem estilo sai em DM Sans 400 e na cor de texto principal', async () => {
    await render(<Text>Olá</Text>);
    expect(StyleSheet.flatten(screen.getByText('Olá').props.style)).toMatchObject({ fontFamily: 'DMSans_400Regular', color: tokens.color.text.primary });
  });

  it('o estilo da tela sobrepõe a família e a cor', async () => {
    await render(<Text style={{ fontFamily: 'DMSans_700Bold', color: '#FFFFFF' }}>Título</Text>);
    expect(StyleSheet.flatten(screen.getByText('Título').props.style)).toMatchObject({ fontFamily: 'DMSans_700Bold', color: '#FFFFFF' });
  });
});
