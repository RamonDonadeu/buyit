import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { api, photoUrl, type RecipeSummary } from '@/lib/api';
import { useKeyboardOpen } from '@/lib/keyboard';
import { perServingLabel } from '@/lib/machines/cost';
import { TAGS } from '@/lib/machines/recipe-form';
import { resourceData } from '@/lib/machines/resource';
import { useActiveHousehold } from '@/lib/use-active-household';
import { useRefreshOnFocus } from '@/lib/use-refresh-on-focus';
import { useReloadOnReturn } from '@/lib/use-reload-on-return';
import { useResource } from '@/lib/use-resource';
import { Button } from '@/ui/button';
import { EmptyState } from '@/ui/empty-state';
import { LoadFailed, Loading } from '@/ui/loading';
import { recipeFacts } from '@/ui/recipe-facts';
import { RecipePhoto } from '@/ui/recipe-photo';
import { SearchBox } from '@/ui/search-box';
import { Chip } from '@/ui/store-filter';
import { Txt } from '@/ui/text';
import { colors, fonts, radius, shadow } from '@/ui/theme';

export default function RecetasScreen() {
  const household = useActiveHousehold();
  if (!household.id) return household.failed ? <LoadFailed what="tus recetas" onRetry={household.retry} /> : <Loading />;
  return <Recipes key={household.id} householdId={household.id} />;
}

function Recipes({ householdId }: { householdId: string }) {
  const router = useRouter();
  const typing = useKeyboardOpen();
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [tags, setTags] = useState<string[]>([]);

  useEffect(() => {
    const t = setTimeout(() => setQuery(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);

  const [state, reload] = useResource(
    async () => ({
      recipes: await api.recipes(householdId, { q: query, tags }),
      filtered: !!query || tags.length > 0,
    }),
    [query, tags],
  );
  useRefreshOnFocus(reload);
  const data = resourceData(state);
  const none = !!data && !data.filtered && data.recipes.length === 0;

  // One request prices every recipe; the list does not wait for it, nor fails with it.
  const shown = data?.recipes.map((r) => r.id).join() ?? '';
  const [costs, reprice] = useResource(async () => (shown ? api.recipeCosts(householdId) : []), [shown]);
  useReloadOnReturn(reprice);
  const priced = resourceData(costs);
  const labels = useMemo(() => new Map(priced?.map((c) => [c.recipeId, perServingLabel(c)])), [priced]);

  const [pulled, setPulled] = useState(false);
  useEffect(() => {
    if (state.status !== 'reloading') setPulled(false);
  }, [state.status]);

  const open = useCallback((id: string) => router.push({ pathname: '/receta/[id]', params: { id } }), [router]);
  const clear = () => {
    setText('');
    setQuery('');
    setTags([]);
  };

  return (
    <View style={{ flex: 1 }}>
      {!none && (
        <View style={styles.top}>
          <SearchBox value={text} onChange={setText} placeholder="Buscar recetas" />
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.chips}
          >
            {TAGS.map((tag) => (
              <Chip
                key={tag}
                tall
                label={tag}
                active={tags.includes(tag)}
                onPress={() => setTags((all) => (all.includes(tag) ? all.filter((t) => t !== tag) : [...all, tag]))}
              />
            ))}
          </ScrollView>
        </View>
      )}

      {!data ? (
        <View style={{ flex: 1 }}>
          {state.status === 'failed' ? <LoadFailed what="tus recetas" onRetry={reload} /> : <Loading />}
        </View>
      ) : (
        <FlatList
          style={{ flex: 1 }}
          data={data.recipes}
          keyExtractor={(r) => r.id}
          renderItem={({ item }) => <RecipeRow recipe={item} cost={labels.get(item.id) ?? null} onOpen={open} />}
          extraData={labels}
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          // Native only: react-native-web ignores it, where the periodic refresh covers it.
          refreshControl={
            <RefreshControl
              refreshing={pulled}
              onRefresh={() => {
                setPulled(true);
                reload();
              }}
            />
          }
          ListEmptyComponent={
            none ? (
              <EmptyState
                icon="restaurant-outline"
                title="Aún no hay recetas"
                text="Guarda las recetas de casa con sus ingredientes. Las ve y las edita todo tu grupo."
              />
            ) : (
              <EmptyState icon="search-outline" title="Sin resultados" text="Ninguna receta coincide con la búsqueda.">
                <Button kind="soft" label="Quitar filtros" onPress={clear} />
              </EmptyState>
            )
          }
        />
      )}

      {data && !typing && (
        <View style={styles.footer}>
          <Button icon="add" label="Nueva receta" onPress={() => router.push('/receta/editar')} />
        </View>
      )}
    </View>
  );
}

const RecipeRow = memo(function RecipeRow({
  recipe,
  cost,
  onOpen,
}: {
  recipe: RecipeSummary;
  cost: string | null;
  onOpen: (id: string) => void;
}) {
  return (
    <Pressable
      onPress={() => onOpen(recipe.id)}
      style={({ pressed }) => [styles.row, pressed && { opacity: 0.7 }]}
      accessibilityRole="button"
    >
      <RecipePhoto uri={photoUrl(recipe.photo)} label="" box={styles.thumbnail} icon={24} />
      <View style={styles.rowText}>
        <Txt variant="label" numberOfLines={2}>
          {recipe.name}
        </Txt>
        <Txt variant="caption">{recipeFacts(recipe)}</Txt>
        {cost && <Txt style={styles.cost}>{cost}</Txt>}
        {recipe.tags.length > 0 && (
          <Txt variant="caption" style={styles.tags} numberOfLines={1}>
            {recipe.tags.join(' · ')}
          </Txt>
        )}
      </View>
      <Ionicons name="chevron-forward" size={20} color={colors.faint} />
    </Pressable>
  );
});

const styles = StyleSheet.create({
  top: { paddingTop: 12, gap: 8, width: '100%', maxWidth: 720, alignSelf: 'center' },
  chips: { gap: 8, paddingHorizontal: 16, paddingBottom: 4 },
  list: { padding: 16, gap: 10, width: '100%', maxWidth: 720, alignSelf: 'center', flexGrow: 1 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 72,
    padding: 12,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    ...shadow,
  },
  thumbnail: { width: 64, height: 64, borderRadius: radius.md },
  rowText: { flex: 1, gap: 2 },
  tags: { fontFamily: fonts.bold, color: colors.primary },
  cost: { fontFamily: fonts.bold, fontSize: 13, color: colors.text },
  footer: { paddingHorizontal: 16, paddingVertical: 10, width: '100%', maxWidth: 440, alignSelf: 'center' },
});
