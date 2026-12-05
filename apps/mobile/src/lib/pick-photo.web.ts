import { PhotoError, encodeWithin, fit } from './machines/photo';
import type { PhotoSource, PickedPhoto } from './pick-photo';

export type { PhotoSource, PickedPhoto } from './pick-photo';

/** The browser's own file dialog; on phones it offers the camera and the gallery. */
function chooseFile(source: PhotoSource): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    if (source === 'camera') input.setAttribute('capture', 'environment');
    input.hidden = true;
    const done = () => {
      input.remove();
      resolve(input.files?.[0] ?? null);
    };
    input.addEventListener('change', done);
    input.addEventListener('cancel', done);
    document.body.appendChild(input);
    input.click();
  });
}

/** Browsers draw an <img> the right way up, whatever its EXIF orientation says. */
async function decode(file: File): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } catch {
    throw new PhotoError('unreadable');
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A canvas re-encoding keeps only the pixels: no location or any other metadata. */
function encode(image: HTMLImageElement, width: number, height: number, quality: number): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new PhotoError('unreadable');
  // Transparent areas would otherwise turn black in a JPEG.
  context.fillStyle = '#fff';
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new PhotoError('unreadable'))), 'image/jpeg', quality),
  );
}

export async function pickPhoto(source: PhotoSource, onChosen: () => void): Promise<PickedPhoto | null> {
  const file = await chooseFile(source);
  if (!file) return null;
  onChosen();
  const image = await decode(file);
  const { body } = await encodeWithin(async ({ side, quality }) => {
    const size = fit(image.naturalWidth, image.naturalHeight, side);
    return { body: await encode(image, size.width, size.height, quality) };
  });
  return { uri: URL.createObjectURL(body), body };
}
