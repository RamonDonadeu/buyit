import type { Ionicons } from '@expo/vector-icons';

type Icon = keyof typeof Ionicons.glyphMap;

/** Icon for each top-level category of the shared tree (Mercadona's names). */
const ICONS: Record<string, Icon> = {
  'Aceite, especias y salsas': 'flask-outline',
  'Agua y refrescos': 'water-outline',
  Aperitivos: 'pizza-outline',
  'Arroz, legumbres y pasta': 'restaurant-outline',
  'Azúcar, caramelos y chocolate': 'ice-cream-outline',
  Bebé: 'happy-outline',
  Bodega: 'wine-outline',
  'Cacao, café e infusiones': 'cafe-outline',
  Carne: 'flame-outline',
  'Cereales y galletas': 'nutrition-outline',
  'Charcutería y quesos': 'restaurant-outline',
  Congelados: 'snow-outline',
  'Conservas, caldos y cremas': 'file-tray-stacked-outline',
  'Cuidado del cabello': 'cut-outline',
  'Cuidado facial y corporal': 'body-outline',
  'Fitoterapia y parafarmacia': 'medkit-outline',
  'Fruta y verdura': 'leaf-outline',
  'Huevos, leche y mantequilla': 'egg-outline',
  'Limpieza y hogar': 'sparkles-outline',
  Maquillaje: 'color-palette-outline',
  'Marisco y pescado': 'fish-outline',
  Mascotas: 'paw-outline',
  'Panadería y pastelería': 'storefront-outline',
  'Pizzas y platos preparados': 'pizza-outline',
  'Postres y yogures': 'ice-cream-outline',
  Zumos: 'beer-outline',
};

export const categoryIcon = (name: string): Icon => ICONS[name] ?? 'pricetags-outline';
