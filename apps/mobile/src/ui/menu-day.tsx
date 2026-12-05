import { Ionicons } from '@expo/vector-icons';
import { memo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { photoUrl } from '@/lib/api';
import { MEAL_LABEL, dayName, type Day, type Meal, type MenuEntry, type Slot } from '@/lib/machines/week';
import { RecipePhoto } from './recipe-photo';
import { Txt } from './text';
import { colors, fonts, radius, shadow } from './theme';

export interface MenuActions {
  add: (date: string, meal: Meal) => void;
  diners: (date: string, meal: Meal) => void;
  /** Open the recipe of an entry. */
  open: (recipeId: string) => void;
  /** Move or remove an entry. */
  manage: (entry: MenuEntry) => void;
}

export const MenuDay = memo(function MenuDay({ day, today, actions }: { day: Day; today: boolean; actions: MenuActions }) {
  return (
    <View style={[styles.card, today && styles.today]}>
      <View style={styles.header}>
        <Txt variant="title" accessibilityRole="header">
          {dayName(day.date)}
        </Txt>
        {today && (
          <View style={styles.badge}>
            <Txt style={styles.badgeText}>Hoy</Txt>
          </View>
        )}
      </View>
      {day.slots.map((slot) => (
        <MealSlot key={slot.meal} date={day.date} slot={slot} actions={actions} />
      ))}
    </View>
  );
});

function MealSlot({ date, slot, actions }: { date: string; slot: Slot; actions: MenuActions }) {
  const meal = MEAL_LABEL[slot.meal];
  const where = `${meal.toLowerCase()} del ${dayName(date).toLowerCase()}`;
  return (
    <View style={styles.slot}>
      <View style={styles.slotHeader}>
        <Txt style={styles.meal}>{meal}</Txt>
        <Pressable
          onPress={() => actions.diners(date, slot.meal)}
          style={({ pressed }) => [styles.diners, slot.own && styles.dinersOwn, pressed && { opacity: 0.6 }]}
          accessibilityRole="button"
          accessibilityLabel={`Comensales de la ${where}: ${slot.diners}`}
        >
          <Ionicons name="people" size={16} color={slot.own ? colors.white : colors.muted} />
          <Txt style={[styles.dinersText, slot.own && { color: colors.white }]}>{slot.diners}</Txt>
        </Pressable>
        <Pressable
          onPress={() => actions.add(date, slot.meal)}
          style={({ pressed }) => [styles.add, pressed && { opacity: 0.6 }]}
          accessibilityRole="button"
          accessibilityLabel={`Añadir a la ${where}`}
        >
          <Ionicons name="add" size={22} color={colors.primary} />
        </Pressable>
      </View>
      {slot.entries.map((entry) => {
        const name = entry.recipe?.name ?? entry.text ?? '';
        return (
          <View key={entry.id} style={styles.entry}>
            <Pressable
              onPress={() => (entry.recipe ? actions.open(entry.recipe.id) : actions.manage(entry))}
              style={({ pressed }) => [styles.entryMain, pressed && { opacity: 0.6 }]}
              accessibilityRole="button"
            >
              {entry.recipe ? (
                <RecipePhoto uri={photoUrl(entry.recipe.photo)} label="" box={styles.thumb} icon={18} />
              ) : (
                <View style={[styles.thumb, styles.note]}>
                  <Ionicons name="chatbox-ellipses-outline" size={18} color={colors.muted} />
                </View>
              )}
              <Txt style={[styles.name, !entry.recipe && styles.text]} numberOfLines={2}>
                {name}
              </Txt>
            </Pressable>
            <Pressable
              onPress={() => actions.manage(entry)}
              style={({ pressed }) => [styles.more, pressed && { opacity: 0.6 }]}
              accessibilityRole="button"
              accessibilityLabel={`Opciones de ${name}`}
            >
              <Ionicons name="ellipsis-vertical" size={18} color={colors.muted} />
            </Pressable>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 2,
    borderColor: colors.surface,
    padding: 12,
    gap: 6,
    ...shadow,
  },
  today: { borderColor: colors.primary },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  badge: { backgroundColor: colors.primary, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 2 },
  badgeText: { fontFamily: fonts.black, fontSize: 12, color: colors.white },
  slot: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingTop: 4, gap: 4 },
  slotHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  meal: { flex: 1, fontFamily: fonts.bold, fontSize: 14, color: colors.muted },
  diners: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    minWidth: 56,
    height: 44,
    paddingHorizontal: 10,
    borderRadius: radius.pill,
  },
  dinersOwn: { backgroundColor: colors.primary },
  dinersText: { fontFamily: fonts.bold, fontSize: 14, color: colors.muted },
  add: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  entry: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  entryMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48 },
  thumb: { width: 40, height: 40, borderRadius: radius.sm },
  note: { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
  name: { flex: 1, fontFamily: fonts.bold, fontSize: 15 },
  text: { fontFamily: fonts.semibold, color: colors.muted },
  more: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
