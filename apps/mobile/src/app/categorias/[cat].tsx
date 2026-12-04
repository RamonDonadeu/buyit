import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { resourceData } from '@/lib/machines/resource';
import { useResource } from '@/lib/use-resource';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api } from '@/lib/api';
import { useDietParam } from '@/lib/settings';
import { AppHeader } from '@/ui/app-header';
import { DietChip } from '@/ui/diet-chip';
import { EmptyState } from '@/ui/empty-state';
import { ProductFeed } from '@/ui/product-feed';
import { Chip, StoreChips, useStoreFilter } from '@/ui/store-filter';

/** One category: its subcategories as chips, and its products (A→Z, favorites first). */
export default function CategoriaScreen() {
  const { cat } = useLocalSearchParams<{ cat: string }>();
  const { stores, selected, toggle } = useStoreFilter('searchStores');
  const [sub, setSub] = useState<string | null>(null);
  const diet = useDietParam();
  const insets = useSafeAreaInsets();
  // Only feeds the subcategory chips; if it fails the products below still load on their own.
  const [tree] = useResource(() => api.categories(selected, diet), [selected.join(','), diet]);
  const node = resourceData(tree)?.find((n) => n.name === cat) ?? null;

  // A subcategory that no longer exists for the chosen stores falls back to "Todo".
  useEffect(() => {
    if (sub && node && !node.subs.some((s) => s.name === sub)) setSub(null);
  }, [node, sub]);

  return (
    <View style={{ flex: 1, backgroundColor: 'transparent' }}>
      <AppHeader subtitle={cat} back />
      <View style={styles.top}>
        <StoreChips stores={stores} selected={selected} onToggle={toggle} leading={diet ? <DietChip /> : undefined} />
        {node && node.subs.length > 1 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.subs}>
            <Chip label={`Todo · ${node.count}`} active={sub === null} onPress={() => setSub(null)} />
            {node.subs.map((s) => (
              <Chip key={s.name} label={`${s.name} · ${s.count}`} active={sub === s.name} onPress={() => setSub(s.name)} />
            ))}
          </ScrollView>
        )}
      </View>
      <ProductFeed
        q=""
        stores={selected}
        cat1={cat}
        cat2={sub ?? undefined}
        showStore={stores.length > 1}
        bottomInset={insets.bottom}
        empty={<EmptyState icon="file-tray-outline" title="Sin productos" text="Prueba con otro supermercado o subcategoría." />}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  top: { paddingTop: 14, paddingBottom: 4, gap: 10, width: '100%', maxWidth: 720, alignSelf: 'center' },
  subs: { gap: 8, paddingHorizontal: 16 },
});
