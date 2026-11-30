-- Reddit links used to be classified 'article', whose extractor gets an empty
-- shell from Reddit, so posts landed on the deck titled with their bare URL.
-- They now get their own kind and extractor (lib/extract-reddit.ts). Must be
-- applied BEFORE the code that detects the kind is deployed, or inserting a
-- Reddit submission fails on the enum.
alter type media_kind add value if not exists 'reddit';
