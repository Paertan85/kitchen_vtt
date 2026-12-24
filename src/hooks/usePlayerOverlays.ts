// What players can see in place of the map, or over it: the blackout, the
// slideshow (pictures from a folder) and the text screen (the kill screen, or
// the GM's own text), and the rule hint
// along the bottom of the blackout and the slideshow. None of it depends on
// the map, so it lives here rather than in useGmController, which sends it
// to the player screen with the rest of the player state.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LoadingHint, MapState, Slideshow, SlideshowListing, TextScreen } from '../types/map';
import { cleanScreenText, pickKillPhrase } from '../lib/textScreen';
import { pickLoadingHint } from '../lib/loadingHints';
import { notify } from '../ui/notify';

/** The parts of the player state that are the overlays'. */
export type OverlayState = Pick<MapState, 'blackout' | 'textScreen' | 'slideshow' | 'hint'>;

export interface PlayerOverlays {
  /**
   * What the player state carries of them, for the GM window to send; the
   * same object until one of them changes. A new overlay goes in here and
   * reaches the player state without a change to useGmController.
   */
  sent: OverlayState;
  blackout: boolean;
  /** The words on black players see (the kill screen or the GM's own text), or null */
  textScreen: TextScreen | null;
  /** The slideshow's folder and how many pictures it has, while players see it */
  slideshowListing: SlideshowListing | null;
  /** Blackout and the slideshow take each other's place */
  toggleBlackout: () => void;
  /** Starts the blackout: a GM window that starts again while something covered the map comes back like this */
  startBlackout: () => void;
  /** Hides the text screen, whatever it shows; or shows the kill screen with a new random phrase */
  toggleKillScreen: () => void;
  /** Shows a line in place of whatever text players see (red for a kill line); false if it can't be shown */
  showText: (text: string, kill: boolean) => boolean;
  hideText: () => void;
  /** Lists the folder afresh and shows it (it replaces a blackout), or stops it */
  toggleSlideshow: () => Promise<void>;
  chooseSlideshowFolder: () => Promise<void>;
  revealSlideshowFolder: () => Promise<void>;
}

interface OverlaySettings {
  /** How portrait handouts are turned: the text screen and hints face the same way */
  portraitRotation: number;
  /** The GM's own kill lines, which the kill screen picks from too */
  killLines: readonly string[];
  slideshowSeconds: number;
  showRuleHints: boolean;
}

export function usePlayerOverlays({
  portraitRotation,
  killLines,
  slideshowSeconds,
  showRuleHints,
}: OverlaySettings): PlayerOverlays {
  const api = window.electronAPI;
  const [blackout, setBlackout] = useState(false);
  // The slideshow folder's pictures while players see them, in place of the map
  const [slideshowListing, setSlideshowListing] = useState<SlideshowListing | null>(null);
  const listingSlideshowRef = useRef(false);
  const [textScreen, setTextScreen] = useState<TextScreen | null>(null);
  // So the next kill screen says something else
  const lastKillPhraseRef = useRef<string | null>(null);
  // The rule hint for the blackout or slideshow: a new one each time either
  // starts, and each time the player screen says the next picture is shown
  // (or, with no next picture, after the slideshow's time)
  const [loadingHint, setLoadingHint] = useState<string | null>(null);
  const lastLoadingHintRef = useRef<string | null>(null);
  const nextLoadingHint = useCallback(() => {
    const hint = pickLoadingHint(lastLoadingHintRef.current);
    lastLoadingHintRef.current = hint;
    setLoadingHint(hint);
  }, []);

  // The same object until the listing or a setting changes, so other changes send it unchanged
  const playerSlideshow = useMemo<Slideshow | null>(
    () =>
      slideshowListing && {
        listing: slideshowListing.listing,
        count: slideshowListing.count,
        seconds: slideshowSeconds,
        portraitRotation,
      },
    [slideshowListing, slideshowSeconds, portraitRotation],
  );
  // Turned like portrait maps and handouts; the same object until it changes
  const hintShown = showRuleHints && (blackout || !!playerSlideshow);
  const playerHint = useMemo<LoadingHint | null>(
    () => (hintShown && loadingHint ? { text: loadingHint, rotation: portraitRotation } : null),
    [hintShown, loadingHint, portraitRotation],
  );

  const sent = useMemo<OverlayState>(
    () => ({ blackout, textScreen, slideshow: playerSlideshow, hint: playerHint }),
    [blackout, textScreen, playerSlideshow, playerHint],
  );

  // The next picture of the slideshow on screen: a new hint under it
  useEffect(() => {
    const listing = slideshowListing?.listing;
    if (!listing) return;
    return api?.onSlideshowPictureShown((shown) => {
      if (shown === listing) nextLoadingHint();
    });
  }, [api, slideshowListing, nextLoadingHint]);

  // With no next picture to follow (the blackout, or a slideshow of one
  // picture), a new hint after the slideshow's time instead. One timeout,
  // started again by each new hint, and none while no hint shows.
  const hintFollowsPictures = !!playerSlideshow && playerSlideshow.count > 1;
  useEffect(() => {
    if (!hintShown || hintFollowsPictures) return;
    const timer = window.setTimeout(nextLoadingHint, slideshowSeconds * 1000);
    return () => window.clearTimeout(timer);
  }, [hintShown, hintFollowsPictures, loadingHint, slideshowSeconds, nextLoadingHint]);

  // A new random phrase each time, facing the way portrait handouts are turned
  const toggleKillScreen = () => {
    if (textScreen) {
      setTextScreen(null);
      return;
    }
    const text = pickKillPhrase(lastKillPhraseRef.current, killLines);
    lastKillPhraseRef.current = text;
    setTextScreen({ text, rotation: portraitRotation, kill: true });
  };

  const showText = (line: string, kill: boolean) => {
    const text = cleanScreenText(line);
    if (!text) return false;
    if (kill) lastKillPhraseRef.current = text;
    setTextScreen({ text, rotation: portraitRotation, kill });
    return true;
  };

  // Blackout and the slideshow take each other's place: one key swaps them
  const toggleBlackout = () => {
    setSlideshowListing(null);
    // A new hint as it starts. None when lifting it: one picked then would never
    // show, yet the next blackout would avoid it instead of the one players saw.
    if (!blackout) nextLoadingHint();
    setBlackout((value) => !value);
  };

  const startBlackout = useCallback(() => {
    nextLoadingHint();
    setBlackout(true);
  }, [nextLoadingHint]);

  /** Show a fresh listing of the slideshow folder, or say there is nothing in it. */
  const showSlideshow = (listing: SlideshowListing) => {
    if (listing.count === 0) {
      setSlideshowListing(null);
      notify(
        `There are no pictures in the slideshow folder “${listing.folderName}”. Add some, or choose another folder, under Settings → Slideshow.`,
        'error',
        { durationMs: 9000 },
      );
      return;
    }
    // Its first picture, so a new hint too
    nextLoadingHint();
    setSlideshowListing(listing);
    setBlackout(false);
  };

  // The folder is listed afresh each time, so pictures added since are in it
  const toggleSlideshow = async () => {
    if (slideshowListing) {
      setSlideshowListing(null);
      return;
    }
    if (!api || listingSlideshowRef.current) return;
    listingSlideshowRef.current = true;
    try {
      showSlideshow(await api.listSlideshow());
    } catch (err) {
      console.error('Could not list the slideshow folder.', err);
      notify('Couldn’t read the slideshow folder.', 'error');
    } finally {
      listingSlideshowRef.current = false;
    }
  };

  // While the slideshow is on, it changes to the new folder's pictures at once
  const chooseSlideshowFolder = async () => {
    const listing = await api?.chooseSlideshowFolder();
    if (!listing) return;
    if (slideshowListing) showSlideshow(listing);
    else if (listing.count === 0) {
      notify(`There are no pictures in “${listing.folderName}” yet.`, 'info', { durationMs: 6000 });
    } else {
      const pictures = `${listing.count} picture${listing.count === 1 ? '' : 's'}`;
      notify(`The slideshow shows ${pictures} from “${listing.folderName}”.`, 'info');
    }
  };

  const revealSlideshowFolder = async () => {
    if (!(await api?.revealSlideshowFolder())) {
      notify('Couldn’t open the slideshow folder. Choose it again under Settings → Slideshow.', 'error');
    }
  };

  return {
    sent,
    blackout,
    textScreen,
    slideshowListing,
    toggleBlackout,
    startBlackout,
    toggleKillScreen,
    showText,
    hideText: () => setTextScreen(null),
    toggleSlideshow,
    chooseSlideshowFolder,
    revealSlideshowFolder,
  };
}
