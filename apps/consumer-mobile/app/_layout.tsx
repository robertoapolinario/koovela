import { useEffect } from 'react';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SdkProvider } from '@koovela/ui-native';
import { registerConsumerDevice } from '@koovela/sdk/notifications';
import { registerForPush, stopPush } from '@koovela/ui-native/push';
import { useKoovelaFonts } from '@koovela/ui-native/load-fonts';
import { ensureAccess, onSession } from './session';
import * as SecureStore from 'expo-secure-store';

// Último valor das flags no armazenamento seguro do aparelho (spec 004, T038).
const flagsStorage = {
  get: () => SecureStore.getItemAsync('koovela.flags'),
  set: (v: string) => SecureStore.setItemAsync('koovela.flags', v),
};

const API = process.env.EXPO_PUBLIC_API_BASE_URL ?? 'https://api.koovela.com';

export default function RootLayout() {
  // Com a pessoa dentro do app, o aparelho passa a receber os avisos dela; na saída, deixa de receber.
  useEffect(() => onSession((active) => void (active ? registerForPush((token) => registerConsumerDevice({ channel: 'push', token })) : stopPush())), []);
  // DM Sans antes da primeira tela, para o texto não trocar de fonte depois de aparecer.
  if (!useKoovelaFonts()) return null;
  return (
    <SdkProvider baseUrl={API} accessToken={ensureAccess} flagsStorage={flagsStorage}>
      <StatusBar style="dark" />
      <Stack screenOptions={{ headerShown: false }} />
    </SdkProvider>
  );
}
