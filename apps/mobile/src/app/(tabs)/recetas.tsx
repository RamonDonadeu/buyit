import { ScrollView } from 'react-native';
import { EmptyState } from '@/ui/empty-state';

export default function RecetasScreen() {
  return (
    <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }}>
      <EmptyState
        icon="restaurant-outline"
        title="Recetas, muy pronto"
        text="Guarda tus recetas, añade sus ingredientes a la lista con un toque y conoce su coste por ración."
      />
    </ScrollView>
  );
}
