'use client';

import { useEffect, useRef, useState } from 'react';
import { createChatReader, createReporter, type ChatReader, type ReaderChannel } from './subathon-reader';

/**
 * Reads the event's chats and reports subs for as long as the component is
 * mounted. Pass null to not count (display-only link, event over).
 *
 * It runs before the event starts too: the server ignores subs from outside
 * the event, and that way "is every channel being read?" is answered before
 * going live, and nothing is missed in the seconds around the start.
 */
export function useSubathonReader(
  source: { token: string; eventId: string; channels: ReaderChannel[] } | null,
): { joined: string[]; reporting: boolean } {
  const [joined, setJoined] = useState<string[]>([]);
  const [reporting, setReporting] = useState(true);
  const reader = useRef<ChatReader | null>(null);

  const token = source?.token ?? null;
  const eventId = source?.eventId ?? null;
  // Compared by value: every refetch makes a new, usually identical, array.
  const channelsKey = JSON.stringify((source?.channels ?? []).map(({ id, login }) => ({ id, login })));
  const channels = useRef(channelsKey);

  useEffect(() => {
    channels.current = channelsKey;
    reader.current?.setChannels(JSON.parse(channelsKey));
  }, [channelsKey]);

  useEffect(() => {
    if (!token || !eventId) return;
    const reporter = createReporter({ token, eventId, onHealth: setReporting });
    const chat = createChatReader({
      channels: JSON.parse(channels.current),
      onSub: reporter.add,
      onJoined: (ids) => {
        setJoined(ids);
        reporter.setJoined(ids);
      },
    });
    reader.current = chat;
    reporter.start();
    chat.start();
    return () => {
      reader.current = null;
      // Reporter first, so the reader's parting "in no chats" isn't sent:
      // another copy may still be reading them.
      reporter.stop();
      chat.stop();
    };
  }, [token, eventId]);

  return { joined, reporting };
}
