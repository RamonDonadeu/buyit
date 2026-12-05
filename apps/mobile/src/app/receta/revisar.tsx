import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { ApiError, api, type Recipe } from '@/lib/api';
import { resourceData } from '@/lib/machines/resource';
import { scale } from '@/lib/machines/review';
import { useResource } from '@/lib/use-resource';
import { AppHeader } from '@/ui/app-header';
import { CountStepper } from '@/ui/count-stepper';
import { EmptyState } from '@/ui/empty-state';
import { IngredientReview } from '@/ui/ingredient-review';
import { LoadFailed, Loading } from '@/ui/loading';
import { Txt } from '@/ui/text';
import { colors, radius, shadow } from '@/ui/theme';

const MAX_DINERS = 99;

/** Sending the ingredients of the recipe in `?id=` to a list. */
export default function ReviewRecipeScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  // null: the recipe no longer exists.
  const [state, reload] = useResource<{ recipe: Recipe; size: number } | null>(async () => {
    try {
      const recipe = await api.recipe(id);
      const home = (await api.households()).find((h) => h.id === recipe.householdId);
      return { recipe, size: home?.size ?? recipe.servings };
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 400)) return null;
      throw e;
    }
  }, [id]);
  const data = resourceData(state);

  return (
    <View style={{ flex: 1 }}>
      <AppHeader subtitle="Añadir a la lista" back />
      {data ? (
        <Review recipe={data.recipe} size={data.size} />
      ) : data === null ? (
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

function Review({ recipe, size }: { recipe: Recipe; size: number }) {
  const [diners, setDiners] = useState(size);
  return (
    <IngredientReview
      householdId={recipe.householdId}
      wanted={scale(recipe.ingredients, diners / recipe.servings)}
      controls={
        <View style={styles.diners}>
          <View style={{ flex: 1 }}>
            <Txt variant="label" numberOfLines={2}>
              {recipe.name}
            </Txt>
            <Txt variant="caption">Para cuántas personas</Txt>
          </View>
          <CountStepper value={diners} onChange={setDiners} label="comensales" max={MAX_DINERS} />
        </View>
      }
    />
  );
}

const styles = StyleSheet.create({
  diners: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 10,
    padding: 14,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    ...shadow,
  },
});
