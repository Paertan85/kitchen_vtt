// Taking the names of people and files out of the log. A path says who uses
// the computer and what their maps are called; what went wrong is still clear
// without it. No Electron here, so tests can run it.

export interface KnownPlaces {
  /** The app's own folder: its paths say where in the code something failed, so they stay, shortened */
  app: string;
  /** The app's data folder: inside it only ids, but for the slideshow's pictures */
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

// Where a path starts that isn't in one of the app's own folders: a drive, a
// network share (its slashes doubled again where an error prints its fields),
// a file URL, a folder of a Mac or Linux computer, or anything in quotes that
// starts with a slash. The slideshow's folder is in the data folder, but the
// pictures in it have the names the GM gave them.
const PATH_START = new RegExp(
  [
    '(?<own><data>[\\\\/]+library[\\\\/]+slideshow[\\\\/]+)',
    '(?:file:\\/+)?(?<![A-Za-z])[A-Za-z]:[\\\\/]',
    'file:\\/+',
    '(?<![\\\\\\w>])\\\\{2,}[^\\\\\\s]',
    '(?<![\\w>:/.])\\/(?:Users|home|root|Volumes|media|mnt|run|tmp|var|private|opt|srv)\\/',
    '(?<=["\'“])\\/[^\\s/"\'”]',
  ].join('|'),
);
const CLOSING: Record<string, string> = { '"': '"', "'": "'", '“': '”' };

/** The kind of file is worth knowing, its name isn't ours to keep. */
const KIND = /\.(?:png|jpe?g|gif|webp|bmp|webm|dd2vtt|uvtt|df2vtt|json|kitchenvtt|zip|tmp)$/i;
const hidden = (path: string) => `<file>${KIND.exec(path.trim())?.[0] ?? ''}`;

/**
 * A line without the paths in it. Names hold spaces, quotes and apostrophes,
 * so there is no telling where a path ends: one in quotes goes to the last
 * such quote that could end it, any other to the end of the line. That takes
 * words with it sometimes, and never leaves half a name.
 */
function withoutPaths(line: string): string {
  const start = PATH_START.exec(line);
  if (!start) return line;
  const own = start.groups?.own ?? '';
  const from = start.index + own.length;
  const close = CLOSING[line[start.index - 1]];
  let end = line.length;
  if (close) {
    for (let at = line.lastIndexOf(close); at > from; at = line.lastIndexOf(close, at - 1)) {
      if (!/^(?:[\s,:;.)\]}]|$)/.test(line.slice(at + 1))) continue;
      end = at;
      break;
    }
  }
  return line.slice(0, start.index) + own + hidden(line.slice(from, end)) + line.slice(end);
}

/** The paths an error names, and those of the error that caused it: they needn't be looked for. */
export function pathsIn(value: unknown, depth = 0): string[] {
  if (!(value instanceof Error) || depth > 4) return [];
  const { path, dest, cause } = value as Error & { path?: unknown; dest?: unknown };
  return [path, dest]
    .filter((entry): entry is string => typeof entry === 'string' && /[\\/]/.test(entry))
    .concat(pathsIn(cause, depth + 1));
}

// An error about a damaged JSON file quotes a piece of it, which may be a map's name
const QUOTED_JSON = /, (?:\.\.\.)?"[\s\S]{0,200}?"(?:\.\.\.)? is not valid JSON/g;

/**
 * `text` without anyone's name, and with every file outside the app's own
 * folders as “<file>”. `paths` are those known to be in it (see pathsIn).
 */
export function redact(text: string, places: KnownPlaces, paths: readonly string[] = []): string {
  let clean = text.replace(QUOTED_JSON, ', <text> is not valid JSON');
  const own = [
    { pattern: placePattern(places.data), name: '<data>' },
    { pattern: placePattern(places.app), name: '<app>' },
  ];
  for (const path of [...paths].sort((a, b) => b.length - a.length)) {
    if (own.some(({ pattern }) => pattern && path.search(pattern) === 0)) continue;
    // As it is, and as an error prints its fields
    for (const form of [path.replace(/\\/g, '\\\\'), path]) clean = clean.replaceAll(form, hidden(path));
  }
  for (const { pattern, name } of own) if (pattern) clean = clean.replace(pattern, name);
  clean = clean.split('\n').map(withoutPaths).join('\n');
  // A very short name is part of ordinary words
  if (places.user.length >= 3) {
    clean = clean.replace(new RegExp(`(?<![\\w])${escaped(places.user)}(?![\\w])`, 'gi'), '<user>');
  }
  return clean;
}
