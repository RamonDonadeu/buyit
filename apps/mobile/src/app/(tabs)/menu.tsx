import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { api } from '@/lib/api';
import { resourceData } from '@/lib/machines/resource';
import {
  MAX_DINERS,
  MEAL_LABEL,
  addDays,
  dayName,
  dayOf,
  mondayOf,
  week,
  weekTitle,
  type Day,
  type Meal,
  type MenuEntry,
} from '@/lib/machines/week';
import { useActiveHousehold } from '@/lib/use-active-household';
import { useRefreshOnFocus } from '@/lib/use-refresh-on-focus';
import { useResource } from '@/lib/use-resource';
import { Button } from '@/ui/button';
import { CopyWeek } from '@/ui/copy-week';
import { CountStepper } from '@/ui/count-stepper';
import { LoadFailed, Loading } from '@/ui/loading';
import { MenuAdd, type NewEntry } from '@/ui/menu-add';
import { MenuDay, type MenuActions } from '@/ui/menu-day';
import { Sheet } from '@/ui/sheet';
import { Txt } from '@/ui/text';
import { useToast } from '@/ui/toast';
import { colors, fonts, radius } from '@/ui/theme';

export default function MenuScreen() {
  const household = useActiveHousehold();
  if (!household.id) return household.failed ? <LoadFailed what="el menú" onRetry={household.retry} /> : <Loading />;
  return <WeeklyMenu key={household.id} householdId={household.id} />;
}

/** The one panel open over the week. */
type Panel =
  | { kind: 'none' }
  | { kind: 'add'; date: string; meal: Meal }
  | { kind: 'diners'; date: string; meal: Meal }
  | { kind: 'entry'; entry: MenuEntry };

function WeeklyMenu({ householdId }: { householdId: string }) {
  const router = useRouter();
  const toast = useToast();
  const [today, setToday] = useState(() => dayOf(new Date()));
  const [monday, setMonday] = useState(() => mondayOf(today));
  const [state, reload] = useResource(
    async () => ({ monday, menu: await api.menu(householdId, monday, addDays(monday, 6)) }),
    [monday],
  );
  useRefreshOnFocus(reload);
  // The app may stay open past midnight.
  useEffect(() => setToday(dayOf(new Date())), [state]);

  const data = resourceData(state);
  // Never show another week's meals under this week's dates.
  const days = useMemo(() => (data?.monday === monday ? week(data.menu, monday) : null), [data, monday]);
  const failed = !days && (state.status === 'failed' || (state.status === 'ready' && data?.monday !== monday));

  const [pulled, setPulled] = useState(false);
  useEffect(() => {
    if (state.status !== 'reloading') setPulled(false);
  }, [state.status]);

  const [panel, setPanel] = useState<Panel>({ kind: 'none' });
  const close = () => setPanel({ kind: 'none' });
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  /** Saves a change and reloads the week; false when it could not be saved. */
  const change = async (save: () => Promise<unknown>): Promise<boolean> => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    try {
      await save();
      return true;
    } catch {
      toast('No se pudo guardar el cambio', 'alert-circle');
      return false;
    } finally {
      running.current = false;
      setBusy(false);
      reload();
    }
  };

  const actions = useMemo<MenuActions>(
    () => ({
      add: (date, meal) => setPanel({ kind: 'add', date, meal }),
      diners: (date, meal) => setPanel({ kind: 'diners', date, meal }),
      open: (id) => router.push({ pathname: '/receta/[id]', params: { id } }),
      manage: (entry) => setPanel({ kind: 'entry', entry }),
    }),
    [router],
  );

  // On opening the current week, start at today rather than at Monday.
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrolled = useRef(false);
  const startAt = (date: string, y: number) => {
    if (scrolled.current || date !== today) return;
    scrolled.current = true;
    scroll.current?.scrollTo({ y: Math.max(0, y - 8), animated: false });
  };

  const add = async (entry: NewEntry) => {
    if (panel.kind !== 'add') return false;
    const ok = await change(() => api.addMenuEntry(householdId, { date: panel.date, meal: panel.meal, ...entry }));
    if (ok) close();
    return ok;
  };

  const thisWeek = mondayOf(today);
  const goTo = (to: string) => {
    setMonday(to);
    scroll.current?.scrollTo({ y: 0, animated: false });
  };

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.bar}>
        <ArrowButton icon="chevron-back" label="Semana anterior" onPress={() => goTo(addDays(monday, -7))} />
        <View style={styles.title}>
          <Txt variant="label" style={{ textAlign: 'center' }}>
            {weekTitle(monday)}
          </Txt>
          {monday !== thisWeek && (
            <Pressable onPress={() => goTo(thisWeek)} style={styles.back} accessibilityRole="button">
              <Txt style={styles.backText}>Volver a esta semana</Txt>
            </Pressable>
          )}
        </View>
        <ArrowButton icon="chevron-forward" label="Semana siguiente" onPress={() => goTo(addDays(monday, 7))} />
      </View>

      {days ? (
        <ScrollView
          ref={scroll}
          contentContainerStyle={styles.days}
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
        >
          <CopyWeek
            key={monday}
            householdId={householdId}
            monday={monday}
            planned={days.some((day) => day.slots.some((slot) => slot.entries.length > 0))}
            onCopied={reload}
          />
          {days.map((day) => (
            <View key={day.date} onLayout={(e) => startAt(day.date, e.nativeEvent.layout.y)}>
              <MenuDay day={day} today={day.date === today} actions={actions} />
            </View>
          ))}
        </ScrollView>
      ) : failed ? (
        <LoadFailed what="el menú" onRetry={reload} />
      ) : (
        <Loading />
      )}

      {days && (
        <View style={styles.footer}>
          <Button
            icon="cart"
            label="Añadir ingredientes a la lista"
            onPress={() => router.push({ pathname: '/menu-compra', params: { week: monday } })}
          />
        </View>
      )}

      <MenuAdd householdId={householdId} slot={panel.kind === 'add' ? panel : null} onAdd={add} onClose={close} />
      <DinersSheet
        days={days}
        panel={panel}
        busy={busy}
        onSet={(date, meal, diners) => change(() => api.setMenuDiners(householdId, { date, meal, diners }))}
        onClose={close}
      />
      <EntrySheet
        days={days}
        panel={panel}
        busy={busy}
        onMove={(id, by) => change(() => api.moveMenuEntry(id, by))}
        onRemove={async (id) => {
          if (await change(() => api.removeMenuEntry(id))) close();
        }}
        onClose={close}
      />
    </View>
  );
}

function ArrowButton({ icon, label, onPress }: { icon: 'chevron-back' | 'chevron-forward'; label: string; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.arrow, pressed && { opacity: 0.6 }]}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Ionicons name={icon} size={24} color={colors.primary} />
    </Pressable>
  );
}

function DinersSheet({
  days,
  panel,
  busy,
  onSet,
  onClose,
}: {
  days: Day[] | null;
  panel: Panel;
  busy: boolean;
  onSet: (date: string, meal: Meal, diners: number | null) => void;
  onClose: () => void;
}) {
  const open = panel.kind === 'diners' ? panel : null;
  const slot = open && days?.find((d) => d.date === open.date)?.slots.find((s) => s.meal === open.meal);
  // The tapped number shows at once, until the week is reloaded.
  const [typed, setTyped] = useState<number | null>(null);
  useEffect(() => setTyped(null), [open?.date, open?.meal, slot?.diners]);

  return (
    <Sheet
      visible={!!slot}
      title={open ? `Comensales · ${MEAL_LABEL[open.meal]} del ${dayName(open.date).toLowerCase()}` : ''}
      onClose={onClose}
    >
      {open && slot && (
        <>
          <View style={styles.center}>
            <CountStepper
              value={typed ?? slot.diners}
              onChange={(n) => {
                if (busy) return;
                setTyped(n);
                onSet(open.date, open.meal, n);
              }}
              label="comensales"
              max={MAX_DINERS}
            />
          </View>
          <Button kind="soft" label="Usar el tamaño de la casa" disabled={!slot.own || busy} onPress={() => onSet(open.date, open.meal, null)} />
        </>
      )}
    </Sheet>
  );
}

function EntrySheet({
  days,
  panel,
  busy,
  onMove,
  onRemove,
  onClose,
}: {
  days: Day[] | null;
  panel: Panel;
  busy: boolean;
  onMove: (id: string, by: -1 | 1) => void;
  onRemove: (id: string) => void;
  onClose: () => void;
}) {
  const entry = panel.kind === 'entry' ? panel.entry : null;
  const siblings = entry ? (days?.find((d) => d.date === entry.date)?.slots.find((s) => s.meal === entry.meal)?.entries ?? []) : [];
  const at = siblings.findIndex((e) => e.id === entry?.id);

  return (
    <Sheet visible={!!entry && at >= 0} title={entry?.recipe?.name ?? entry?.text ?? ''} onClose={onClose}>
      {entry && (
        <>
          {siblings.length > 1 && (
            <View style={styles.moves}>
              <Button kind="soft" icon="arrow-up" label="Subir" disabled={at <= 0 || busy} onPress={() => onMove(entry.id, -1)} style={{ flex: 1 }} />
              <Button
                kind="soft"
                icon="arrow-down"
                label="Bajar"
                disabled={at >= siblings.length - 1 || busy}
                onPress={() => onMove(entry.id, 1)}
                style={{ flex: 1 }}
              />
            </View>
          )}
          <Button kind="danger" icon="trash-outline" label="Quitar del menú" busy={busy} onPress={() => onRemove(entry.id)} />
        </>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingTop: 8, width: '100%', maxWidth: 720, alignSelf: 'center' },
  arrow: { width: 48, height: 48, borderRadius: radius.pill, backgroundColor: colors.primarySoft, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, alignItems: 'center' },
  back: { minHeight: 32, justifyContent: 'center', paddingHorizontal: 12 },
  backText: { fontFamily: fonts.bold, fontSize: 13, color: colors.primary },
  days: { padding: 16, gap: 12, width: '100%', maxWidth: 720, alignSelf: 'center' },
  footer: { paddingHorizontal: 16, paddingVertical: 10, width: '100%', maxWidth: 440, alignSelf: 'center' },
  center: { alignItems: 'center' },
  moves: { flexDirection: 'row', gap: 8 },
});
