import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api } from '@/lib/api';
import { resourceData } from '@/lib/machines/resource';
import { addDays, dayName, dayOf, defaultDays, mondayOf, plannedOn, weekDays, weekTitle } from '@/lib/machines/week';
import { useActiveHousehold } from '@/lib/use-active-household';
import { useResource } from '@/lib/use-resource';
import { AppHeader } from '@/ui/app-header';
import { Button } from '@/ui/button';
import { EmptyState } from '@/ui/empty-state';
import { IngredientReview } from '@/ui/ingredient-review';
import { LoadFailed, Loading } from '@/ui/loading';
import { tap } from '@/ui/qty-stepper';
import { Txt } from '@/ui/text';
import { colors, radius, shadow } from '@/ui/theme';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Sending the ingredients of the menu of the week in `?week=`: first the days, then the review. */
export default function MenuShoppingScreen() {
  const { week } = useLocalSearchParams<{ week?: string }>();
  const household = useActiveHousehold();
  const [today] = useState(() => dayOf(new Date()));
  const monday = mondayOf(week && DAY.test(week) ? week : today);

  return (
    <View style={{ flex: 1 }}>
      <AppHeader subtitle="Ingredientes del menú" back />
      {household.id ? (
        <Steps key={`${household.id}|${monday}`} householdId={household.id} monday={monday} today={today} />
      ) : household.failed ? (
        <LoadFailed what="el menú" onRetry={household.retry} />
      ) : (
        <Loading />
      )}
    </View>
  );
}

function Steps({ householdId, monday, today }: { householdId: string; monday: string; today: string }) {
  const [days, setDays] = useState(() => defaultDays(monday, today));
  const [reviewing, setReviewing] = useState(false);

  return reviewing ? (
    <Review householdId={householdId} days={days} onBack={() => setReviewing(false)} />
  ) : (
    <Days
      householdId={householdId}
      monday={monday}
      today={today}
      chosen={days}
      onToggle={(day) => setDays((all) => (all.includes(day) ? all.filter((d) => d !== day) : [...all, day].sort()))}
      onContinue={() => setReviewing(true)}
    />
  );
}

function Days({
  householdId,
  monday,
  today,
  chosen,
  onToggle,
  onContinue,
}: {
  householdId: string;
  monday: string;
  today: string;
  chosen: string[];
  onToggle: (day: string) => void;
  onContinue: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [state, reload] = useResource(() => api.menu(householdId, monday, addDays(monday, 6)), []);
  const menu = resourceData(state);
  if (!menu) return state.status === 'failed' ? <LoadFailed what="el menú" onRetry={reload} /> : <Loading />;

  return (
    <View style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={styles.content}>
        <Txt variant="title">¿Para qué días?</Txt>
        <Txt variant="caption">Semana del {weekTitle(monday)}</Txt>
        {weekDays(monday).map((day) => {
          const on = chosen.includes(day);
          return (
            <Pressable
              key={day}
              onPress={() => {
                tap();
                onToggle(day);
              }}
              style={({ pressed }) => [styles.day, pressed && { opacity: 0.7 }]}
              accessibilityRole="checkbox"
              aria-checked={on}
              accessibilityLabel={dayName(day)}
            >
              <View style={[styles.box, on && styles.boxOn]}>
                {on && <Ionicons name="checkmark" size={18} color={colors.white} />}
              </View>
              <View style={{ flex: 1 }}>
                <Txt variant="label">
                  {dayName(day)}
                  {day === today ? ' · Hoy' : ''}
                </Txt>
                <Txt variant="caption" numberOfLines={2}>
                  {plannedOn(menu, day) || 'Sin recetas'}
                </Txt>
              </View>
            </Pressable>
          );
        })}
      </ScrollView>
      <View style={[styles.footer, { paddingBottom: 10 + insets.bottom }]}>
        <Button
          icon="arrow-forward"
          label={chosen.length === 0 ? 'Elige algún día' : `Continuar con ${chosen.length} ${chosen.length === 1 ? 'día' : 'días'}`}
          disabled={chosen.length === 0}
          onPress={onContinue}
        />
      </View>
    </View>
  );
}

function Review({ householdId, days, onBack }: { householdId: string; days: string[]; onBack: () => void }) {
  const [state, reload] = useResource(() => api.menuIngredients(householdId, days), []);
  const data = resourceData(state);
  const back = <Button kind="soft" icon="calendar-outline" label="Cambiar días" onPress={onBack} />;

  if (!data) return state.status === 'failed' ? <LoadFailed what="los ingredientes" onRetry={reload} /> : <Loading />;
  if (data.ingredients.length === 0) {
    return (
      <EmptyState
        icon="restaurant-outline"
        title="No hay ingredientes"
        text="Los días elegidos no tienen recetas con ingredientes. Los huecos vacíos y el texto libre no añaden nada."
      >
        {back}
      </EmptyState>
    );
  }
  return <IngredientReview householdId={householdId} wanted={data.ingredients} home="/menu" controls={back} />;
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 8, width: '100%', maxWidth: 720, alignSelf: 'center' },
  day: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 60,
    padding: 12,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    ...shadow,
  },
  box: {
    width: 28,
    height: 28,
    borderRadius: radius.sm,
    borderWidth: 2,
    borderColor: colors.muted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  footer: { paddingHorizontal: 16, paddingTop: 10, width: '100%', maxWidth: 440, alignSelf: 'center' },
});
