/**
 * Client-side canvas image compressor for low-bandwidth mobile uploads.
 * Resizes raster images proportionally to a max width of 1080px and encodes as JPEG (quality 0.7).
 */
export async function compressImageFile(
  file: File,
  maxWidth = 1080,
  quality = 0.7
): Promise<File> {
  const mime = (file.type || '').toLowerCase();
  const name = (file.name || '').toLowerCase();

  // Preserve animated GIFs and non-raster/unsupported browser formats (e.g. HEIC)
  const isCompressibleRaster =
    mime === 'image/jpeg' ||
    mime === 'image/jpg' ||
    mime === 'image/png' ||
    mime === 'image/webp' ||
    /\.(jpe?g|png|webp)$/i.test(name);

  if (!isCompressibleRaster || typeof window === 'undefined' || typeof document === 'undefined') {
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

    const scale = origWidth > maxWidth ? maxWidth / origWidth : 1;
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
      return file;
    }

    const baseName = file.name.replace(/\.[^.]+$/, '') || 'image';
    return new File([blob], `${baseName}.jpg`, {
      type: 'image/jpeg',
      lastModified: file.lastModified || Date.now(),
    });
  } catch (err) {
    console.warn('[ImageCompression] Falling back to original file:', err);
    return file;
  } finally {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
    }
  }
}
