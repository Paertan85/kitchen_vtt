// The GM's settings in the GM window: one object, saved as it changes.

import { useCallback, useState } from 'react';
import type { LibrarySettings } from '../types/map';
import { DEFAULT_SETTINGS, type Preferences } from '../lib/settings';
import { notify } from '../ui/notify';

export interface Settings {
  settings: Preferences;
  /** Change some settings and save them. */
  update: (patch: Partial<Preferences>) => void;
  /** Change some settings without saving, while a slider is dragged; `update` saves the last value. */
  preview: (patch: Partial<Preferences>) => void;
  /** Take the settings as the library has them (on start-up, after an import); nothing is saved. */
  restore: (stored: LibrarySettings) => void;
}

export function useSettings(): Settings {
  const [settings, setSettings] = useState<Preferences>(DEFAULT_SETTINGS);
  const update = useCallback((patch: Partial<Preferences>) => {
    setSettings((current) => ({ ...current, ...patch }));
    window.electronAPI?.saveSettings(patch).catch(() => {
      notify(
        'That setting couldn’t be saved. If another program (a virus scanner or backup) has the library open, change it again in a moment.',
        'error',
      );
    });
  }, []);
  const preview = useCallback(
    (patch: Partial<Preferences>) => setSettings((current) => ({ ...current, ...patch })),
    [],
  );
  const restore = useCallback(
    // Everything but the loaded map, the map order, the slideshow folder and
    // the player window's screen, which useGmController and the main process keep
    ({
      currentMapId: _current,
      mapOrder: _order,
      slideshowFolder: _folder,
      playerDisplayId: _display,
      ...stored
    }: LibrarySettings) => setSettings(stored),
    [],
  );
  return { settings, update, preview, restore };
}
