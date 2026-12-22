// The Tokens tool's options in the toolbar: a plain token to add, the colour
// and size of the next one and of the selected one, and the selected token's
// name, what players see of it, its turn and its removal; then Snap, on a map
// with a grid. The yes-or-no options are icon buttons, so the bar stays short
// in a small window.

import { RotateCw, Skull, Tag, Trash2, EyeOff } from 'lucide-react';
import { Button, ButtonGroup, Divider, inputClass } from '../ui/controls';
import {
  MAX_TOKEN_NAME,
  MAX_TOKEN_RADIUS,
  MIN_TOKEN_RADIUS,
  TOKEN_COLORS,
  TOKEN_RADIUS_STEP,
  TOKEN_SIZES,
  TOKEN_STYLES,
  cleanTokenName,
} from '../lib/tokens';
import { keyLabel } from '../lib/platform';
import type { GmTokens } from '../hooks/useGmController';

const SIZE_TITLE_GRID =
  'Token size: Tiny, Medium (a square), Large, Huge or Gargantuan, for the selected token and the next plain one.';
const SIZE_TITLE_FREE =
  'Token size, in pixels of the map like the fog brush, so it zooms with the map; for the selected token and the next plain one.';

export function TokenControls({ tokens }: { tokens: GmTokens }) {
  const { selected, hasGrid } = tokens;
  const sizeIndex = TOKEN_SIZES.findIndex((size) => size.squares === tokens.size);
  // Kept as typed, so a space between two words can be typed; trimmed when the field is left
  const name = selected?.name ?? '';

  const flag = (key: 'nameShown' | 'hidden' | 'defeated', label: string, title: string, Icon: typeof Tag) => {
    const on = !!selected?.[key];
    return (
      <Button
        square
        tone={on ? 'on' : 'plain'}
        aria-pressed={on}
        aria-label={label}
        disabled={!selected}
        onClick={() => tokens.setFlag(key, !on)}
        title={selected ? title : `${title} Select a token first.`}
      >
        <Icon className="h-4 w-4" />
      </Button>
    );
  };

  return (
    <>
      <Button
        onClick={tokens.addPlain}
        title="Plain token: a disc of the colour and size chosen here, with the next free number, in the middle of the player view. Tokens with pictures are dragged from the Tokens tab."
      >
        Plain token
      </Button>
      <ButtonGroup track label="Token colour">
        {TOKEN_COLORS.map((color) => (
          <Button
            key={color}
            square
            tone={tokens.color === color ? 'on' : 'plain'}
            aria-pressed={tokens.color === color}
            aria-label={TOKEN_STYLES[color].label}
            onClick={() => tokens.setColor(color)}
            title={
              color === 'none'
                ? 'None: a picture shows whole, square, with no ring; a plain token is grey'
                : `${TOKEN_STYLES[color].label}: the ring round the selected picture, or the colour of a plain token`
            }
          >
            <span
              aria-hidden="true"
              className={`h-4 w-4 border ${color === 'none' ? 'border-dashed border-muted' : 'rounded-full border-black/40'}`}
              style={color === 'none' ? undefined : { backgroundColor: `rgb(${TOKEN_STYLES[color].rgb})` }}
            />
          </Button>
        ))}
      </ButtonGroup>
      <label
        className="flex items-center gap-2 pl-1 text-[13px] text-muted"
        title={hasGrid ? SIZE_TITLE_GRID : SIZE_TITLE_FREE}
      >
        Size
        {hasGrid ? (
          <input
            type="range"
            min={0}
            max={TOKEN_SIZES.length - 1}
            step={1}
            value={Math.max(0, sizeIndex)}
            onChange={(event) => tokens.setSize(TOKEN_SIZES[Number(event.target.value)].squares)}
            aria-label="Token size"
            aria-valuetext={TOKEN_SIZES[Math.max(0, sizeIndex)].label}
            className="w-20 accent-accent"
          />
        ) : (
          <input
            type="range"
            min={MIN_TOKEN_RADIUS}
            max={MAX_TOKEN_RADIUS}
            step={TOKEN_RADIUS_STEP}
            value={tokens.size}
            onChange={(event) => tokens.setSize(Number(event.target.value))}
            aria-label="Token size"
            className="w-20 accent-accent"
          />
        )}
        <span className="w-[5.5rem] text-ink tabular-nums">
          {hasGrid ? TOKEN_SIZES[Math.max(0, sizeIndex)].label : tokens.size}
        </span>
      </label>
      <Divider />
      <input
        type="text"
        aria-label="Token name"
        placeholder="Name"
        value={name}
        maxLength={MAX_TOKEN_NAME}
        disabled={!selected}
        title={
          selected
            ? 'The selected token’s name. You always see it; players only with Players see name.'
            : 'Select a token to name it.'
        }
        onChange={(event) => tokens.setName(event.target.value)}
        onBlur={() => {
          const clean = cleanTokenName(name);
          if (selected && clean !== name) tokens.setName(clean);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur();
        }}
        autoComplete="off"
        spellCheck={false}
        className={`${inputClass} w-28 disabled:opacity-40`}
      />
      <ButtonGroup track label="Selected token">
        {flag(
          'nameShown',
          'Players see name',
          'Players see name: show the token’s name on the player screen too.',
          Tag,
        )}
        {flag('hidden', 'Hidden', 'Hidden: players don’t see the token. You see it faint.', EyeOff)}
        {flag('defeated', 'Defeated', 'Defeated: grey the token and cross it out, for players too.', Skull)}
        <Button
          square
          tone="plain"
          aria-label="Rotate"
          disabled={!tokens.selectedHasPicture}
          onClick={tokens.rotate}
          title={
            tokens.selectedHasPicture
              ? 'Rotate: turn the selected picture an eighth of a turn'
              : 'Rotate: select a token with a picture to turn it'
          }
        >
          <RotateCw className="h-4 w-4" />
        </Button>
        <Button
          square
          tone="plain"
          aria-label="Remove token"
          disabled={!selected}
          onClick={tokens.removeSelected}
          title={keyLabel('Remove the selected token (Delete, or right-click it; undo with Ctrl+Z)')}
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      </ButtonGroup>
      {hasGrid && (
        <Button
          tone={tokens.snap ? 'on' : 'plain'}
          aria-pressed={tokens.snap}
          onClick={tokens.toggleSnap}
          title={keyLabel(
            'Snap: tokens keep to the grid’s squares. Off, they go where you drop them. Holding Ctrl while dragging does the opposite.',
          )}
        >
          Snap
        </Button>
      )}
    </>
  );
}
