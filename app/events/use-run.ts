'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { queryKeys } from '@/lib/query-keys';
import type { Run } from './shared-ui';

/** Runs changes one at a time, refreshing the events data after each. */
export function useRun(): { busy: boolean; run: Run; refresh: () => Promise<void> } {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.subathon() });
  const run: Run = async (work) => {
    setBusy(true);
    try {
      await work();
      await refresh();
      return true;
    } catch (err) {
      toast.error((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, run, refresh };
}
