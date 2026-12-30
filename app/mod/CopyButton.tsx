'use client';

// Small clipboard-copy button, used next to the "on air" item's URL and on
// the deck for curating mods. Fully self-contained. Split out of ModView.tsx as a structural move only, no
// rendered output changed.

import { useState } from 'react';
import { Button, type ButtonProps } from '@/components/ui/button';

export function CopyButton({
  value,
  label = 'Copy',
  className = '',
  size = 'xs',
}: {
  value: string;
  label?: string;
  className?: string;
  size?: ButtonProps['size'];
}) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="outline"
      size={size}
      className={`shrink-0 text-xs ${className}`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          /* clipboard unavailable */
        }
      }}
    >
      {copied ? 'Copied!' : label}
    </Button>
  );
}
