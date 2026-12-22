// The tools, in a rail down the left edge of the map, where image editors
// (Photoshop, GIMP, Krita) and other VTTs (Foundry, Roll20) keep them. Each has
// an icon with its name beneath, since icons alone are hard to tell apart
// (NN/g, "Icon usability"); the key is in its tooltip. The current tool is
// tinted in the accent, with a bar at its left edge, as in VS Code's activity
// bar. The tool's options are in the toolbar above the map.
//
// Above the tools, the button that hides and shows the library panel (as VS
// Code's activity bar opens its side bar), and at the bottom the current
// tool's help, beside the tools it explains. Both stay put when the panel is
// hidden.

import { memo } from 'react';
import {
  BrickWall,
  CircleHelp,
  CircleUserRound,
  CloudFog,
  Flame,
  Grid3x3,
  MapPin,
  PanelLeftClose,
  PanelLeftOpen,
  Ruler,
  Scan,
  WandSparkles,
  type LucideIcon,
} from 'lucide-react';
import type { Tool } from './MapStage';
import { HelpButton } from './HelpButton';
import type { GmSettings, GmTools } from '../hooks/useGmController';
import type { OptionalTool } from '../types/map';
import { keyLabel } from '../lib/platform';

interface ToolDef {
  tool: Tool;
  label: string;
  icon: LucideIcon;
  title: string;
}

const TOOLS: ToolDef[] = [
  {
    tool: 'view',
    label: 'View',
    icon: Scan,
    title:
      'View (V): drag the frame to move the player view, and scroll over it to zoom. Hold Alt to move it while painting.',
  },
  {
    tool: 'fog',
    label: 'Fog',
    icon: CloudFog,
    title: 'Fog (F): paint fog of war. Left button reveals, right button covers.',
  },
  {
    tool: 'effect',
    label: 'Effects',
    icon: Flame,
    title: 'Effects (E): paint fire, poison or magic. Left button paints, right button erases.',
  },
  {
    tool: 'shapes',
    label: 'Spells',
    icon: WandSparkles,
    title: 'Spells (S): place spell areas sized in feet: circles, cubes, cones, lines and emanations.',
  },
  {
    tool: 'measure',
    label: 'Measure',
    icon: Ruler,
    title:
      'Measure (M): drag to see the distance in feet, or click point by point for a path round corners. Double-click or Enter finishes it.',
  },
  {
    tool: 'markers',
    label: 'Markers',
    icon: MapPin,
    title:
      'Markers (K): put down round markers only you see, such as where enemies will appear or something invisible stands.',
  },
  {
    tool: 'tokens',
    label: 'Tokens',
    icon: CircleUserRound,
    title:
      'Tokens (T): put figures on the map that the players see, with a picture from the Tokens tab or a plain colour.',
  },
  {
    tool: 'grid',
    label: 'Grid',
    icon: Grid3x3,
    title:
      'Grid (G): show the map\u2019s grid to the players, and choose its colour, opacity and line width. Set grid measures it.',
  },
  {
    tool: 'walls',
    label: 'Walls',
    icon: BrickWall,
    title:
      'Walls (W): draw walls, rooms, doors and lights, and set how dark the map is. Only you see the walls; the fog tools stop at them, and they cast the lights\u2019 shadows on the player screen.',
  },
];

interface ToolRailProps {
  tool: Tool;
  setTool: GmTools['setTool'];
  hasMap: boolean;
  /** Tools unticked in Settings → Tools */
  hiddenTools: OptionalTool[];
  showLibrary: boolean;
  toggleLibrary: GmSettings['toggleLibrary'];
}

/** A rail button: an icon with its name beneath, tinted in the accent while it is the current tool */
const railButton = (current = false) =>
  `relative flex h-13 w-14 shrink-0 flex-col items-center justify-center gap-1 rounded-sm text-[11px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-40 ${
    current
      ? 'bg-accent/15 text-accent-bright before:absolute before:inset-y-2 before:-left-1 before:w-0.5 before:rounded-full before:bg-accent'
      : 'text-ink hover:bg-raised-hover'
  }`;

// Memoized: the GM window re-renders on every frame of a drag, and the rail
// changes only with the tool
export const ToolRail = memo(function ToolRail({
  tool: currentTool,
  setTool,
  hasMap,
  hiddenTools,
  showLibrary,
  toggleLibrary,
}: ToolRailProps) {
  const PanelIcon = showLibrary ? PanelLeftClose : PanelLeftOpen;
  return (
    <div className="flex w-16 shrink-0 flex-col items-center gap-1 overflow-y-auto border-r border-line bg-panel py-2">
      {/* Named by its label; whether the panel is open is aria-expanded */}
      <button
        type="button"
        aria-controls="library-panel"
        aria-expanded={showLibrary}
        onClick={toggleLibrary}
        title={keyLabel(showLibrary ? 'Hide maps and handouts (Ctrl+B)' : 'Show maps and handouts (Ctrl+B)')}
        className={railButton()}
      >
        <PanelIcon aria-hidden="true" className="h-5 w-5" strokeWidth={1.75} />
        Library
      </button>
      <div aria-hidden="true" className="my-1 h-px w-10 shrink-0 bg-line" />
      <div role="group" aria-label="Tool" className="flex flex-col items-center gap-1">
        {TOOLS.filter((def) => !hiddenTools.includes(def.tool as OptionalTool)).map(
          ({ tool, label, icon: Icon, title }) => {
            const current = currentTool === tool;
            return (
              <button
                key={tool}
                type="button"
                aria-pressed={current}
                onClick={() => setTool(tool)}
                // The View tool works without a map: it is where the app starts
                disabled={tool !== 'view' && !hasMap}
                title={keyLabel(title)}
                className={railButton(current)}
              >
                <Icon aria-hidden="true" className="h-5 w-5" strokeWidth={1.75} />
                {label}
              </button>
            );
          },
        )}
      </div>
      {/* At the bottom, out of the way of the tools; the popover opens beside it */}
      <div className="mt-auto pt-1">
        <HelpButton
          topic={currentTool}
          trigger={(trigger) => (
            <button type="button" {...trigger} className={railButton()}>
              <CircleHelp aria-hidden="true" className="h-5 w-5" strokeWidth={1.75} />
              Help
            </button>
          )}
        />
      </div>
    </div>
  );
});
