import { describe, expect, it } from 'vitest';
import { addDays, dayName, dayOf, defaultDays, forMeal, plannedOn, mondayOf, week, weekDays, weekTitle, weekday, type Menu } from './week';

describe('calendar', () => {
  it('finds the Monday of any day', () => {
    expect(mondayOf('2026-12-07')).toBe('2026-12-07'); // Monday
    expect(mondayOf('2026-12-13')).toBe('2026-12-07'); // Sunday
    expect(mondayOf('2027-01-01')).toBe('2026-12-28');
    expect(weekday('2026-12-05')).toBe(5); // Saturday
  });

  it('crosses months, years, leap days and daylight saving changes', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
    // Clocks change in Spain on the last Sundays of March and October.
    for (const monday of ['2027-03-22', '2027-03-29', '2027-10-25', '2027-11-01']) {
      const days = weekDays(monday);
      expect(new Set(days).size).toBe(7);
      expect(days.map(weekday)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    }
  });

  it('takes today from the local calendar, even just before midnight', () => {
    expect(dayOf(new Date(2026, 11, 5, 23, 59))).toBe('2026-12-05');
    expect(dayOf(new Date(2027, 0, 1, 0, 1))).toBe('2027-01-01');
  });

  it('names days and weeks in Spanish', () => {
    expect(dayName('2026-12-07')).toBe('Lunes 7');
    expect(weekTitle('2026-12-07')).toBe('7 – 13 dic 2026');
    expect(weekTitle('2026-11-30')).toBe('30 nov – 6 dic 2026');
    expect(weekTitle('2026-12-28')).toBe('28 dic 2026 – 3 ene 2027');
  });
});

describe('week', () => {
  const menu: Menu = {
    householdSize: 3,
    entries: [
      { id: 'a', date: '2026-12-07', meal: 'lunch', recipe: null, text: 'sopa' },
      { id: 'b', date: '2026-12-07', meal: 'lunch', recipe: null, text: 'pescado' },
      { id: 'c', date: '2026-12-20', meal: 'dinner', recipe: null, text: 'otra semana' },
    ],
    diners: [{ date: '2026-12-07', meal: 'dinner', diners: 5 }],
  };

  it('has 21 slots, empty or with several entries in order', () => {
    const days = week(menu, '2026-12-07');
    expect(days.flatMap((d) => d.slots)).toHaveLength(21);
    expect(days[0].slots[1].entries.map((e) => e.id)).toEqual(['a', 'b']);
    expect(days.flatMap((d) => d.slots.flatMap((s) => s.entries))).toHaveLength(2);
  });

  it('defaults diners to the household and marks the meals that differ', () => {
    const [monday] = week(menu, '2026-12-07');
    expect(monday.slots.map((s) => [s.diners, s.own])).toEqual([
      [3, false],
      [3, false],
      [5, true],
    ]);
    expect(week({ ...menu, householdSize: 5 }, '2026-12-07')[0].slots[2].own).toBe(false);
  });

  it('preselects from today to Sunday, a whole coming week and nothing of a past one', () => {
    expect(defaultDays('2026-11-30', '2026-12-05')).toEqual(['2026-12-05', '2026-12-06']);
    expect(defaultDays('2026-12-07', '2026-12-05')).toHaveLength(7);
    expect(defaultDays('2026-11-23', '2026-12-05')).toEqual([]);
    expect(defaultDays('2026-11-30', '2026-11-30')).toHaveLength(7);
  });

  it('summarises the recipes of a day, ignoring free text', () => {
    const planned: Menu = {
      ...menu,
      entries: [...menu.entries, { id: 'd', date: '2026-12-07', meal: 'dinner', recipe: { id: 'r', name: 'Paella', photo: null }, text: null }],
    };
    expect(plannedOn(planned, '2026-12-07')).toBe('Paella');
    expect(plannedOn(planned, '2026-12-20')).toBe('');
  });

  it('offers first the recipes tagged for the meal', () => {
    const recipes = [{ id: 1, tags: [] }, { id: 2, tags: ['Cena'] }, { id: 3, tags: ['Comida', 'Cena'] }];
    expect(forMeal(recipes, 'dinner').map((r) => r.id)).toEqual([2, 3, 1]);
    expect(forMeal(recipes, 'lunch').map((r) => r.id)).toEqual([3, 1, 2]);
  });
});
