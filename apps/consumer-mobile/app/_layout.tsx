import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SdkProvider } from '@koovela/ui-native';
import { ensureAccess } from './session';

const API = process.env.EXPO_PUBLIC_API_BASE_URL ?? 'https://api.koovela.com';

export default function RootLayout() {
  return (
    <SdkProvider baseUrl={API} accessToken={ensureAccess}>
      <StatusBar style="dark" />
      <Stack screenOptions={{ headerShown: false }} />
    </SdkProvider>
  );
}
