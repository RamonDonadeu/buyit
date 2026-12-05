import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { PhotoError } from '@/lib/machines/photo';
import { pickPhoto, type PhotoSource, type PickedPhoto } from '@/lib/pick-photo';
import { Button } from './button';
import { RecipePhoto } from './recipe-photo';
import { Txt } from './text';
import { colors, fonts, radius } from './theme';

const PICK_ERRORS: Record<PhotoError['reason'], string> = {
  unreadable: 'No se pudo leer la foto. Elige una imagen (JPG, PNG o similar).',
  permission: 'Buy It no tiene permiso para usar la cámara. Actívalo en los ajustes del teléfono.',
};

/** The editor's photo: preview, take or choose, remove. */
export function PhotoField({
  uri,
  onPick,
  onRemove,
}: {
  uri: string | null;
  onPick: (photo: PickedPhoto) => void;
  onRemove: () => void;
}) {
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pick = async (source: PhotoSource) => {
    setError(null);
    try {
      const photo = await pickPhoto(source, () => setPreparing(true));
      if (photo) onPick(photo);
    } catch (e) {
      setError(PICK_ERRORS[e instanceof PhotoError ? e.reason : 'unreadable']);
    } finally {
      setPreparing(false);
    }
  };

  return (
    <View style={styles.field}>
      <Txt variant="label">Foto</Txt>
      {uri ? <RecipePhoto uri={uri} label="Foto de la receta" box={styles.preview} /> : null}
      <View style={styles.actions}>
        <Button
          kind="soft"
          icon="camera-outline"
          label="Hacer foto"
          busy={preparing}
          onPress={() => pick('camera')}
          style={styles.action}
        />
        <Button
          kind="soft"
          icon="images-outline"
          label="Galería"
          accessibilityLabel="Elegir de la galería"
          disabled={preparing}
          onPress={() => pick('library')}
          style={styles.action}
        />
      </View>
      {uri ? <Button kind="danger" icon="trash-outline" label="Quitar foto" disabled={preparing} onPress={onRemove} /> : null}
      {error ? (
        <Txt style={styles.error} accessibilityLiveRegion="polite">
          {error}
        </Txt>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: 8 },
  preview: { width: '100%', aspectRatio: 4 / 3, borderRadius: radius.md },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  action: { flexGrow: 1, flexBasis: 130 },
  error: { fontFamily: fonts.bold, fontSize: 13, color: colors.danger },
});
