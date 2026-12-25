import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useToast } from '@/ui/toast';
import { api, type ProductHit } from './api';
import { useAuth } from './auth';

interface Favorites {
  ids: Set<string>;
  isFavorite: (productId: string) => boolean;
  toggle: (p: Pick<ProductHit, 'id' | 'name'>) => void;
}

const Ctx = createContext<Favorites | null>(null);

/** The user's favorite products; toggling is instant and synced in the background. */
export function FavoritesProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const { status } = useAuth();
  const [ids, setIds] = useState<Set<string>>(new Set());

  // Once the server confirms the session: opened offline, asking before would leave them unloaded.
  useEffect(() => {
    if (status !== 'signedIn') return;
    api
      .favoriteIds()
      .then((list) => setIds(new Set(list)))
      .catch(() => {});
  }, [status]);

  const toggle = useCallback(
    (p: Pick<ProductHit, 'id' | 'name'>) => {
      const adding = !ids.has(p.id);
      setIds((prev) => {
        const next = new Set(prev);
        if (adding) next.add(p.id);
        else next.delete(p.id);
        return next;
      });
      toast(adding ? `★ ${p.name} en favoritos` : `${p.name} ya no es favorito`, adding ? 'star' : 'star-outline');
      (adding ? api.addFavorite(p.id) : api.removeFavorite(p.id)).catch(() => {
        // Roll back if the server rejected it.
        setIds((prev) => {
          const next = new Set(prev);
          if (adding) next.delete(p.id);
          else next.add(p.id);
          return next;
        });
        toast('No se pudo guardar el favorito', 'alert-circle');
      });
    },
    [ids, toast],
  );

  return (
    <Ctx.Provider value={{ ids, isFavorite: (id) => ids.has(id), toggle }}>{children}</Ctx.Provider>
  );
}

export function useFavorites() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useFavorites must be used inside FavoritesProvider');
  return ctx;
}
