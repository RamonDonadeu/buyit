import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { colors } from './theme';

/** App mark: a basket on a rounded green tile, with a tangerine "sun". */
export function Logo({ size = 40, inverted = false }: { size?: number; inverted?: boolean }) {
  const tile = inverted ? colors.white : colors.primary;
  const ink = inverted ? colors.primary : colors.white;
  return (
    <Svg width={size} height={size} viewBox="0 0 48 48">
      <Rect width={48} height={48} rx={14} fill={tile} />
      <Path d="M16 21a8 8 0 0 1 16 0" stroke={ink} strokeWidth={3.5} fill="none" strokeLinecap="round" />
      <Path d="M10 21h28l-3.3 14.3A3 3 0 0 1 31.8 38H16.2a3 3 0 0 1-2.9-2.7L10 21z" fill={ink} />
      <Path d="M19 26v7M24 26v7M29 26v7" stroke={tile} strokeWidth={2.4} strokeLinecap="round" />
      <Circle cx={36} cy={12} r={4.5} fill={colors.accent} />
    </Svg>
  );
}
