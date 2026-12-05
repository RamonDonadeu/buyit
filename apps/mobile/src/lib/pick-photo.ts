import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { PhotoError, encodeWithin } from './machines/photo';

export type PhotoSource = 'camera' | 'library';

/** A photo ready to upload: a small upright JPEG without metadata. */
export interface PickedPhoto {
  /** For the preview. */
  uri: string;
  body: Blob;
}

/**
 * Lets the user take or choose a photo; null when they cancel. `onChosen` fires before the
 * (slow) re-encoding starts. Web: see pick-photo.web.ts.
 */
export async function pickPhoto(source: PhotoSource, onChosen: () => void): Promise<PickedPhoto | null> {
  if (source === 'camera' && !(await ImagePicker.requestCameraPermissionsAsync()).granted) {
    throw new PhotoError('permission');
  }
  const open = source === 'camera' ? ImagePicker.launchCameraAsync : ImagePicker.launchImageLibraryAsync;
  const result = await open({ mediaTypes: ['images'], quality: 1 });
  if (result.canceled) return null;
  onChosen();
  const asset = result.assets[0];
  return encodeWithin(async ({ side, quality }) => {
    const context = ImageManipulator.manipulate(asset.uri);
    if (Math.max(asset.width, asset.height) > side) {
      context.resize(asset.width >= asset.height ? { width: side } : { height: side });
    }
    const image = await context.renderAsync();
    const saved = await image.saveAsync({ compress: quality, format: SaveFormat.JPEG });
    return { uri: saved.uri, body: await (await fetch(saved.uri)).blob() };
  });
}
