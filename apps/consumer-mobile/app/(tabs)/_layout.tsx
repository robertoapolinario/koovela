import { Tabs } from 'expo-router';
import { nativeTabs, tabBarTheme } from '@koovela/ui-native';
import { Icon } from '@koovela/ui-native/icon';
import { useFlags } from '@koovela/platform-flags/react';

/** Abas do consumidor (Figma: Barra de abas · Consumidor): C03, C14, C15, C18; C00 atrás de flag. */
const tabs = nativeTabs('consumer-mobile');

export default function ConsumerTabs() {
  // Abas atrás de flag (contrato de UI): avaliadas na borda (spec 004); sem resposta, o valor seguro.
  const isEnabled = useFlags();
  return (
    <Tabs screenOptions={{ ...tabBarTheme }}>
      {tabs.map((tab) => (
        <Tabs.Screen
          key={tab.key}
          name={tab.key}
          options={{
            title: tab.label,
            tabBarAccessibilityLabel: tab.label,
            tabBarButtonTestID: `tab-${tab.screen}`,
            tabBarIcon: ({ color }) => (tab.icon ? <Icon name={tab.icon} color={String(color)} /> : null),
            ...(tab.flag && !isEnabled(tab.flag) ? { href: null } : {}),
          }}
        />
      ))}
    </Tabs>
  );
}
