// The text screen: words on black over everything on the player screen. The
// kill screen (Ctrl+K) shows a kill phrase in red, picked at random from the
// built-in ones and the GM's own kill lines; the GM's own lines (title cards,
// "Short rest") show in white. The GM keeps lines ready in a list (a
// setting) or types one as it is needed.
//
// The text is the GM's own, so the main process checks only that it is plain
// text of a sensible length; the player screen shows it as text, never markup.
//
// Pure data and functions, no DOM or Node access.

import type { ScreenText } from '../types/map';

export const KILL_PHRASES: readonly string[] = ['How do you want to do this?', 'FINISH IT!'];

/** The longest line the player screen shows, in characters: a title card or a short sentence. */
export const MAX_SCREEN_TEXT = 120;
/** The most lines kept ready in the list. */
export const MAX_SCREEN_TEXTS = 50;

// Control characters (line breaks included) and the invisible marks that
// change the text's direction: a line is one line of visible text
// eslint-disable-next-line no-control-regex
const UNWANTED = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/;

/**
 * A line as typed, made ready to show: spaces at its ends taken off and runs
 * of them made one. Null when nothing is left, it is too long, or it holds
 * characters a line can't (line breaks and other control characters).
 */
export function cleanScreenText(value: unknown): string | null {
  if (typeof value !== 'string' || UNWANTED.test(value)) return null;
  const text = value.trim().replace(/\s+/g, ' ');
  return text.length > 0 && text.length <= MAX_SCREEN_TEXT ? text : null;
}

/** A line exactly as cleanScreenText leaves it, as the GM window sends them. */
export const isScreenText = (value: unknown): value is string =>
  typeof value === 'string' && cleanScreenText(value) === value;

/**
 * The lines kept ready, or undefined when the list isn't valid: each a clean
 * line, marked a kill line or not, none twice, at most MAX_SCREEN_TEXTS.
 */
export function parseScreenTexts(value: unknown): ScreenText[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_SCREEN_TEXTS) return undefined;
  const lines: ScreenText[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') return undefined;
    const { text, kill } = entry as Record<string, unknown>;
    if (!isScreenText(text) || typeof kill !== 'boolean') return undefined;
    if (lines.some((line) => line.text === text)) return undefined;
    lines.push({ text, kill });
  }
  return lines;
}

/**
 * A random kill phrase, from the built-in ones and the GM's own kill lines,
 * other than the last one shown when there is a choice.
 */
export function pickKillPhrase(
  previous: string | null,
  ownLines: readonly string[] = [],
  random: () => number = Math.random,
): string {
  const phrases = [...KILL_PHRASES, ...ownLines.filter((line) => !KILL_PHRASES.includes(line))];
  const choices = phrases.length > 1 ? phrases.filter((phrase) => phrase !== previous) : phrases;
  return choices[Math.min(choices.length - 1, Math.floor(random() * choices.length))];
}

/**
 * How large the words are, in vmin: the kill screen's 11 for a short line,
 * smaller for a longer one, so the longest still fits a screen turned on its
 * side (a 100vmin wide column) in a few lines.
 */
export function screenTextSize(text: string): number {
  return Math.max(5, Math.min(11, 11 * Math.sqrt(28 / Math.max(1, text.length))));
}
