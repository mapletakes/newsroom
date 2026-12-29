import { NextRequest, NextResponse } from 'next/server';
import { sessionLogin } from '@/lib/session';
import { requireShelf } from '@/lib/shelf-access';
import { addUrlToList } from '@/lib/list-add';

export const dynamic = 'force-dynamic';

// POST — add item(s) to a shelf. Body is one of:
//   { submissionId }        — copy one submission's metadata in
//   { submissionIds: [] }   — copy several at once (the deck's multi-select "Save to…")
//   { url }                 — direct add by URL, runs its own extraction
// Already-present items (matched by normalized_url within this list) are
// silently skipped rather than duplicated.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const shelf = await requireShelf(id);
  if (!shelf.ok) return shelf.response;
  const { sb, list, session } = shelf;

  const body = await req.json().catch(() => ({}));
  const submissionIds: string[] = Array.isArray(body.submissionIds)
    ? body.submissionIds.map(String)
    : body.submissionId
      ? [String(body.submissionId)]
      : [];
  const url: string = typeof body.url === 'string' ? body.url.trim() : '';

  if (submissionIds.length === 0 && !url) {
    return NextResponse.json({ error: 'missing submissionId(s) or url' }, { status: 400 });
  }

  const { data: existing } = await sb.from('list_items').select('normalized_url').eq('list_id', list.id);
  const already = new Set((existing || []).map((r) => r.normalized_url));

  const { data: last } = await sb
    .from('list_items')
    .select('position')
    .eq('list_id', list.id)
    .order('position', { ascending: false })
    .limit(1)
    .maybeSingle();
  let nextPos = (last?.position ?? 0) + 1;

  let added = 0;
  let skipped = 0;
  let firstAddedId: string | null = null;

  if (submissionIds.length > 0) {
    const { data: subs } = await sb
      .from('submissions')
      .select('*')
      .eq('stream_id', session.streamId)
      .in('id', submissionIds);

    // .in() returns rows in arbitrary order — re-sort to the request's order
    // so a saved segment or selection lands on the shelf in rundown order.
    const order = new Map(submissionIds.map((id, i) => [id, i]));
    const ordered = (subs || []).sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));

    // Mod notes are written for one channel's own team, so they don't come
    // along onto a shelf other streamers can read.
    const { count: others } = await sb
      .from('list_members')
      .select('id', { count: 'exact', head: true })
      .eq('list_id', list.id);
    const keepNotes = !others;

    for (const sub of ordered) {
      if (already.has(sub.normalized_url)) { skipped++; continue; }
      already.add(sub.normalized_url);
      const { data: inserted } = await sb
        .from('list_items')
        .insert({
          list_id: list.id,
          url: sub.url,
          normalized_url: sub.normalized_url,
          kind: sub.kind,
          title: sub.title,
          description: sub.description,
          thumbnail_url: sub.thumbnail_url,
          publisher: sub.publisher,
          author: sub.author,
          duration_seconds: sub.duration_seconds,
          published_at: sub.published_at,
          summary: sub.summary,
          credibility_tag: sub.credibility_tag,
          topics: sub.topics,
          dmca_risk: sub.dmca_risk,
          content_warning: sub.content_warning,
          note: keepNotes ? sub.mod_notes || null : null,
          added_by: sessionLogin(session),
          position: nextPos++,
        })
        .select('id')
        .single();
      if (inserted) { added++; firstAddedId = firstAddedId || inserted.id; }
    }
  } else {
    const result = await addUrlToList(list.id, session.streamId, url, sessionLogin(session));
    if (!result.ok) return NextResponse.json({ error: result.error || 'insert failed' }, { status: 500 });
    added = result.added;
    skipped = result.skipped;
    firstAddedId = result.itemId ?? null;
  }

  await sb.from('lists').update({ updated_at: new Date().toISOString() }).eq('id', list.id);

  if (added > 0) await shelf.changed();

  let item = null;
  if (firstAddedId) {
    const { data } = await sb.from('list_items').select('*').eq('id', firstAddedId).maybeSingle();
    item = data;
  }

  return NextResponse.json({ added, skipped, item });
}
