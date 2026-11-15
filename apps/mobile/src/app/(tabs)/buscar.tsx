import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { useRouter, type Href } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import { useListStore } from '@/lib/list-store';
import { storage } from '@/lib/storage';
import { DietChip } from '@/ui/diet-chip';
import { EmptyState } from '@/ui/empty-state';
import { ProductFeed } from '@/ui/product-feed';
import { SearchBox } from '@/ui/search-box';
import { Chip, StoreChips, useStoreFilter } from '@/ui/store-filter';
import { Txt } from '@/ui/text';
import { colors, fonts, radius } from '@/ui/theme';

const FAVS_KEY = 'searchOnlyFavs';

export default function BuscarScreen() {
  const router = useRouter();
  const { activeName, items } = useListStore();
  const { stores, selected, toggle } = useStoreFilter('searchStores');
  const [query, setQuery] = useState('');
  const [onlyFavs, setOnlyFavs] = useState(false);

  useEffect(() => {
    storage
      .get(FAVS_KEY)
      .then((v) => setOnlyFavs(v === '1'))
      .catch(() => {});
  }, []);

  const toggleFavs = () => {
    const next = !onlyFavs;
    setOnlyFavs(next);
    storage.set(FAVS_KEY, next ? '1' : '0').catch(() => {});
  };

  const toBuy = items.filter((i) => !i.checked).length;

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.top}>
        <StoreChips
          stores={stores}
          selected={selected}
          onToggle={toggle}
          leading={
            <>
              <DietChip />
              <Chip label="Favoritos" icon="star" accent active={onlyFavs} onPress={toggleFavs} />
            </>
          }
        />

        <SearchBox
          value={query}
          onChange={setQuery}
          placeholder="Busca leche, tomate, aceite…"
          trailing={
            <Pressable
              onPress={() => router.push('/categorias' as Href)}
              style={({ pressed }) => [styles.catBtn, pressed && { opacity: 0.7, transform: [{ scale: 0.95 }] }]}
              accessibilityRole="button"
              accessibilityLabel="Ver categorías"
            >
              <Ionicons name="grid" size={18} color={colors.primary} />
              <Txt style={styles.catText}>Categorías</Txt>
            </Pressable>
          }
        />

        <View style={styles.target}>
          <Ionicons name="cart" size={15} color={colors.primary} />
          <Txt variant="caption" style={{ color: colors.primaryDark, flex: 1 }} numberOfLines={1}>
            Añadiendo a <Txt variant="caption" style={styles.targetName}>{activeName || 'tu lista'}</Txt>
            {toBuy > 0 ? ` · ${toBuy} por comprar` : ''}
          </Txt>
          <Ionicons name="swap-horizontal" size={14} color={colors.faint} />
          <Txt variant="caption" style={{ fontSize: 12 }}>desliza = ★</Txt>
        </View>
      </View>

      <ProductFeed
        q={query}
        stores={selected}
        favoritesOnly={onlyFavs}
        showStore={stores.length > 1}
        empty={
          onlyFavs ? (
            <EmptyState
              icon="star-outline"
              title="Ningún favorito coincide"
              text="Quita el filtro Favoritos para buscar en todo el catálogo."
            />
          ) : (
            <EmptyState icon="search-outline" title="Sin resultados" text="Prueba con otra palabra o con otro supermercado." />
          )
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  top: { paddingTop: 14, paddingBottom: 4, gap: 10, width: '100%', maxWidth: 720, alignSelf: 'center' },
  target: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 18 },
  targetName: { fontFamily: fonts.black, color: colors.primaryDark },
  catBtn: {
    height: 48,
    paddingHorizontal: 12,
    borderRadius: radius.md,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1,
  },
  catText: { fontFamily: fonts.bold, fontSize: 11, color: colors.primary },
});
