export const CUSTOM_OBJECT_MIN_SCALE = 0.000001;
export const CUSTOM_OBJECT_SCALE_STEP = 0.001;
export const CUSTOM_OBJECT_DIMENSION_EPSILON = 0.001;
export const CUSTOM_OBJECT_DEFAULT_FIT_METERS = 0.5;
export const CUSTOM_OBJECT_MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024;

export const CUSTOM_OBJECT_FIT_PRESETS = [
  { label: 'Small', targetMeters: 0.25 },
  { label: 'Obstacle', targetMeters: 0.5 },
  { label: 'Structure', targetMeters: 1 },
] as const;

export const FLOOR_IMAGE_MAX_SIDE = 2048;
export const FLOOR_IMAGE_KEEP_BYTES = 1.5 * 1024 * 1024;

/** Largest size with the image's aspect ratio that fits on the floor, in metres. */
export function fitFloorImage(width: number, height: number, floor: [number, number]): [number, number] {
  const aspect = width / height;
  const [floorWidth, floorDepth] = floor;
  const size: [number, number] = floorWidth / floorDepth > aspect ? [floorDepth * aspect, floorDepth] : [floorWidth, floorWidth / aspect];
  return size.map((value) => Math.round(value * 1000) / 1000) as [number, number];
}

/** Reads an image as a data URL, scaling large or unusual images down to a JPEG so stage saves stay small. */
export async function readFloorImage(file: File, readAsDataUrl: (file: File) => Promise<string>): Promise<{ url: string; width: number; height: number }> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, FLOOR_IMAGE_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const keep = scale === 1 && file.size <= FLOOR_IMAGE_KEEP_BYTES && (file.type === 'image/png' || file.type === 'image/jpeg');
    if (keep) return { url: await readAsDataUrl(file), width: bitmap.width, height: bitmap.height };
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('This browser cannot prepare the image.');
    // JPEG has no transparency, so see-through parts become white like paper.
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return { url: canvas.toDataURL('image/jpeg', 0.9), width: canvas.width, height: canvas.height };
  } finally {
    bitmap.close();
  }
}
