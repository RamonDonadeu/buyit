import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api } from '@/lib/api';
import { resourceData } from '@/lib/machines/resource';
import { useResource } from '@/lib/use-resource';
import { useDietParam } from '@/lib/settings';
import { AppHeader } from '@/ui/app-header';
import { DietChip } from '@/ui/diet-chip';
import { EmptyState } from '@/ui/empty-state';
import { RetryButton } from '@/ui/retry-button';
import { categoryIcon } from '@/ui/category-icons';
import { StoreChips, useStoreFilter } from '@/ui/store-filter';
import { Txt } from '@/ui/text';
import { colors, fonts, radius, shadow } from '@/ui/theme';

/** Browse the catalog by product type (shared tree across stores). */
export default function CategoriasScreen() {
  const router = useRouter();
  // Same store selection as Buscar.
  const { stores, selected, toggle } = useStoreFilter('searchStores');
  const diet = useDietParam();
  const insets = useSafeAreaInsets();
  // loading / ready / reloading / failed — older responses are dropped (lib/machines/resource.ts).
  const [res, reload] = useResource(() => api.categories(selected, diet), [selected.join(','), diet]);
  const tree = resourceData(res);

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <AppHeader subtitle="Categorías" back />
      <View style={styles.top}>
        <StoreChips stores={stores} selected={selected} onToggle={toggle} leading={diet ? <DietChip /> : undefined} />
      </View>
      {res.status === 'failed' ? (
        <EmptyState icon="cloud-offline-outline" title="No se pudieron cargar las categorías" text="Revisa tu conexión e inténtalo de nuevo.">
          <RetryButton onPress={reload} />
        </EmptyState>
      ) : !tree ? (
        <ActivityIndicator color={colors.primary} style={{ marginTop: 40 }} />
      ) : (
        <FlatList
          showsVerticalScrollIndicator={false}
          data={tree}
          keyExtractor={(c) => c.name}
          numColumns={2}
          columnWrapperStyle={{ gap: 10 }}
          contentContainerStyle={[styles.grid, { paddingBottom: 16 + insets.bottom }]}
          renderItem={({ item }) => (
            <Pressable
              style={({ pressed }) => [styles.card, pressed && { opacity: 0.75, transform: [{ scale: 0.98 }] }]}
              onPress={() => router.push({ pathname: '/categorias/[cat]', params: { cat: item.name } })}
              accessibilityRole="button"
              accessibilityLabel={`${item.name}, ${item.count} productos`}
            >
              <View style={styles.icon}>
                <Ionicons name={categoryIcon(item.name)} size={24} color={colors.primary} />
              </View>
              <Txt style={styles.name} numberOfLines={2}>
                {item.name}
              </Txt>
              <Txt variant="caption" style={{ fontSize: 12 }}>
                {item.count} productos
              </Txt>
            </Pressable>
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  top: { paddingTop: 14, paddingBottom: 4, width: '100%', maxWidth: 720, alignSelf: 'center' },
  grid: { padding: 16, gap: 10, width: '100%', maxWidth: 720, alignSelf: 'center' },
  card: {
    flex: 1,
    minHeight: 120,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: 14,
    gap: 6,
    ...shadow,
  },
  icon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 2,
  },
  name: { fontFamily: fonts.bold, fontSize: 15, lineHeight: 19 },
});
