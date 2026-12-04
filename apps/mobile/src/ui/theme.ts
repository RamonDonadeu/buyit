// Visual identity of Buy It: basil green + tangerine on a warm cream background.
export const BRAND = 'Buy It';

export const colors = {
  primary: '#1F7A4D',
  primaryDark: '#145234',
  primarySoft: '#E4F2EA',
  accent: '#FF7A45',
  accentSoft: '#FFEADF',
  bg: '#F7F4EE',
  surface: '#FFFFFF',
  text: '#1B2420',
  muted: '#6B756F',
  faint: '#A3ABA6',
  border: '#E7E2D8',
  focusHalo: 'rgba(31, 122, 77, 0.22)',
  danger: '#C2410C',
  white: '#FFFFFF',
};

export const fonts = {
  regular: 'Nunito_400Regular',
  semibold: 'Nunito_600SemiBold',
  bold: 'Nunito_700Bold',
  black: 'Nunito_800ExtraBold',
};

export const radius = { sm: 8, md: 12, lg: 16, pill: 999 };

/** Room for the tabs themselves; the bottom safe area inset goes on top of it. */
export const TAB_BAR_HEIGHT = 64;

export const shadow = {
  shadowColor: '#1B2420',
  shadowOpacity: 0.06,
  shadowRadius: 10,
  shadowOffset: { width: 0, height: 3 },
  elevation: 2,
};

export const euro = (n: number | string) => `${Number(n).toFixed(2).replace('.', ',')} €`;
