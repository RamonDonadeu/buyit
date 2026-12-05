import { useListStore } from './list-store';

/**
 * The household everything shared (recipes, menu) belongs to: the one of the active list.
 * Follows the lists' own load state, since the household is only known once they are in.
 */
export function useActiveHousehold() {
  const { status, lists, activeId, retryLoad } = useListStore();
  const id = lists.find((l) => l.id === activeId)?.householdId ?? null;
  return { id, failed: status === 'failed', retry: retryLoad };
}
