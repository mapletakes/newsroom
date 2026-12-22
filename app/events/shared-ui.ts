// Small things the events pages share.

/** Runs a change, refreshes the page's data, and says if it worked. */
export type Run = (work: () => Promise<unknown>) => Promise<boolean>;

export const heading = 'font-mono text-xs uppercase tracking-widest text-ink/60 mb-2';

export const count = (n: number) => n.toLocaleString('en-US');
