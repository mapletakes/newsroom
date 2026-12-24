'use client';

import { toast } from 'sonner';
import { imageSrc, MAX_IMAGE_BASE64, newImageData } from '@/lib/subathon-shared';

/** Shrinks a chosen picture to a square of `size` pixels: whole, centred, and
 *  still see-through where it was. An animated one keeps its first frame. One
 *  too detailed to store at that size is halved. */
async function shrink(file: File, size: number): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx || !(img.naturalWidth > 0 && img.naturalHeight > 0)) throw new Error('unusable picture');
    for (const side of [size, size / 2]) {
      const scale = side / Math.max(img.naturalWidth, img.naturalHeight);
      const w = img.naturalWidth * scale;
      const h = img.naturalHeight * scale;
      canvas.width = canvas.height = side; // also clears it
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, (side - w) / 2, (side - h) / 2, w, h);
      const png = canvas.toDataURL('image/png');
      if ((newImageData(png)?.length ?? Infinity) <= MAX_IMAGE_BASE64) return png;
    }
    throw new Error('too big');
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function PicturePicker({
  label,
  image,
  size,
  onChange,
}: {
  label: string;
  image: string | undefined;
  /** Pixels a side to save it at. */
  size: number;
  onChange: (image: string | undefined) => void;
}) {
  const pick = async (file: File | undefined) => {
    if (!file) return;
    try {
      onChange(await shrink(file, size));
    } catch {
      toast.error('That file couldn’t be read as a picture.');
    }
  };
  return (
    <div className="w-16 shrink-0 text-center">
      <label className="flex items-center justify-center w-16 h-16 border border-ink/30 cursor-pointer hover:border-ink focus-within:border-ink font-mono text-[10px] text-ink/60">
        {image ? (
          // eslint-disable-next-line @next/next/no-img-element -- a data URL or our own small PNG
          <img src={imageSrc(image)} alt="" className="w-full h-full object-contain" />
        ) : (
          'Picture'
        )}
        <input
          type="file"
          accept="image/*"
          aria-label={label}
          className="sr-only"
          onChange={(e) => {
            void pick(e.target.files?.[0]);
            // So choosing the same file again still counts as a change.
            e.target.value = '';
          }}
        />
      </label>
      {image && (
        <button
          type="button"
          onClick={() => onChange(undefined)}
          aria-label={`Clear ${label}`}
          className="font-mono text-[10px] underline text-ink/60 hover:text-ink"
        >
          Clear
        </button>
      )}
    </div>
  );
}
