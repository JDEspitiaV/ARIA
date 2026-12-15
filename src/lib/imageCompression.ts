/**
 * Client-side canvas image compressor for low-bandwidth mobile uploads & fast Gemini Vision OCR.
 * Resizes raster images proportionally to max 1024x1024px and encodes as JPEG (quality 0.7).
 */

export interface ImageCompressionOptions {
  maxWidth?: number;
  maxHeight?: number;
  quality?: number;
}

const compressedFileMarkers = new WeakSet<File>();

export function markImageCompressed(file: File): void {
  compressedFileMarkers.add(file);
}

export function isImageAlreadyCompressed(file: File): boolean {
  return compressedFileMarkers.has(file);
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string) || '');
    reader.onerror = () => reject(reader.error || new Error(`Failed to read file "${file.name}"`));
    reader.readAsDataURL(file);
  });
}

export function getBase64ByteSize(dataUrl: string): number {
  if (!dataUrl) return 0;
  const base64Part = dataUrl.includes(';base64,') ? dataUrl.split(';base64,')[1] : dataUrl;
  const clean = base64Part.replace(/=+$/, '');
  return Math.floor((clean.length * 3) / 4);
}

export function dataUrlToFile(dataUrl: string, originalName: string, fallbackType = 'image/jpeg'): File {
  const match = dataUrl.match(/^data:([^;]+);base64,(.*)$/);
  if (!match) {
    throw new Error('Invalid base64 data URI');
  }
  const mimeType = match[1] || fallbackType;
  const byteString = atob(match[2]);
  const bytes = new Uint8Array(byteString.length);
  for (let i = 0; i < byteString.length; i++) {
    bytes[i] = byteString.charCodeAt(i);
  }
  const baseName = originalName.replace(/\.[^.]+$/, '') || 'image';
  const ext = mimeType === 'image/jpeg' ? 'jpg' : mimeType.split('/')[1] || 'jpg';
  const fileName = mimeType === 'image/jpeg' ? `${baseName}.jpg` : originalName || `${baseName}.${ext}`;
  const outFile = new File([bytes], fileName, {
    type: mimeType,
    lastModified: Date.now()
  });
  markImageCompressed(outFile);
  return outFile;
}

export async function compressImageFile(
  file: File,
  maxWidth = 1024,
  quality = 0.7,
  maxHeight = 1024
): Promise<File> {
  if (isImageAlreadyCompressed(file)) {
    return file;
  }

  const mime = (file.type || '').toLowerCase();
  const name = (file.name || '').toLowerCase();

  // Preserve animated GIFs and non-image files; attempt canvas compression on all other images
  const isGif = mime === 'image/gif' || /\.gif$/i.test(name);
  const isImage =
    !isGif &&
    (mime.startsWith('image/') || /\.(jpe?g|png|webp|bmp|heic|heif|avif)$/i.test(name));

  if (!isImage || typeof window === 'undefined' || typeof document === 'undefined') {
    return file;
  }

  let objectUrl: string | null = null;
  try {
    objectUrl = URL.createObjectURL(file);
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Image decode failed'));
      image.src = objectUrl!;
    });

    const origWidth = img.naturalWidth || img.width;
    const origHeight = img.naturalHeight || img.height;
    if (!origWidth || !origHeight) {
      return file;
    }

    const widthScale = origWidth > maxWidth ? maxWidth / origWidth : 1;
    const heightScale = origHeight > maxHeight ? maxHeight / origHeight : 1;
    const scale = Math.min(widthScale, heightScale, 1);

    const targetWidth = Math.max(1, Math.round(origWidth * scale));
    const targetHeight = Math.max(1, Math.round(origHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return file;
    }

    // Fill white background for PNG/WebP transparency when converting to JPEG
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetWidth, targetHeight);
    ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((result) => resolve(result), 'image/jpeg', quality);
    });

    if (!blob || blob.size === 0) {
      return file;
    }

    // If image wasn't resized and the original file is already smaller, keep original
    if (scale === 1 && blob.size >= file.size) {
      markImageCompressed(file);
      return file;
    }

    const baseName = file.name.replace(/\.[^.]+$/, '') || 'image';
    const compressedFile = new File([blob], `${baseName}.jpg`, {
      type: 'image/jpeg',
      lastModified: file.lastModified || Date.now()
    });
    markImageCompressed(compressedFile);
    return compressedFile;
  } catch (err) {
    console.warn(`[ImageCompression] Failed to compress "${file.name}", falling back to original file:`, err);
    return file;
  } finally {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
  }
}

/**
 * Compresses an image File to maxWidth x maxHeight (default 1024x1024) at JPEG quality 0.7
 * and returns its Base64 data URI. Falls back cleanly to original file Base64 on error.
 */
export async function compressImage(
  file: File,
  options: ImageCompressionOptions = {}
): Promise<string> {
  const maxWidth = options.maxWidth ?? 1024;
  const maxHeight = options.maxHeight ?? 1024;
  const quality = options.quality ?? 0.7;

  try {
    const compressedFile = await compressImageFile(file, maxWidth, quality, maxHeight);
    return await fileToBase64(compressedFile);
  } catch (err) {
    console.warn(`[ImageCompression] compressImage fallback to original Base64 for "${file.name}":`, err);
    return await fileToBase64(file);
  }
}
