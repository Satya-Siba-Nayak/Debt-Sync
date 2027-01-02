import { createClient } from '@/lib/supabase/client';

const BUCKET_NAME = 'group-receipts';
const MAX_SOURCE_BYTES = 15 * 1024 * 1024; // 15 MB source limit before compression
const MAX_DIMENSION = 1400;
const JPEG_QUALITY = 0.82;

function isSupportedReceiptImage(file: File): boolean {
  if (file.type && file.type.startsWith('image/')) return true;
  const lowerName = (file.name || '').toLowerCase();
  return /\.(jpe?g|png|webp|heic|heif)$/i.test(lowerName);
}

/**
 * Extracts the storage object path inside `group-receipts` from a public URL.
 */
function getReceiptStoragePath(publicUrl: string): string | null {
  if (!publicUrl || publicUrl.startsWith('data:')) return null;

  const marker = `/${BUCKET_NAME}/`;
  const markerIdx = publicUrl.indexOf(marker);
  if (markerIdx !== -1) {
    const afterMarker = publicUrl.substring(markerIdx + marker.length);
    const cleaned = decodeURIComponent(afterMarker.split('?')[0]).trim();
    return cleaned || null;
  }

  const match = publicUrl.match(/([0-9a-fA-F-]{36}\/[0-9a-fA-F-]{36}\/[^/?#]+)/);
  return match ? match[1] : null;
}

/**
 * Compresses a receipt image to JPEG (max dimension 1400px, quality 0.82).
 * Validates image MIME/extension and enforces a 15 MB source cap.
 */
export async function compressReceiptImage(file: File): Promise<Blob> {
  if (!file) {
    throw new Error('No receipt image file provided.');
  }
  if (!isSupportedReceiptImage(file)) {
    throw new Error('Please choose a valid image file (JPEG, PNG, WebP, or HEIC).');
  }
  if (file.size <= 0) {
    throw new Error('Selected image file is empty.');
  }
  if (file.size > MAX_SOURCE_BYTES) {
    throw new Error('Receipt image must be 15 MB or smaller.');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () =>
        reject(new Error('Could not decode this image. Please try JPEG, PNG, or WebP.'));
      el.src = objectUrl;
    });

    const sourceWidth = img.naturalWidth || img.width;
    const sourceHeight = img.naturalHeight || img.height;
    if (sourceWidth <= 0 || sourceHeight <= 0) {
      throw new Error('Invalid image dimensions.');
    }

    const scale = Math.min(1, MAX_DIMENSION / Math.max(sourceWidth, sourceHeight));
    const targetWidth = Math.max(1, Math.round(sourceWidth * scale));
    const targetHeight = Math.max(1, Math.round(sourceHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Unable to initialize image compression canvas.');
    }

    ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => {
          if (result) resolve(result);
          else reject(new Error('Failed to encode compressed JPEG receipt image.'));
        },
        'image/jpeg',
        JPEG_QUALITY
      );
    });

    return blob;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Compresses and uploads a group receipt image to `group-receipts/{groupId}/{userId}/{uuid}.jpg`.
 * Returns the public URL of the uploaded image.
 */
export async function uploadGroupReceiptImage(
  groupId: string,
  userId: string,
  file: File
): Promise<string> {
  if (!groupId || !userId) {
    throw new Error('Group ID and user ID are required to upload a receipt.');
  }

  const compressed = await compressReceiptImage(file);
  if (compressed.size > 5 * 1024 * 1024) {
    throw new Error('Compressed receipt exceeds the 5 MB storage limit.');
  }

  const supabase = createClient();
  const objectName =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const path = `${groupId}/${userId}/${objectName}.jpg`;

  const { error: uploadError } = await supabase.storage
    .from(BUCKET_NAME)
    .upload(path, compressed, {
      contentType: 'image/jpeg',
      cacheControl: '31536000',
      upsert: false,
    });

  if (uploadError) {
    throw new Error(uploadError.message || 'Failed to upload receipt image.');
  }

  const { data } = supabase.storage.from(BUCKET_NAME).getPublicUrl(path);
  if (!data?.publicUrl) {
    throw new Error('Failed to generate public URL for uploaded receipt.');
  }

  return data.publicUrl;
}

/**
 * Safely deletes a group receipt image from storage by public URL.
 * Ignores missing files and malformed URLs without throwing.
 */
export async function deleteGroupReceiptImage(publicUrl: string): Promise<void> {
  const path = getReceiptStoragePath(publicUrl);
  if (!path) return;

  try {
    const supabase = createClient();
    const { error } = await supabase.storage.from(BUCKET_NAME).remove([path]);
    if (error && !/not found/i.test(error.message || '')) {
      console.warn('Notice deleting group receipt image:', error.message);
    }
  } catch (err) {
    console.warn('Error deleting group receipt image:', err);
  }
}
