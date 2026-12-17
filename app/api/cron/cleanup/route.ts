import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { STATUS_RESET_AFTER_MS } from '@/lib/mod-status';
import { ARCHIVE_BUCKET, snapshotPaths } from '@/lib/archive';
import { purgeExpiredSuspiciousLog } from '@/lib/suspicious-log';
import { purgeExpiredChatterFlags } from '@/lib/chatter-flags';
import { STREAM_CONTROL_RETENTION_MS } from '@/lib/stream-control';
import { MEDIA_BUCKET, PENDING_MEDIA_MAX_AGE_MS } from '@/lib/stream-control-media';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Daily housekeeping, triggered by Vercel Cron (see vercel.json):
//  - processed_events is a short-lived EventSub idempotency cache; nothing
//    ever reads a row older than the ~10-minute replay window, so anything
//    past a day is pure bloat.
//  - Rejected submissions are dead ends nobody revisits; old ones just add
//    noise to per-stream storage. Approved/played/pending are untouched —
//    played history and its show_notes stay intact.
//  - Mod statuses older than STATUS_RESET_AFTER_MS reset to no status —
//    this is the backstop for streams nobody's actively viewing (GET
//    /api/mod-status does the same reset on every fetch, so an active
//    viewer never waits on this once-a-day pass).
//  - Snapshots whose submission is gone (archives.submission_id was set null
//    by the delete above) lose their Storage object and then their row.
//    Played submissions are never deleted, so a snapshot linked from show
//    notes is never swept.
//  - Suspicious-user log entries past their retention period are deleted, as
//    the privacy policy promises, and so are chatter flags past their expiry.
//  - Stream-control commands (who switched which scene) are kept as a record
//    for STREAM_CONTROL_RETENTION_MS, long enough to answer "who did that last
//    week", then deleted.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.get('authorization');
  if (secret && auth !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const sb = supabaseAdmin();
  const now = Date.now();

  const eventsCutoff = new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString();
  const { error: eventsErr, count: eventsDeleted } = await sb
    .from('processed_events')
    .delete({ count: 'exact' })
    .lt('created_at', eventsCutoff);

  const rejectedCutoff = new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString();
  const { error: rejectedErr, count: rejectedDeleted } = await sb
    .from('submissions')
    .delete({ count: 'exact' })
    .eq('status', 'rejected')
    .lt('created_at', rejectedCutoff);

  const modStatusCutoff = new Date(now - STATUS_RESET_AFTER_MS).toISOString();
  const { error: modStatusErr, count: modStatusesReset } = await sb
    .from('moderators')
    .update(
      { status: null, status_note: null, status_updated_at: new Date(now).toISOString(), status_via_mobile: false },
      { count: 'exact' },
    )
    .not('status', 'is', null)
    .lt('status_updated_at', modStatusCutoff);

  let archivesDeleted = 0;
  let archivesErr: string | null = null;
  const { data: orphans, error: orphanErr } = await sb
    .from('archives')
    .select('id, storage_path')
    .is('submission_id', null)
    .limit(500);
  if (orphanErr) archivesErr = orphanErr.message;
  else if (orphans?.length) {
    // Each snapshot is its page plus any pictures stored beside it; Storage
    // removes at most 1000 objects per call.
    const paths = (await Promise.all(orphans.map((o) => snapshotPaths(sb, o)))).flat();
    let rmErr: { message: string } | null = null;
    for (let i = 0; i < paths.length && !rmErr; i += 1000) {
      rmErr = (await sb.storage.from(ARCHIVE_BUCKET).remove(paths.slice(i, i + 1000))).error;
    }
    if (rmErr) archivesErr = rmErr.message;
    else {
      const { error: delErr, count } = await sb
        .from('archives')
        .delete({ count: 'exact' })
        .in('id', orphans.map((o) => o.id));
      if (delErr) archivesErr = delErr.message;
      archivesDeleted = count ?? 0;
    }
  }

  const suspiciousLog = await purgeExpiredSuspiciousLog(sb, now);
  const chatterFlags = await purgeExpiredChatterFlags(sb, now);

  const controlCutoff = new Date(now - STREAM_CONTROL_RETENTION_MS).toISOString();
  const { error: controlErr, count: controlDeleted } = await sb
    .from('stream_control_commands')
    .delete({ count: 'exact' })
    .lt('created_at', controlCutoff);
  // Which surprises fired for which hype train: only needed while a train runs.
  const { error: firingsErr } = await sb
    .from('stream_control_rule_firings')
    .delete()
    .lt('fired_at', controlCutoff);

  if (eventsErr) console.error('cleanup: processed_events failed:', eventsErr.message);
  if (rejectedErr) console.error('cleanup: rejected submissions failed:', rejectedErr.message);
  if (modStatusErr) console.error('cleanup: mod status reset failed:', modStatusErr.message);
  if (archivesErr) console.error('cleanup: orphan archives failed:', archivesErr);
  if (suspiciousLog.error) console.error('cleanup: suspicious log failed:', suspiciousLog.error);
  if (chatterFlags.error) console.error('cleanup: chatter flags failed:', chatterFlags.error);
  // Media uploads that were started but never confirmed.
  let pendingMediaDeleted = 0;
  let pendingMediaErr: string | null = null;
  const { data: stale, error: staleErr } = await sb
    .from('stream_control_media')
    .select('id, storage_path')
    .eq('status', 'pending')
    .lt('created_at', new Date(now - PENDING_MEDIA_MAX_AGE_MS).toISOString())
    .limit(500);
  if (staleErr) pendingMediaErr = staleErr.message;
  else if (stale && stale.length > 0) {
    const { error: rmErr } = await sb.storage.from(MEDIA_BUCKET).remove(stale.map((m) => m.storage_path));
    if (rmErr) pendingMediaErr = rmErr.message;
    else {
      const { error: delErr } = await sb.from('stream_control_media').delete().in('id', stale.map((m) => m.id));
      if (delErr) pendingMediaErr = delErr.message;
      else pendingMediaDeleted = stale.length;
    }
  }

  if (pendingMediaErr) console.error('cleanup: pending stream control media failed:', pendingMediaErr);
  if (controlErr) console.error('cleanup: stream control commands failed:', controlErr.message);
  if (firingsErr) console.error('cleanup: stream control rule firings failed:', firingsErr.message);

  return NextResponse.json({
    ok: !eventsErr && !rejectedErr && !modStatusErr && !archivesErr && !suspiciousLog.error && !chatterFlags.error && !controlErr && !firingsErr && !pendingMediaErr,
    processedEventsDeleted: eventsDeleted ?? 0,
    rejectedSubmissionsDeleted: rejectedDeleted ?? 0,
    modStatusesReset: modStatusesReset ?? 0,
    orphanArchivesDeleted: archivesDeleted,
    suspiciousMessagesDeleted: suspiciousLog.messagesDeleted,
    suspiciousStatusChangesDeleted: suspiciousLog.statusChangesDeleted,
    suspiciousSharesDeleted: suspiciousLog.sharesDeleted,
    chatterFlagsDeleted: chatterFlags.flagsDeleted,
    streamControlCommandsDeleted: controlDeleted ?? 0,
    pendingStreamControlMediaDeleted: pendingMediaDeleted,
  });
}
