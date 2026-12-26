import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import { Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useKeyboardOpen } from '@/lib/keyboard';
import { useListStore } from '@/lib/list-store';
import { isKnown } from '@/lib/machines/list-load';
import { AppHeader } from '@/ui/app-header';
import { colors, fonts, TAB_BAR_HEIGHT } from '@/ui/theme';

type Icon = keyof typeof Ionicons.glyphMap;
const icon =
  (on: Icon, off: Icon) =>
  ({ color, focused, size }: { color: unknown; focused: boolean; size: number }) => (
    <Ionicons name={focused ? on : off} size={size} color={color as string} />
  );

function TabsNav() {
  const { items, itemsStatus, activeName } = useListStore();
  const toBuy = items.filter((i) => !i.checked).length;
  const typing = useKeyboardOpen();
  const insets = useSafeAreaInsets();

  return (
    <Tabs
      screenOptions={{
        sceneStyle: { backgroundColor: colors.bg },
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.faint,
        tabBarLabelStyle: { fontFamily: fonts.bold, fontSize: 12 },
        // The tabs would take room the keyboard leaves for the screen. Native has its own option;
        // react-native-web never fires the events it relies on.
        tabBarHideOnKeyboard: true,
        tabBarStyle: {
          backgroundColor: colors.surface,
          borderTopColor: colors.border,
          // A custom height is the total one: React Navigation still pads the inset inside it.
          height: TAB_BAR_HEIGHT + insets.bottom,
          paddingTop: 6,
          display: Platform.OS === 'web' && typing ? 'none' : 'flex',
        },
        tabBarBadgeStyle: { backgroundColor: colors.accent, fontFamily: fonts.bold, fontSize: 11 },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Lista',
          header: () => <AppHeader subtitle={activeName || 'Tu lista de la compra'} />,
          tabBarIcon: icon('cart', 'cart-outline'),
          tabBarBadge: toBuy > 0 && isKnown(itemsStatus) ? toBuy : undefined,
        }}
      />
      <Tabs.Screen
        name="buscar"
        options={{
          title: 'Buscar',
          header: () => <AppHeader subtitle="Productos" />,
          tabBarIcon: icon('search', 'search-outline'),
        }}
      />
      <Tabs.Screen
        name="ofertas"
        options={{
          title: 'Ofertas',
          header: () => <AppHeader subtitle="Ofertas" />,
          tabBarIcon: icon('pricetag', 'pricetag-outline'),
        }}
      />
      <Tabs.Screen
        name="menu"
        options={{
          title: 'Menú',
          header: () => <AppHeader subtitle="Menú semanal" />,
          tabBarIcon: icon('calendar', 'calendar-outline'),
        }}
      />
      <Tabs.Screen
        name="recetas"
        options={{
          title: 'Recetas',
          header: () => <AppHeader subtitle="Recetas" />,
          tabBarIcon: icon('restaurant', 'restaurant-outline'),
        }}
      />
    </Tabs>
  );
}

// ListStoreProvider and FavoritesProvider are mounted in the root layout.
export default function TabsLayout() {
  return <TabsNav />;
}
