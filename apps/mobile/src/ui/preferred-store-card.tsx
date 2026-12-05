import { useEffect, useState } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { api, type Household } from '@/lib/api';
import { resourceData } from '@/lib/machines/resource';
import { useResource } from '@/lib/use-resource';
import { tap } from './qty-stepper';
import { RetryButton } from './retry-button';
import { Chip } from './store-filter';
import { Txt } from './text';
import { useToast } from './toast';
import { fonts } from './theme';

/** The supermarket that ingredient suggestions and recipe costs come from. */
export function PreferredStoreCard({
  household,
  onSaved,
  style,
}: {
  household: Household;
  onSaved: () => void;
  style: StyleProp<ViewStyle>;
}) {
  const toast = useToast();
  const [stores, reload] = useResource(() => api.stores(), []);
  // The tapped store, shown at once until the household catches up (or saving fails).
  const [picked, setPicked] = useState<string | null>(null);
  const selected = picked ?? household.preferredStoreId;
  useEffect(() => {
    if (picked === household.preferredStoreId) setPicked(null);
  }, [picked, household.preferredStoreId]);

  const pick = async (id: string) => {
    if (id === selected) return;
    tap();
    setPicked(id);
    try {
      await api.updateHousehold(household.id, { preferredStoreId: id });
      onSaved();
    } catch {
      setPicked(null);
      toast('No se pudo cambiar el supermercado', 'alert-circle');
    }
  };

  const options = resourceData(stores)?.filter((s) => s.productCount > 0);

  return (
    <View style={style}>
      <Txt variant="caption" style={styles.kicker}>
        SUPERMERCADO PREFERIDO
      </Txt>
      <Txt variant="caption">
        De aquí salen los productos que se proponen para los ingredientes de {household.name} y el coste de sus recetas.
      </Txt>
      {options ? (
        <View style={styles.chips}>
          {options.map((s) => (
            <Chip key={s.id} tall label={s.name} active={s.id === selected} onPress={() => pick(s.id)} />
          ))}
        </View>
      ) : stores.status === 'failed' ? (
        <View style={styles.failed}>
          <Txt variant="caption">No se pudieron cargar los supermercados.</Txt>
          <RetryButton onPress={reload} />
        </View>
      ) : (
        <Txt variant="caption">Cargando…</Txt>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  kicker: { fontFamily: fonts.black, letterSpacing: 0.6, fontSize: 12 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  failed: { alignItems: 'flex-start', gap: 6 },
});
