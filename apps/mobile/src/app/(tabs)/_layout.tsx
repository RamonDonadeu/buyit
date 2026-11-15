import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import { useListStore } from '@/lib/list-store';
import { AppHeader } from '@/ui/app-header';
import { colors, fonts } from '@/ui/theme';

type Icon = keyof typeof Ionicons.glyphMap;
const icon =
  (on: Icon, off: Icon) =>
  ({ color, focused, size }: { color: unknown; focused: boolean; size: number }) => (
    <Ionicons name={focused ? on : off} size={size} color={color as string} />
  );

function TabsNav() {
  const { items, activeName } = useListStore();
  const toBuy = items.filter((i) => !i.checked).length;

  return (
    <Tabs
      screenOptions={{
        sceneStyle: { backgroundColor: colors.bg },
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.faint,
        tabBarLabelStyle: { fontFamily: fonts.bold, fontSize: 12 },
        tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.border, height: 64, paddingTop: 6 },
        tabBarBadgeStyle: { backgroundColor: colors.accent, fontFamily: fonts.bold, fontSize: 11 },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: 'Lista',
          header: () => <AppHeader subtitle={activeName || 'Tu lista de la compra'} />,
          tabBarIcon: icon('cart', 'cart-outline'),
          tabBarBadge: toBuy > 0 ? toBuy : undefined,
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
