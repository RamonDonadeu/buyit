import { useLocalSearchParams, useRouter } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiError, api, photoUrl, type Recipe } from '@/lib/api';
import { formatQuantity } from '@/lib/machines/recipe-form';
import { resourceData } from '@/lib/machines/resource';
import { useRefreshOnFocus } from '@/lib/use-refresh-on-focus';
import { useResource } from '@/lib/use-resource';
import { AppHeader } from '@/ui/app-header';
import { Button } from '@/ui/button';
import { ConfirmDialog } from '@/ui/confirm-dialog';
import { EmptyState } from '@/ui/empty-state';
import { LoadFailed, Loading } from '@/ui/loading';
import { RecipeCostCard } from '@/ui/recipe-cost';
import { recipeFacts } from '@/ui/recipe-facts';
import { RecipePhoto } from '@/ui/recipe-photo';
import { Txt } from '@/ui/text';
import { useToast } from '@/ui/toast';
import { colors, fonts, radius, shadow } from '@/ui/theme';

export default function RecipeScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  // null: it no longer exists, e.g. another member deleted it.
  const [state, reload] = useResource<Recipe | null>(
    () =>
      api.recipe(id).catch((e) => {
        if (e instanceof ApiError && (e.status === 404 || e.status === 400)) return null;
        throw e;
      }),
    [id],
  );
  useRefreshOnFocus(reload);
  const recipe = resourceData(state);

  return (
    <View style={{ flex: 1 }}>
      <AppHeader subtitle="Receta" back />
      {recipe ? (
        <Detail recipe={recipe} />
      ) : recipe === null ? (
        <EmptyState
          icon="restaurant-outline"
          title="Esta receta ya no existe"
          text="Puede que alguien de tu grupo la haya borrado."
        />
      ) : state.status === 'failed' ? (
        <LoadFailed what="la receta" onRetry={reload} />
      ) : (
        <Loading />
      )}
    </View>
  );
}

function Detail({ recipe }: { recipe: Recipe }) {
  const router = useRouter();
  const toast = useToast();
  const insets = useSafeAreaInsets();
  const [confirming, setConfirming] = useState(false);
  const [failed, setFailed] = useState(false);

  const remove = async () => {
    setFailed(false);
    try {
      await api.deleteRecipe(recipe.id);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) return setFailed(true);
    }
    setConfirming(false);
    toast(`${recipe.name} eliminada`, 'trash');
    if (router.canGoBack()) router.back();
    else router.replace('/recetas');
  };

  return (
    <ScrollView contentContainerStyle={[styles.content, { paddingBottom: 16 + insets.bottom }]}>
      <RecipePhoto
        uri={photoUrl(recipe.photo)}
        label={`Foto de ${recipe.name}`}
        box={recipe.photo ? styles.photo : styles.noPhoto}
        icon={40}
      />
      <View style={styles.card}>
        <Txt variant="display" accessibilityRole="header">
          {recipe.name}
        </Txt>
        <Txt variant="caption">{recipeFacts(recipe)}</Txt>
        {recipe.tags.length > 0 && (
          <View style={styles.tags}>
            {recipe.tags.map((tag) => (
              <View key={tag} style={styles.tag}>
                <Txt style={styles.tagText}>{tag}</Txt>
              </View>
            ))}
          </View>
        )}
      </View>

      <View style={styles.card}>
        <Txt variant="title">Ingredientes</Txt>
        {recipe.ingredients.length === 0 && <Txt variant="caption">Esta receta todavía no tiene ingredientes.</Txt>}
        {recipe.ingredients.map((i, index) => (
          <View key={index} style={styles.ingredient}>
            <Txt style={styles.ingredientName}>{i.name}</Txt>
            <Txt style={styles.amount}>{formatQuantity(i.quantity, i.unit)}</Txt>
          </View>
        ))}
      </View>

      {recipe.ingredients.length > 0 ? (
        <Button
          icon="cart"
          label="Añadir a la lista"
          onPress={() => router.push({ pathname: '/receta/revisar', params: { id: recipe.id } })}
        />
      ) : (
        <Txt variant="caption">Añade ingredientes a la receta para poder mandarlos a la lista.</Txt>
      )}

      {recipe.ingredients.length > 0 && <RecipeCostCard recipe={recipe} />}

      {recipe.steps ? (
        <View style={styles.card}>
          <Txt variant="title">Preparación</Txt>
          <Txt style={styles.steps}>{recipe.steps}</Txt>
        </View>
      ) : null}

      <Button
        kind="soft"
        icon="create-outline"
        label="Editar receta"
        onPress={() => router.push({ pathname: '/receta/editar', params: { id: recipe.id } })}
      />
      <Button kind="danger" icon="trash-outline" label="Eliminar receta" onPress={() => setConfirming(true)} />

      <ConfirmDialog
        visible={confirming}
        title="¿Eliminar receta?"
        message={
          failed
            ? 'No se pudo eliminar. Comprueba tu conexión e inténtalo de nuevo.'
            : `«${recipe.name}» se borrará para todo tu grupo.` +
              (recipe.menuUses > 0 ? ' Está en el menú: allí quedará escrita como texto.' : '')
        }
        confirmLabel="Eliminar"
        destructive
        onConfirm={remove}
        onCancel={() => {
          setConfirming(false);
          setFailed(false);
        }}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 14, width: '100%', maxWidth: 720, alignSelf: 'center' },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: 16, gap: 10, ...shadow },
  photo: { width: '100%', aspectRatio: 4 / 3, borderRadius: radius.lg },
  noPhoto: { width: '100%', height: 96, borderRadius: radius.lg },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tag: { backgroundColor: colors.primarySoft, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 4 },
  tagText: { fontFamily: fonts.bold, fontSize: 13, color: colors.primaryDark },
  ingredient: {
    flexDirection: 'row',
    gap: 12,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  ingredientName: { flex: 1 },
  amount: { fontFamily: fonts.bold, color: colors.primaryDark },
  steps: { lineHeight: 24 },
});
