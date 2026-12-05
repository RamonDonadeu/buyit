import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { StyleSheet, View, type DimensionValue } from 'react-native';
import { colors } from './theme';

interface Box {
  width?: DimensionValue;
  height?: DimensionValue;
  aspectRatio?: number;
  borderRadius?: number;
}

/** A recipe's photo in a fixed box, with a placeholder when there is none or it cannot be loaded. */
export function RecipePhoto({ uri, label, box, icon = 28 }: { uri: string | null; label: string; box: Box; icon?: number }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [uri]);

  return (
    <View style={[styles.box, box]}>
      {uri && !broken ? (
        <Image
          source={{ uri }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          transition={150}
          accessibilityLabel={label}
          onError={() => setBroken(true)}
        />
      ) : (
        <Ionicons name="restaurant-outline" size={icon} color={colors.primary} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primarySoft },
});
