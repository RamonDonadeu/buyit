import { useLocalSearchParams, usePreventRemove, useRouter } from 'expo-router';
import { useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ApiError, api, photoUrl, type Recipe } from '@/lib/api';
import { keepKeyboard, useKeyboardOpen } from '@/lib/keyboard';
import {
  MAX_SERVINGS,
  TAGS,
  draftOf,
  isDirty,
  moveIngredient,
  newIngredient,
  removeIngredient,
  saveFailure,
  saveReducer,
  toggleTag,
  updateIngredient,
  validate,
  type DraftErrors,
  type RecipeDraft,
  type SaveFailure,
} from '@/lib/machines/recipe-form';
import { resourceData } from '@/lib/machines/resource';
import type { PickedPhoto } from '@/lib/pick-photo';
import { useActiveHousehold } from '@/lib/use-active-household';
import { useResource } from '@/lib/use-resource';
import { AppHeader } from '@/ui/app-header';
import { Button } from '@/ui/button';
import { ConfirmDialog } from '@/ui/confirm-dialog';
import { CountStepper } from '@/ui/count-stepper';
import { EmptyState } from '@/ui/empty-state';
import { IngredientRow, UnitSheet, type IngredientActions } from '@/ui/ingredient-editor';
import { LoadFailed, Loading } from '@/ui/loading';
import { PhotoField } from '@/ui/photo-field';
import { Chip } from '@/ui/store-filter';
import { Txt } from '@/ui/text';
import { TextField } from '@/ui/text-field';
import { colors, fonts, radius, shadow } from '@/ui/theme';

type Start = { recipe: Recipe } | { householdId: string; size: number };

const SAVE_ERRORS: Record<SaveFailure, string> = {
  offline: 'No se pudo guardar. Comprueba tu conexión: lo que has escrito sigue aquí.',
  gone: 'Esta receta ya no existe: puede que alguien de tu grupo la haya borrado.',
  rejected: 'No se pudo guardar. Revisa los datos e inténtalo de nuevo.',
  photo: 'La receta se ha guardado, pero la foto no se pudo subir. Reinténtalo.',
  photoRejected: 'La receta se ha guardado, pero la foto no es válida o pesa demasiado. Elige otra o quítala.',
};

/** What saving does to the photo: nothing, replace it or take it away. */
type PhotoChange = { kind: 'keep' } | { kind: 'new'; picked: PickedPhoto } | { kind: 'remove' };

/** New recipe, or the edition of the one in `?id=`. */
export default function RecipeEditorScreen() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  const household = useActiveHousehold();
  const householdId = id ? null : household.id;

  // "waiting": the lists, which tell the household, are not in yet. null: the recipe is gone.
  const [state, reload] = useResource<Start | 'waiting' | null>(async () => {
    if (id) {
      return api.recipe(id).then(
        (recipe) => ({ recipe }),
        (e) => {
          if (e instanceof ApiError && (e.status === 404 || e.status === 400)) return null;
          throw e;
        },
      );
    }
    if (!householdId) return 'waiting';
    const mine = (await api.households()).find((h) => h.id === householdId);
    return { householdId, size: mine?.size ?? 2 };
  }, [id, householdId]);
  const start = resourceData(state);
  const title = id ? 'Editar receta' : 'Nueva receta';

  // The editor takes over once there is something to start from, and is never reloaded after.
  const [opened, setOpened] = useState<Start | null>(null);
  useEffect(() => {
    if (start && start !== 'waiting') setOpened((current) => current ?? start);
  }, [start]);

  if (opened) return <Editor title={title} start={opened} />;

  return (
    <View style={{ flex: 1 }}>
      <AppHeader subtitle={title} back />
      {start === null ? (
        <EmptyState
          icon="restaurant-outline"
          title="Esta receta ya no existe"
          text="Puede que alguien de tu grupo la haya borrado."
        />
      ) : state.status === 'failed' ? (
        <LoadFailed what="la receta" onRetry={reload} />
      ) : !id && !householdId && household.failed ? (
        <LoadFailed what="tu grupo" onRetry={household.retry} />
      ) : (
        <Loading />
      )}
    </View>
  );
}

function Editor({ title, start }: { title: string; start: Start }) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const typing = useKeyboardOpen();
  const recipe = 'recipe' in start ? start.recipe : null;

  const [original] = useState(() => draftOf(recipe, 'size' in start ? start.size : 2));
  const [draft, setDraft] = useState<RecipeDraft>(original);
  const [errors, setErrors] = useState<DraftErrors>({ ingredients: {} });
  const [save, dispatch] = useReducer(saveReducer, { status: 'editing' });
  const [unitFor, setUnitFor] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  // The navigation held back by the unsaved changes, and whether discarding them was confirmed.
  const [leaving, setLeaving] = useState<{ repeat: () => void; discard: boolean } | null>(null);
  const sending = useRef(false);
  const [photo, setPhoto] = useState<PhotoChange>({ kind: 'keep' });
  // Set once a new recipe exists, so retrying a failed photo does not create it twice.
  const savedId = useRef(recipe?.id ?? null);

  const dirty = save.status !== 'saved' && !leaving?.discard && (photo.kind !== 'keep' || isDirty(original, draft));
  const preview = photo.kind === 'new' ? photo.picked.uri : photo.kind === 'keep' ? photoUrl(recipe?.photo ?? null) : null;

  // On web it also makes the browser ask before reloading or closing the tab.
  usePreventRemove(dirty, ({ repeat }) => setLeaving({ repeat, discard: false }));

  // Leaving happens after the render that lifts the guard, both here and once saved.
  useEffect(() => {
    if (leaving?.discard) leaving.repeat();
  }, [leaving]);

  useEffect(() => {
    if (save.status !== 'saved') return;
    if (recipe && router.canGoBack()) router.back();
    else router.replace({ pathname: '/receta/[id]', params: { id: save.id } });
  }, [save, recipe, router]);

  const submit = async () => {
    if (sending.current) return;
    const result = validate(draft);
    setErrors(result.ok ? { ingredients: {} } : result.errors);
    if (!result.ok) return;
    sending.current = true;
    dispatch({ type: 'SUBMIT' });
    let step: 'recipe' | 'photo' = 'recipe';
    try {
      const saved = savedId.current
        ? await api.updateRecipe(savedId.current, result.input)
        : await api.createRecipe((start as { householdId: string }).householdId, result.input);
      savedId.current = saved.id;
      step = 'photo';
      if (photo.kind === 'new') await api.setRecipePhoto(saved.id, photo.picked.body);
      if (photo.kind === 'remove') await api.removeRecipePhoto(saved.id);
      dispatch({ type: 'SAVED', id: saved.id });
    } catch (e) {
      dispatch({ type: 'FAILED', reason: saveFailure(e instanceof ApiError ? e.status : 0, step) });
    } finally {
      sending.current = false;
    }
  };

  const actions = useMemo<IngredientActions>(
    () => ({
      change: (key, change) => setDraft((d) => updateIngredient(d, key, change)),
      move: (key, by) => setDraft((d) => moveIngredient(d, key, by)),
      remove: (key) => setDraft((d) => removeIngredient(d, key)),
      pickUnit: setUnitFor,
    }),
    [],
  );

  const addIngredient = () => {
    const row = newIngredient();
    setDraft((d) => ({ ...d, ingredients: [...d.ingredients, row] }));
    setAdded(row.key);
  };

  const set = (change: Partial<RecipeDraft>) => setDraft((d) => ({ ...d, ...change }));
  const invalid = !!(errors.name || errors.prepMinutes || Object.keys(errors.ingredients).length);

  return (
    <View style={{ flex: 1 }}>
      <AppHeader subtitle={title} back />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <View style={styles.card}>
          <PhotoField
            uri={preview}
            onPick={(picked) => setPhoto({ kind: 'new', picked })}
            // Only a photo that may already be stored needs removing; dropping a just picked one is no change.
            onRemove={() => setPhoto(recipe?.photo || (!recipe && savedId.current) ? { kind: 'remove' } : { kind: 'keep' })}
          />
          <Field label="Nombre" error={errors.name}>
            <TextField
              placeholder="Paella de verduras"
              accessibilityLabel="Nombre de la receta"
              value={draft.name}
              onChangeText={(name) => set({ name })}
              maxLength={120}
              returnKeyType="done"
            />
          </Field>
          <View style={styles.inline}>
            <Txt variant="label" style={{ flex: 1 }}>
              Raciones
            </Txt>
            <CountStepper value={draft.servings} onChange={(servings) => set({ servings })} label="raciones" max={MAX_SERVINGS} />
          </View>
          <Field label="Tiempo de preparación (minutos)" error={errors.prepMinutes}>
            <TextField
              placeholder="Opcional"
              accessibilityLabel="Tiempo de preparación en minutos"
              value={draft.prepMinutes}
              onChangeText={(v) => set({ prepMinutes: v.replace(/\D/g, '') })}
              inputMode="numeric"
              maxLength={4}
              returnKeyType="done"
            />
          </Field>
          <Field label="Etiquetas">
            <View style={styles.tags}>
              {TAGS.map((tag) => (
                <Chip key={tag} tall label={tag} active={draft.tags.includes(tag)} onPress={() => setDraft((d) => toggleTag(d, tag))} />
              ))}
            </View>
          </Field>
        </View>

        <View style={styles.card}>
          <Txt variant="title">Ingredientes</Txt>
          {draft.ingredients.map((row, i) => (
            <IngredientRow
              key={row.key}
              row={row}
              number={i + 1}
              first={i === 0}
              last={i === draft.ingredients.length - 1}
              error={errors.ingredients[row.key]}
              autoFocus={row.key === added}
              actions={actions}
            />
          ))}
          <Button {...keepKeyboard} kind="soft" icon="add" label="Añadir ingrediente" onPress={addIngredient} />
        </View>

        <View style={styles.card}>
          <Txt variant="title">Preparación</Txt>
          <TextField
            placeholder="Pasos de la receta (opcional)"
            accessibilityLabel="Pasos de preparación"
            value={draft.steps}
            onChangeText={(steps) => set({ steps })}
            multiline
            maxLength={10000}
            style={styles.stepsBox}
            inputStyle={styles.steps}
          />
        </View>
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: 10 + (typing ? 0 : insets.bottom) }]}>
        {save.status === 'failed' && (
          <Txt style={styles.error} accessibilityLiveRegion="polite">
            {SAVE_ERRORS[save.reason]}
          </Txt>
        )}
        {invalid && (
          <Txt style={styles.error} accessibilityLiveRegion="polite">
            Revisa los campos marcados.
          </Txt>
        )}
        <Button
          {...keepKeyboard}
          icon="checkmark"
          label={save.status === 'failed' ? 'Reintentar' : 'Guardar receta'}
          busy={save.status === 'saving' || save.status === 'saved'}
          onPress={submit}
        />
      </View>

      <UnitSheet
        current={draft.ingredients.find((i) => i.key === unitFor)?.unit ?? null}
        onPick={(unit) => {
          if (unitFor) actions.change(unitFor, { unit });
          setUnitFor(null);
        }}
        onClose={() => setUnitFor(null)}
      />
      <ConfirmDialog
        visible={!!leaving && !leaving.discard}
        title="¿Descartar los cambios?"
        message="Lo que has escrito no se ha guardado."
        confirmLabel="Descartar"
        destructive
        onConfirm={() => setLeaving((l) => l && { ...l, discard: true })}
        onCancel={() => setLeaving(null)}
      />
    </View>
  );
}

function Field({ label, error, children }: { label: string; error?: string; children: ReactNode }) {
  return (
    <View style={styles.field}>
      <Txt variant="label">{label}</Txt>
      {children}
      {error ? <Txt style={styles.error}>{error}</Txt> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 14, width: '100%', maxWidth: 720, alignSelf: 'center' },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: 14, gap: 12, ...shadow },
  field: { gap: 6 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  stepsBox: { alignItems: 'stretch', paddingVertical: 12 },
  steps: { minHeight: 140, textAlignVertical: 'top', lineHeight: 23 },
  footer: { gap: 6, paddingHorizontal: 16, paddingTop: 10, width: '100%', maxWidth: 440, alignSelf: 'center' },
  error: { fontFamily: fonts.bold, fontSize: 13, color: colors.danger },
});
