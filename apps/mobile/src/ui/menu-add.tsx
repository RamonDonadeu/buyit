import { Ionicons } from '@expo/vector-icons';
import { useEffect, useRef, useState } from 'react';
import { FlatList, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, photoUrl } from '@/lib/api';
import { keepKeyboard } from '@/lib/keyboard';
import { TAGS } from '@/lib/machines/recipe-form';
import { resourceData } from '@/lib/machines/resource';
import { MEAL_LABEL, dayName, forMeal, type Meal } from '@/lib/machines/week';
import { useResource } from '@/lib/use-resource';
import { Button } from './button';
import { EmptyState } from './empty-state';
import { LoadFailed, Loading } from './loading';
import { recipeFacts } from './recipe-facts';
import { RecipePhoto } from './recipe-photo';
import { SearchBox } from './search-box';
import { Chip } from './store-filter';
import { Txt } from './text';
import { TextField } from './text-field';
import { colors, fonts, radius, shadow } from './theme';

export type NewEntry = { recipeId: string } | { text: string };

/** Full-screen "what do we eat": a recipe of the household, or free text. */
export function MenuAdd({
  householdId,
  slot,
  onAdd,
  onClose,
}: {
  householdId: string;
  /** The meal being filled; null keeps it closed. */
  slot: { date: string; meal: Meal } | null;
  /** Resolves to false when it could not be saved, which keeps this open. */
  onAdd: (entry: NewEntry) => Promise<boolean>;
  onClose: () => void;
}) {
  return (
    <Modal visible={!!slot} animationType="slide" onRequestClose={onClose}>
      {slot && <Content householdId={householdId} slot={slot} onAdd={onAdd} onClose={onClose} />}
    </Modal>
  );
}

function Content({
  householdId,
  slot,
  onAdd,
  onClose,
}: {
  householdId: string;
  slot: { date: string; meal: Meal };
  onAdd: (entry: NewEntry) => Promise<boolean>;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [note, setNote] = useState('');
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [tag, setTag] = useState<string | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setQuery(text.trim()), 250);
    return () => clearTimeout(t);
  }, [text]);

  const [state, reload] = useResource(
    async () => ({
      recipes: await api.recipes(householdId, { q: query, tags: tag ? [tag] : [] }),
      filtered: !!query || !!tag,
    }),
    [query, tag],
  );
  const data = resourceData(state);

  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const add = async (entry: NewEntry) => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setFailed(false);
    const ok = await onAdd(entry);
    sending.current = false;
    setBusy(false);
    setFailed(!ok);
  };
  const addNote = () => note.trim() && add({ text: note.trim() });

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Txt variant="title" style={{ flex: 1 }}>
          {MEAL_LABEL[slot.meal]} · {dayName(slot.date)}
        </Txt>
        <Pressable onPress={onClose} style={styles.close} accessibilityRole="button" accessibilityLabel="Cerrar">
          <Ionicons name="close" size={26} color={colors.text} />
        </Pressable>
      </View>

      <FlatList
        data={data ? forMeal(data.recipes, slot.meal) : []}
        keyExtractor={(r) => r.id}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.list, { paddingBottom: 16 + insets.bottom }]}
        ListHeaderComponent={
          <View style={styles.top}>
            <View style={styles.noteRow}>
              <TextField
                style={{ flex: 1 }}
                placeholder="Escribir: fuera, sobras…"
                accessibilityLabel="Texto libre"
                value={note}
                onChangeText={setNote}
                maxLength={120}
                returnKeyType="done"
                onSubmitEditing={addNote}
              />
              <Button {...keepKeyboard} kind="soft" label="Añadir" disabled={!note.trim() || busy} onPress={addNote} />
            </View>
            {failed && (
              <Txt style={styles.error} accessibilityLiveRegion="polite">
                No se pudo añadir. Comprueba tu conexión e inténtalo de nuevo.
              </Txt>
            )}
            <Txt variant="label">O elige una receta</Txt>
            <View style={styles.search}>
              <SearchBox value={text} onChange={setText} placeholder="Buscar recetas" />
            </View>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.chips}
            >
              {TAGS.map((t) => (
                <Chip key={t} tall label={t} active={tag === t} onPress={() => setTag((current) => (current === t ? null : t))} />
              ))}
            </ScrollView>
          </View>
        }
        renderItem={({ item }) => (
          <Pressable
            onPress={() => add({ recipeId: item.id })}
            disabled={busy}
            style={({ pressed }) => [styles.recipe, (pressed || busy) && { opacity: 0.6 }]}
            accessibilityRole="button"
          >
            <RecipePhoto uri={photoUrl(item.photo)} label="" box={styles.thumb} icon={22} />
            <View style={{ flex: 1 }}>
              <Txt variant="label" numberOfLines={2}>
                {item.name}
              </Txt>
              <Txt variant="caption">{recipeFacts(item)}</Txt>
            </View>
            <Ionicons name="add-circle" size={26} color={colors.primary} />
          </Pressable>
        )}
        ListEmptyComponent={
          data ? (
            <EmptyState
              icon="restaurant-outline"
              title={data.filtered ? 'Sin resultados' : 'Aún no hay recetas'}
              text={data.filtered ? 'Ninguna receta coincide.' : 'Créalas en la pestaña Recetas, o escribe un texto arriba.'}
            />
          ) : state.status === 'failed' ? (
            <LoadFailed what="tus recetas" onRetry={reload} />
          ) : (
            <Loading />
          )
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 16, paddingRight: 6, paddingTop: 8 },
  close: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  list: { padding: 16, gap: 8, width: '100%', maxWidth: 720, alignSelf: 'center' },
  top: { gap: 10 },
  noteRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  search: { marginHorizontal: -16 },
  chips: { gap: 8 },
  recipe: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 64,
    padding: 10,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    ...shadow,
  },
  thumb: { width: 52, height: 52, borderRadius: radius.md },
  error: { fontFamily: fonts.bold, fontSize: 13, color: colors.danger },
});
