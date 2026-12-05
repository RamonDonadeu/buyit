/** "4 raciones · 45 min · 6 ingredientes" */
export function recipeFacts(r: { servings: number; prepMinutes: number | null; ingredientCount?: number }): string {
  return [
    r.servings === 1 ? '1 ración' : `${r.servings} raciones`,
    r.prepMinutes ? `${r.prepMinutes} min` : null,
    r.ingredientCount === undefined ? null : r.ingredientCount === 1 ? '1 ingrediente' : `${r.ingredientCount} ingredientes`,
  ]
    .filter(Boolean)
    .join(' · ');
}
