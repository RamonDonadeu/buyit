/**
 * The weekly menu: calendar arithmetic on `YYYY-MM-DD` days and the week's slots. A day is a date,
 * not an instant, so all of it is done in UTC, where there is no daylight saving.
 */
export const MEALS = ['breakfast', 'lunch', 'dinner'] as const;
export type Meal = (typeof MEALS)[number];

export const MEAL_LABEL: Record<Meal, string> = { breakfast: 'Desayuno', lunch: 'Comida', dinner: 'Cena' };
/** The recipe tag that suits each meal. */
export const MEAL_TAG: Record<Meal, string> = { breakfast: 'Desayuno', lunch: 'Comida', dinner: 'Cena' };

export const MAX_DINERS = 99;

export interface MenuEntry {
  id: string;
  date: string;
  meal: Meal;
  recipe: { id: string; name: string; photo: string | null } | null;
  text: string | null;
}

export interface Menu {
  householdSize: number;
  entries: MenuEntry[];
  /** Only the meals whose diners differ from the household's size. */
  diners: { date: string; meal: Meal; diners: number }[];
}

export interface Slot {
  meal: Meal;
  entries: MenuEntry[];
  diners: number;
  /** The diners were set for this meal. */
  own: boolean;
}

export interface Day {
  date: string;
  slots: Slot[];
}

const DAY_MS = 86_400_000;
const WEEKDAYS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

const pad = (n: number) => String(n).padStart(2, '0');
const parts = (day: string) => day.split('-').map(Number) as [number, number, number];
const utc = (day: string) => {
  const [y, m, d] = parts(day);
  return Date.UTC(y, m - 1, d);
};
const format = (ms: number) => {
  const date = new Date(ms);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
};

/** The date on the user's calendar right now. */
export const dayOf = (now: Date) => `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

export const addDays = (day: string, days: number) => format(utc(day) + days * DAY_MS);

/** 0 for Monday to 6 for Sunday. */
export const weekday = (day: string) => (new Date(utc(day)).getUTCDay() + 6) % 7;

export const mondayOf = (day: string) => addDays(day, -weekday(day));

export const weekDays = (monday: string) => Array.from({ length: 7 }, (_, i) => addDays(monday, i));

/** "Lunes 7" */
export const dayName = (day: string) => `${WEEKDAYS[weekday(day)]} ${parts(day)[2]}`;

/** "7 – 13 dic 2026", "28 dic 2026 – 3 ene 2027" */
export function weekTitle(monday: string): string {
  const [y1, m1, d1] = parts(monday);
  const [y2, m2, d2] = parts(addDays(monday, 6));
  if (y1 !== y2) return `${d1} ${MONTHS[m1 - 1]} ${y1} – ${d2} ${MONTHS[m2 - 1]} ${y2}`;
  if (m1 !== m2) return `${d1} ${MONTHS[m1 - 1]} – ${d2} ${MONTHS[m2 - 1]} ${y2}`;
  return `${d1} – ${d2} ${MONTHS[m2 - 1]} ${y2}`;
}

/** The seven days from `monday`, each with its three meals, empty or not. */
export function week(menu: Menu, monday: string): Day[] {
  return weekDays(monday).map((date) => ({
    date,
    slots: MEALS.map((meal) => {
      const set = menu.diners.find((d) => d.date === date && d.meal === meal);
      return {
        meal,
        entries: menu.entries.filter((e) => e.date === date && e.meal === meal),
        diners: set?.diners ?? menu.householdSize,
        own: !!set && set.diners !== menu.householdSize,
      };
    }),
  }));
}

/**
 * The days whose ingredients are offered by default: from today to Sunday in the current week, the
 * whole of a coming one and none of a past one.
 */
export const defaultDays = (monday: string, today: string) => weekDays(monday).filter((day) => day >= today);

/** The recipes planned on a day, "Paella, Sopa"; empty when it has none. */
export const plannedOn = (menu: Menu, day: string) =>
  menu.entries
    .filter((e) => e.date === day && e.recipe)
    .map((e) => e.recipe!.name)
    .join(', ');

/** Recipes tagged for the meal first, otherwise in the order they came. */
export function forMeal<T extends { tags: string[] }>(recipes: T[], meal: Meal): T[] {
  const suits = (r: T) => Number(r.tags.includes(MEAL_TAG[meal]));
  return [...recipes].sort((a, b) => suits(b) - suits(a));
}
