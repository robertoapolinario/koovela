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
  plugins: ['expo-router'],
  experiments: { typedRoutes: true },
};

export default config;
