import { StyleSheet } from 'react-native';
import { WebView } from 'react-native-webview';

/**
 * Cloudflare Turnstile no app (spec 003, T031; REQ-IDN-011): exigido pela API a partir do 2º pedido de
 * código da mesma origem. O widget roda numa WebView e devolve o token por postMessage.
 * Chave pública em EXPO_PUBLIC_TURNSTILE_SITE_KEY (local: chave de teste que sempre aprova).
 */
const SITE_KEY = process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY ?? '1x00000000000000000000AA';

const html = (key: string) => `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script></head>
<body style="margin:0;display:flex;justify-content:center">
<div class="cf-turnstile" data-sitekey="${key}" data-language="pt-br" data-callback="done"></div>
<script>function done(t){window.ReactNativeWebView.postMessage(t)}</script></body></html>`;

export function Turnstile({ onToken }: { readonly onToken: (token: string) => void }) {
  return (
    <WebView
      testID="turnstile"
      originWhitelist={['https://*']}
      source={{ html: html(SITE_KEY), baseUrl: 'https://koovela.com' }}
      onMessage={(e) => onToken(e.nativeEvent.data)}
      style={styles.widget}
    />
  );
}

/** Altura do widget do Turnstile (65 px no modo normal, mais a margem do iframe); fundo da tela por baixo. */
const styles = StyleSheet.create({ widget: { height: 70, backgroundColor: 'transparent' } });
