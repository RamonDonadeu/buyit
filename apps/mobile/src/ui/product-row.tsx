import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { memo, useMemo, useRef } from 'react';
import { Animated, PanResponder, Platform, Pressable, StyleSheet, View } from 'react-native';
import type { ListItem, ProductHit } from '@/lib/api';
import { QtyStepper, tap } from './qty-stepper';
import { Txt } from './text';
import { colors, euro, fonts, radius, shadow } from './theme';

const SWIPE_TRIGGER = 72;
const SWIPE_MAX = 120;
const native = Platform.OS !== 'web';

interface Props {
  product: ProductHit;
  inList: ListItem | undefined;
  isFavorite: boolean;
  showStore: boolean;
  onQty: (p: ProductHit, qty: number) => void;
  onToggleFavorite: (p: ProductHit) => void;
}

/**
 * Catalog product with quantity stepper. Swipe it sideways (or tap the star) to toggle favorite.
 * Rows already on the active list are tinted with a green bar so you can see them at a glance.
 */
export const ProductRow = memo(function ProductRow({ product: p, inList, isFavorite, showStore, onQty, onToggleFavorite }: Props) {
  const x = useRef(new Animated.Value(0)).current;
  const toggleRef = useRef(() => onToggleFavorite(p));
  toggleRef.current = () => onToggleFavorite(p);

  const pan = useMemo(
    () =>
      PanResponder.create({
        // Claim only clearly horizontal drags so vertical scrolling keeps working.
        onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.6,
        onPanResponderTerminationRequest: () => false,
        onPanResponderMove: (_, g) => x.setValue(Math.max(-SWIPE_MAX, Math.min(SWIPE_MAX, g.dx))),
        onPanResponderRelease: (_, g) => {
          if (Math.abs(g.dx) > SWIPE_TRIGGER) {
            tap();
            toggleRef.current();
          }
          Animated.spring(x, { toValue: 0, useNativeDriver: native, friction: 6 }).start();
        },
        onPanResponderTerminate: () => Animated.spring(x, { toValue: 0, useNativeDriver: native }).start(),
      }),
    [x],
  );

  const qty = inList?.quantity ?? 0;
  const ref = p.referencePrice && p.referenceFormat ? `${euro(p.referencePrice)}/${p.referenceFormat}` : null;
  const discount =
    p.regularPrice && p.price && Number(p.regularPrice) > Number(p.price)
      ? Math.round((1 - Number(p.price) / Number(p.regularPrice)) * 100)
      : 0;
  const hint = isFavorite ? 'Quitar de favoritos' : 'Añadir a favoritos';
  const revealOpacity = x.interpolate({ inputRange: [-SWIPE_TRIGGER, -10, 0, 10, SWIPE_TRIGGER], outputRange: [1, 0.3, 0, 0.3, 1] });

  return (
    <View style={styles.wrap}>
      <Animated.View aria-hidden style={[styles.reveal, { opacity: revealOpacity }]}>
        <View style={styles.revealSide}>
          <Ionicons name={isFavorite ? 'star-outline' : 'star'} size={22} color={colors.white} />
          <Txt style={styles.revealText}>{hint}</Txt>
        </View>
        <View style={styles.revealSide}>
          <Txt style={styles.revealText}>{hint}</Txt>
          <Ionicons name={isFavorite ? 'star-outline' : 'star'} size={22} color={colors.white} />
        </View>
      </Animated.View>

      <Animated.View {...pan.panHandlers} style={[styles.row, qty > 0 && styles.rowOn, { transform: [{ translateX: x }] }]}>
        {qty > 0 && <View style={styles.rowBar} />}
        <View>
          {p.thumbnail ? <Image source={p.thumbnail} style={styles.thumb} contentFit="cover" /> : <View style={styles.thumb} />}
          <Pressable
            onPress={() => {
              tap();
              onToggleFavorite(p);
            }}
            hitSlop={8}
            style={[styles.star, isFavorite && styles.starOn]}
            accessibilityRole="button"
            accessibilityLabel={hint}
          >
            <Ionicons name={isFavorite ? 'star' : 'star-outline'} size={14} color={isFavorite ? colors.white : colors.muted} />
          </Pressable>
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Txt style={styles.name} numberOfLines={2}>
            {p.name}
          </Txt>
          <Txt variant="caption" numberOfLines={1}>
            {[p.packaging, ref].filter(Boolean).join(' · ')}
          </Txt>
          {showStore && <Txt style={styles.store}>{p.storeName}</Txt>}
          {inList?.checked && <Txt style={styles.inCart}>✓ Ya en el carrito</Txt>}
        </View>
        <View style={styles.right}>
          {discount ? (
            <View style={styles.offerRow}>
              <Txt style={styles.regular}>{euro(p.regularPrice!)}</Txt>
              <View style={styles.badge}>
                <Txt style={styles.badgeText}>-{discount}%</Txt>
              </View>
            </View>
          ) : null}
          {p.price ? <Txt style={[styles.price, discount ? { color: colors.danger } : null]}>{euro(p.price)}</Txt> : null}
          <QtyStepper qty={qty} onChange={(n) => onQty(p, n)} />
        </View>
      </Animated.View>
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: { borderRadius: radius.lg },
  reveal: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: radius.lg,
    backgroundColor: colors.accent,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
  },
  revealSide: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '45%' },
  revealText: { fontFamily: fonts.bold, color: colors.white, fontSize: 12 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    overflow: 'hidden',
    ...shadow,
  },
  rowOn: { backgroundColor: '#EEF7F1' },
  rowBar: { position: 'absolute', left: 0, top: 0, bottom: 0, width: 5, backgroundColor: colors.primary },
  thumb: { width: 60, height: 60, borderRadius: radius.sm, backgroundColor: colors.bg },
  star: {
    position: 'absolute',
    top: -6,
    left: -6,
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  starOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  name: { fontFamily: fonts.bold, fontSize: 15, lineHeight: 19 },
  store: { fontFamily: fonts.bold, fontSize: 12, color: colors.accent },
  inCart: { fontFamily: fonts.bold, fontSize: 12, color: colors.primary },
  right: { alignItems: 'flex-end', gap: 8 },
  price: { fontFamily: fonts.black, fontSize: 17, color: colors.text },
  offerRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: -6 },
  regular: { fontFamily: fonts.semibold, fontSize: 12, color: colors.muted, textDecorationLine: 'line-through' },
  badge: { backgroundColor: colors.danger, borderRadius: radius.sm, paddingHorizontal: 5, paddingVertical: 1 },
  badgeText: { fontFamily: fonts.black, fontSize: 11, color: colors.white },
});
