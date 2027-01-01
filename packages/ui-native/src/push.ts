import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

/** Projeto no Expo, que emite os tokens. Sem ele não há token, e o app segue sem push. */
const projectId = (): string | undefined => (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId;

export type PushOutcome = 'registered' | 'denied' | 'unavailable';

/**
 * Registra este aparelho para receber push (spec 011, REQ-NOT-001/003). Quem nunca respondeu vê a pergunta do próprio
 * sistema; quem recusou não é perguntado de novo. Nunca lança: sem push, os avisos seguem pelos outros canais.
 */
export async function registerForPush(send: (token: string) => Promise<{ readonly status: number }>): Promise<PushOutcome> {
  const id = projectId();
  if (!id) return 'unavailable';
  try {
    // Com o app aberto, o aviso também aparece.
    Notifications.setNotificationHandler({
      handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
    });
    // No Android 13 em diante, o sistema só pergunta depois que existe um canal.
    if (Platform.OS === 'android') await Notifications.setNotificationChannelAsync('default', { name: 'Avisos', importance: Notifications.AndroidImportance.HIGH });
    let permission = await Notifications.getPermissionsAsync();
    if (!permission.granted && permission.canAskAgain) permission = await Notifications.requestPermissionsAsync();
    if (!permission.granted) return 'denied';
    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId: id });
    const { status } = await send(token);
    return status >= 200 && status < 300 ? 'registered' : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

/** Fim da sessão: o token deixa de valer, e os avisos de quem saiu não chegam mais a este aparelho. */
export async function stopPush(): Promise<void> {
  if (!projectId()) return;
  try {
    await Notifications.unregisterForNotificationsAsync();
  } catch {
    // Sem push no aparelho, não há o que desfazer.
  }
}
