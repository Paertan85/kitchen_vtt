// Taking the names of people and files out of the log. A path says who uses
// the computer and what their maps are called; what went wrong is still clear
// without it. No Electron here, so tests can run it.

export interface KnownPlaces {
  /** The app's own folder: its paths say where in the code something failed, so they stay, shortened */
  app: string;
  /** The app's data folder: inside it only ids, no names */
  data: string;
  /** The account's name on this computer */
  user: string;
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A pattern for a folder's path, with either slash (or a doubled one, as JSON writes it) and as a URL. */
function placePattern(folder: string): RegExp | null {
  const parts = folder.split(/[\\/]+/).filter(Boolean);
  // A root or a drive alone would match far too much
  if (parts.length < 2) return null;
  const names = parts.map((part) => {
    const asUrl = encodeURI(part);
    return asUrl === part ? escaped(part) : `(?:${escaped(part)}|${escaped(asUrl)})`;
  });
  return new RegExp(`(?:file:\\/\\/)?[\\\\/]*${names.join('[\\\\/]+')}(?![\\w-])`, 'gi');
}

// A path runs to the end of its quotes or line: folder names have spaces in
// them, so there is no telling where one in plain text ends
const PATH_END = '[^"\'“”<>|\\r\\n]*';
const WINDOWS_PATH = new RegExp(`(?:file:\\/+)?(?<![A-Za-z])[A-Za-z]:[\\\\/]${PATH_END}`, 'g');
const NETWORK_PATH = new RegExp(`(?<![\\\\\\w>])\\\\\\\\[^\\\\\\s]${PATH_END}`, 'g');
const UNIX_PATH = new RegExp(
  `(?:file:\\/\\/)?(?<![\\w>:/.])\\/(?:Users|home|root|Volumes|media|mnt|run|tmp|var|private|opt|srv)\\/${PATH_END}`,
  'g',
);

// An error about a damaged JSON file quotes a piece of it, which may be a map's name
const QUOTED_JSON = /, (?:\.\.\.)?"[\s\S]{0,200}?"(?:\.\.\.)? is not valid JSON/g;

/** `text` without anyone's name, and with every file outside the app's own folders as “<file>”. */
export function redact(text: string, places: KnownPlaces): string {
  let clean = text.replace(QUOTED_JSON, ', <text> is not valid JSON');
  for (const [folder, name] of [
    [places.data, '<data>'],
    [places.app, '<app>'],
  ]) {
    const pattern = placePattern(folder);
    if (pattern) clean = clean.replace(pattern, name);
  }
  // The kind of file is worth knowing, its name isn't ours to keep
  const hidden = (path: string) => `<file>${/\.[A-Za-z0-9]{1,10}$/.exec(path.trim())?.[0] ?? ''}`;
  clean = clean.replace(WINDOWS_PATH, hidden).replace(NETWORK_PATH, hidden).replace(UNIX_PATH, hidden);
  // A very short name is part of ordinary words
  if (places.user.length >= 3) {
    clean = clean.replace(new RegExp(`(?<![\\w])${escaped(places.user)}(?![\\w])`, 'gi'), '<user>');
  }
  return clean;
}
