import type { ExpoConfig } from 'expo/config';

/** App do colaborador (com.koovela.pro). */
const config: ExpoConfig = {
  name: 'Koovela Pro',
  slug: 'koovela-pro',
  scheme: 'koovela-pro',
  version: '0.1.0',
  orientation: 'portrait',
  userInterfaceStyle: 'light',
  // Ícone v2 (D56): gerado de packages/design-tokens/brand; Android usa ícone adaptável.
  icon: './assets/icon.png',
  ios: { bundleIdentifier: 'com.koovela.pro', supportsTablet: false },
  android: {
    package: 'com.koovela.pro',
    adaptiveIcon: { foregroundImage: './assets/adaptive-icon-foreground.png', backgroundImage: './assets/adaptive-icon-background.png' },
  },
  plugins: [
    'expo-router',
    'expo-notifications',
    // Fotos da anotação vêm só da galeria (spec 020, REQ-ANO-011): sem câmera nem microfone.
    ['expo-image-picker', { photosPermission: 'O Koovela Pro usa as fotos que você escolher nas anotações do atendimento.', cameraPermission: false, microphonePermission: false }],
  ],
  // Projeto no Expo (EAS), que emite os tokens de push; não é segredo. Sem ele, o app roda sem push.
  ...(process.env.EXPO_PUBLIC_EAS_PROJECT_ID ? { extra: { eas: { projectId: process.env.EXPO_PUBLIC_EAS_PROJECT_ID } } } : {}),
  experiments: { typedRoutes: true },
};

export default config;
