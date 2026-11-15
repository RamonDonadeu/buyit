import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useDietParam } from '@/lib/settings';
import { DietChip } from '@/ui/diet-chip';
import { EmptyState } from '@/ui/empty-state';
import { ProductFeed } from '@/ui/product-feed';
import { SearchBox } from '@/ui/search-box';
import { StoreChips, useStoreFilter } from '@/ui/store-filter';
import { Txt } from '@/ui/text';

/** Discounted products (offers and price drops), by store, biggest discount first. */
export default function OfertasScreen() {
  const { stores, selected, toggle } = useStoreFilter('offerStores');
  const [query, setQuery] = useState('');
  const diet = useDietParam();

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.top}>
        <StoreChips stores={stores} selected={selected} onToggle={toggle} leading={diet ? <DietChip /> : undefined} />
        <SearchBox value={query} onChange={setQuery} placeholder="Busca entre las ofertas…" />
        <Txt variant="caption" style={styles.hint}>
          Ofertas y bajadas de precio, de mayor a menor descuento.
        </Txt>
      </View>
      <ProductFeed
        q={query}
        stores={selected}
        offersOnly
        // Groups are already titled "Ofertas en <tienda>".
        showStore={false}
        empty={
          <EmptyState
            icon="pricetag-outline"
            title={query ? 'Ninguna oferta coincide' : 'No hay ofertas ahora mismo'}
            text="Las ofertas se actualizan cada vez que se descargan los catálogos de los supermercados."
          />
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  top: { paddingTop: 14, paddingBottom: 4, gap: 10, width: '100%', maxWidth: 720, alignSelf: 'center' },
  hint: { paddingHorizontal: 18 },
});
