import { NextRequest } from 'next/server';
import { isUuid } from '@/lib/raid-directory';
import { getPickerCandidates } from '@/lib/raid-picker';
import { reply, requireRaids } from '@/lib/raids-http';
import { DEFAULT_COOLDOWN_DAYS, MAX_COOLDOWN_DAYS } from '@/lib/raids-shared';

export const dynamic = 'force-dynamic';

// Live channels the picker can choose from. ?tags=id,id (any of them; none
// means every channel) and ?cooldown=days. Rate limited: each call asks
// Twitch who's live.
export async function GET(req: NextRequest) {
  const guard = await requireRaids({ rateLimit: true });
  if (!guard.ok) return guard.response;

  const params = req.nextUrl.searchParams;
  const tagIds = [...new Set((params.get('tags') ?? '').split(',').filter(Boolean))];
  if (tagIds.length > 50 || !tagIds.every(isUuid)) return reply({ error: 'bad-request' }, 400);

  const raw = params.get('cooldown');
  const cooldownDays = raw === null || raw === '' ? DEFAULT_COOLDOWN_DAYS : Number(raw);
  if (!Number.isInteger(cooldownDays) || cooldownDays < 0 || cooldownDays > MAX_COOLDOWN_DAYS) {
    return reply({ error: 'bad-request' }, 400);
  }

  try {
    return reply(await getPickerCandidates(guard.sb, guard.session.streamId, { tagIds, cooldownDays }));
  } catch (err) {
    console.error('raids: picker failed:', err);
    return reply({ error: 'twitch' }, 502);
  }
}
