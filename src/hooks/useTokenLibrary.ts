// The token library: the pictures tokens can show, kept once each for every
// map. A picture is shrunk here before it goes to the main process
// (lib/tokenPicture.ts), so adding a large image keeps only a small copy.
// useGmController reads the list with the rest of the library and puts tokens
// of these pictures on the loaded map (useTokens).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TokenMeta } from '../types/map';
import { pictureName, shrinkTokenPicture, TOKEN_PICTURE_TYPES } from '../lib/tokenPicture';
import { confirmAction, notify, pressedControl } from '../ui/notify';

/** A size is saved once the wheel or slider has rested this long, not at every notch */
const SIZE_SAVE_DELAY_MS = 400;

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

export function useTokenLibrary() {
  const api = window.electronAPI;
  const [pictures, setPictures] = useState<TokenMeta[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  /** Pictures picked, dropped or pasted: each shrunk and added; the first is selected. */
  const add = useCallback(
    async (files: File[]) => {
      if (!api) return;
      const anchor = pressedControl();
      const images = files.filter((file) => TOKEN_PICTURE_TYPES.includes(file.type));
      const others = files.length - images.length;
      const added: TokenMeta[] = [];
      for (const file of images) {
        const png = await shrinkTokenPicture(file);
        const token = png && (await api.addToken(pictureName(file.name), png).catch(() => null));
        if (token) added.push(token);
      }
      if (added.length > 0) {
        // Newest first, as the library lists them
        setPictures((current) => [...[...added].reverse(), ...current]);
        setSelectedId(added[0].id);
      }
      const failed = images.length - added.length;
      if (failed > 0 || others > 0) {
        const parts = [
          failed > 0 && `${plural(failed, 'picture')} couldn’t be read`,
          others > 0 && `${plural(others, 'file')} ${others === 1 ? 'isn’t a picture' : 'aren’t pictures'}`,
        ].filter(Boolean);
        notify(
          `${added.length > 0 ? `Added ${plural(added.length, 'token')}; ` : ''}${parts.join(', and ')}. Tokens can be PNG, JPEG, WebP, GIF or BMP pictures.`,
          'error',
          { anchor },
        );
      }
    },
    [api],
  );

  const rename = useCallback(
    async (id: string, name: string) => {
      if (await api?.renameToken(id, name)) {
        const trimmed = name.trim();
        setPictures((current) =>
          current.map((entry) => (entry.id === id ? { ...entry, name: trimmed } : entry)),
        );
      } else notify('Couldn’t rename the token.', 'error');
    },
    [api],
  );

  /** Asks first. Tokens of it already on maps stay, drawn as plain tokens. */
  const remove = useCallback(
    async (id: string) => {
      const picture = pictures.find((entry) => entry.id === id);
      if (!picture) return;
      const anchor = pressedControl();
      const confirmed = await confirmAction({
        title: 'Remove token',
        message: `Remove “${picture.name}” from the library? Tokens of it already on maps stay, as plain tokens with its name.`,
        confirmLabel: 'Remove',
        danger: true,
      });
      if (!confirmed) return;
      if (!(await api?.removeToken(id).catch(() => false))) {
        notify(`Couldn’t remove “${picture.name}”.`, 'error', { anchor });
        return;
      }
      setPictures((current) => current.filter((entry) => entry.id !== id));
      setSelectedId((selected) => (selected === id ? null : selected));
    },
    [api, pictures],
  );

  // The size waiting to be saved; one at a time, as one token is resized at a time
  const pendingSize = useRef<{ id: string; timer: number; save: () => void } | null>(null);
  const flushSize = useCallback(() => {
    const pending = pendingSize.current;
    if (!pending) return;
    pendingSize.current = null;
    window.clearTimeout(pending.timer);
    pending.save();
  }, []);
  useEffect(() => flushSize, [flushSize]);

  /** The size a token of the picture was last given, for the next one: squares on a grid, else a radius. */
  const rememberSize = useCallback(
    (id: string, size: number, onGrid: boolean) => {
      const key = onGrid ? 'squares' : 'radius';
      setPictures((current) =>
        current.map((entry) => (entry.id === id && entry[key] !== size ? { ...entry, [key]: size } : entry)),
      );
      // Another picture's size is saved now; the same picture's only the latest
      if (pendingSize.current?.id !== id) flushSize();
      else window.clearTimeout(pendingSize.current.timer);
      const save = () => void api?.setTokenSize(id, onGrid ? { squares: size } : { radius: size });
      pendingSize.current = { id, timer: window.setTimeout(flushSize, SIZE_SAVE_DELAY_MS), save };
    },
    [api, flushSize],
  );

  const ids = useMemo(() => new Set(pictures.map((entry) => entry.id)), [pictures]);
  const hasPicture = useCallback((id: string) => ids.has(id), [ids]);

  return { pictures, setPictures, selectedId, setSelectedId, add, rename, remove, rememberSize, hasPicture };
}
