import Link from 'next/link';
import { Wordmark } from '@/components/ui/wordmark';

export const metadata = { title: 'Privacy Policy — The Broadside' };

const CONTACT = 'mapletakestv@gmail.com';
const UPDATED = 'December 2026';

export default function PrivacyPage() {
  return (
    <main className="min-h-screen px-6 py-10 max-w-3xl mx-auto">
      <header className="mb-8 flex items-center gap-3 flex-wrap">
        <Wordmark />
        <span className="font-mono text-xs uppercase tracking-widest text-ink/60">/ privacy</span>
        <Link href="/" className="ml-auto underline hover:text-rust font-mono text-xs uppercase tracking-widest">
          ← Home
        </Link>
      </header>

      <h1 className="font-display text-4xl font-bold mb-2">Privacy Policy</h1>
      <p className="font-mono text-xs uppercase tracking-widest text-ink/50 mb-6">Last updated: {UPDATED}</p>
      <div className="rule-double mb-8" />

      <div className="leading-relaxed text-ink/80 [&_h2]:font-display [&_h2]:text-2xl [&_h2]:font-bold [&_h2]:text-ink [&_h2]:mt-10 [&_h2]:mb-3 [&_p]:mb-4 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:space-y-1 [&_ul]:mb-4 [&_li]:text-ink/80 [&_strong]:text-ink">
        <p>
          The Broadside is a tool for political and news react streamers to triage links their
          chat submits. This page explains what we collect, why, and who else sees it — in plain
          language, not boilerplate.
        </p>

        <h2>What we collect</h2>
        <p><strong>From Twitch, when you connect:</strong></p>
        <ul>
          <li>Your Twitch user ID, login, and display name.</li>
          <li>
            An OAuth access/refresh token, encrypted at rest. Your authorization is used only to
            read your channel&apos;s chat (via Twitch EventSub), to receive suspicious-user messages
            if that log is turned on for your channel, and, if you click &ldquo;Post to chat,&rdquo;
            to send that one message as you. We never post, moderate, ban, or take any other
            action on your behalf.
          </li>
        </ul>
        <p><strong>From email sign-in, if you use it instead of Twitch:</strong></p>
        <ul>
          <li>
            Your email address, used only to send you a one-time sign-in link and to identify
            your account. Email accounts have no Twitch connection, so nothing from any chat is
            read or posted.
          </li>
        </ul>
        <p><strong>From your chat, once connected:</strong></p>
        <ul>
          <li>
            Messages are scanned for URLs. When one is found, we store the link, the submitting
            username, the message text, and their sub/mod/VIP status at the time. Apart from the
            suspicious-user log below, we don&apos;t otherwise read, store, or process chat that
            doesn&apos;t contain a link.
          </li>
          <li>
            <strong>Suspicious-user log, only on channels where it&apos;s turned on:</strong> when
            Twitch reports a message from a user flagged as suspicious in that channel, we store
            the message, the chatter&apos;s Twitch ID and username, and the status and detection
            details Twitch provides. We also store status changes for those users, including the
            moderator who made the change. This log is for that channel&apos;s streamer and
            moderators. They can also download it, or make an unlisted link to selected messages
            or to everything one user has said. Anyone who has such a link can read those messages
            and the username without signing in, until the link expires after 30 days or is
            revoked. Expired links are removed a week later.
          </li>
          <li>
            <strong>Chatter flags, on the same channels:</strong> the streamer or a moderator can flag
            a chatter as a problem. A flag stores the chatter&apos;s Twitch ID and username, a
            category, a written account from the channel, links to that channel&apos;s log messages
            from the chatter, and which team member made it. Other channels that use the
            suspicious-user log can choose to receive flags, so their streamer and moderators can
            decide whether to ban the chatter too. They see the flag, the linked messages, which
            channel made it, and the Twitch username of the person who made it, so they can ask for
            details. A receiving channel can record what it
            decided (banned, watching, or dismissed) and who recorded it; that record is visible
            only to that channel. Flags can be withdrawn by their channel or removed by an admin at
            any time, and are deleted after one year.
          </li>
          <li>
            <strong>Stream control, only on channels where it&apos;s turned on:</strong> when a streamer
            lets moderators switch their Streamlabs scenes or show and hide sources, we store the names
            of the streamer&apos;s scenes and sources and which one is live, as reported by a page the
            streamer keeps open on their own computer. We record each change made through it: who
            asked for it, what it was, when, and whether it worked. The streamer and their permitted
            moderators can see recent changes, and the streamer can see the full record. The
            Streamlabs access token stays in the streamer&apos;s own browser and is never sent to us.
            If the streamer or their moderators set up hype train rules, we store each rule, who wrote
            it, and which hype trains it has played for. To run them, Twitch tells us when the
            channel&apos;s hype train starts, levels up and ends, including the train&apos;s level and
            totals; we act on the level and don&apos;t keep the rest.
            Images and videos uploaded for stream control are held privately with Supabase only until
            the streamer&apos;s relay saves them to a folder on the streamer&apos;s PC, then deleted from
            Supabase. Their name and who uploaded them are kept until someone with stream control
            deletes the upload.
          </li>
          <li>
            <strong>Raids, only on channels where it&apos;s turned on:</strong> when a channel raids
            or is raided, Twitch tells us the other channel&apos;s username and display name, the
            number of viewers, and when it happened. We then look up the other channel&apos;s public
            profile picture and what they were streaming at that moment (category and title). This is
            kept so the streamer and their moderators can see who they&apos;ve raided and who has raided
            them. It is all public on Twitch; it involves no chatters, and nothing about it is shown
            outside that channel.
          </li>
          <li>
            <strong>Event sub counters, only while a streamer runs one:</strong> we read the public
            chat of the channels the streamer lists and keep each subscription notice Twitch posts
            there: the username of who subscribed or paid for gift subs, the tier, how many, and
            when. We don&apos;t store who received a gift sub, and other chat messages are ignored.
            The overlay shows totals only.
          </li>
          <li>
            <strong>Shared shelves:</strong> when a streamer invites another to a shelf, we keep which
            channels are on it. Everyone on it can see each other&apos;s channel names, everything on
            the shelf including notes, and who added each item. While someone has a shelf&apos;s Watch
            page open, the others there see their name and when they play, pause or skip.
          </li>
        </ul>
        <p><strong>From the links themselves:</strong></p>
        <ul>
          <li>
            Titles, descriptions, thumbnails, and (for video) transcripts are fetched from the
            source, and a summary, publisher-credibility tag, copyright-risk flag, and
            content-warning flag are generated using Anthropic&apos;s Claude AI.
          </li>
          <li>Related-coverage suggestions are looked up via the Brave Search API.</li>
          <li>A snapshot of the page can be captured via the Internet Archive&apos;s Wayback Machine.</li>
        </ul>
        <p><strong>Account/session:</strong></p>
        <ul>
          <li>
            A signed session cookie identifying who you are while you&apos;re signed in. We don&apos;t
            use third-party analytics, advertising, or tracking cookies of any kind.
          </li>
        </ul>

        <h2>What we don&apos;t do</h2>
        <ul>
          <li>We don&apos;t sell or share your data with advertisers.</li>
          <li>We don&apos;t run analytics or tracking scripts on this site.</li>
          <li>We don&apos;t post to your chat, moderate, or take any action on Twitch without you clicking a button to do it.</li>
        </ul>

        <h2>Who else processes it</h2>
        <p>
          Running the service means a few outside providers handle pieces of it, each only for
          what they&apos;re named for:
        </p>
        <ul>
          <li><strong>Twitch</strong> — authentication and chat access.</li>
          <li><strong>Resend</strong> — delivering sign-in emails, for accounts that use email.</li>
          <li><strong>Anthropic (Claude)</strong> — AI summaries, credibility, and risk tagging.</li>
          <li><strong>Google (YouTube Data API)</strong> — video metadata.</li>
          <li><strong>Brave Search</strong> — related-coverage lookups.</li>
          <li><strong>Internet Archive</strong> — Wayback Machine snapshots.</li>
          <li><strong>Supabase</strong> — database hosting, and storage for stream control uploads until the streamer&apos;s PC has them.</li>
          <li><strong>Vercel</strong> — application hosting.</li>
        </ul>

        <h2>How long we keep it</h2>
        <p>
          Submission history, settings, and connection tokens persist until you ask us to remove
          them or an admin removes your access. Signing out only ends your browser session — it
          doesn&apos;t delete anything from our database. If you want your data removed, see
          &ldquo;Contact&rdquo; below; there&apos;s no automated self-service deletion yet.
          Suspicious-user log entries are deleted automatically after one year. The record of
          stream-control changes is deleted automatically after 30 days. Raid history is kept until
          the streamer asks us to remove it. Event sub counts and goal pictures are kept until the streamer deletes
          the event.
        </p>

        <h2>Stopping chat capture</h2>
        <p>
          You can narrow what gets captured any time in Settings (a submit command, an
          allow-list of subs/mods/VIPs only, ignored usernames). To stop capture entirely, revoke
          The Broadside&apos;s access under your Twitch account&apos;s connected-apps settings, or
          email us and we&apos;ll disconnect it for you. Raid tracking doesn&apos;t use your
          Twitch authorization, so revoking access doesn&apos;t stop it: email us, or ask an
          admin to turn it off.
        </p>

        <h2>Security</h2>
        <p>
          OAuth tokens are encrypted at rest (AES-256-GCM). Session cookies are HMAC-signed and
          HTTP-only. All traffic is served over HTTPS.
        </p>

        <h2>Changes</h2>
        <p>
          If this policy changes materially, we&apos;ll update the date at the top of this page.
        </p>

        <h2>Contact</h2>
        <p>
          Questions, data requests, or takedown requests: <a href={`mailto:${CONTACT}`} className="underline hover:text-rust">{CONTACT}</a>.
        </p>
      </div>
    </main>
  );
}
