import { ScrollView } from 'react-native';
import { EmptyState } from '@/ui/empty-state';

export default function MenuScreen() {
  return (
    <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }}>
      <EmptyState
        icon="calendar-outline"
        title="Menú semanal, muy pronto"
        text="Planifica comidas y cenas de la semana y mira cuánto cuesta cada receta y el total para toda tu familia en tu supermercado favorito."
      />
    </ScrollView>
  );
}
