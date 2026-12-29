'use client';

import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';

export function JoinButton({ token, name }: { token: string; name: string }) {
  const [joining, setJoining] = useState(false);
  const join = async () => {
    setJoining(true);
    try {
      const r = await fetch('/api/lists/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });
      if (!r.ok) throw new Error(String(r.status));
      window.location.href = `/shelf/${(await r.json()).listId}`;
    } catch {
      toast.error('Could not join. The invite may have been turned off.');
      setJoining(false);
    }
  };
  return (
    <Button onClick={join} disabled={joining}>
      {joining ? 'Joining…' : `Join as ${name}`}
    </Button>
  );
}
