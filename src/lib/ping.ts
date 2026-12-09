// Pings: the GM points the players to a spot on the map, in the View tool.
//
// Circle  a click pulses a ring there (the .map-ping CSS animation, played by
//         the compositor; its element goes when the animation ends)
// Dot     while the left button is held the dot follows the mouse, leaving a
//         trail that fades over PING_TRAIL_MS (PingTrail)
//
// PingTrail draws on a canvas only while there is something moving: a dot
// held still, or nothing left to draw, stops its animation frames, and an
// empty canvas is shrunk to 0 × 0 so it holds no pixels.

import type { Point } from '../types/map';

export type PingTool = 'circle' | 'dot';

export type PingColor = 'red' | 'yellow' | 'cyan' | 'green' | 'magenta' | 'white';

/** In the order the toolbar shows them; bright, so they read on any map */
export const PING_COLORS: readonly PingColor[] = ['red', 'yellow', 'cyan', 'green', 'magenta', 'white'];

export const DEFAULT_PING_COLOR: PingColor = 'red';

/** Label, and the colour as space-separated RGB so it can take an alpha: `rgb(${rgb} / 0.5)` */
export const PING_COLOR_STYLES: Record<PingColor, { label: string; rgb: string }> = {
  red: { label: 'Red', rgb: '255 54 54' },
  yellow: { label: 'Yellow', rgb: '255 210 63' },
  cyan: { label: 'Cyan', rgb: '40 220 240' },
  green: { label: 'Green', rgb: '80 230 90' },
  magenta: { label: 'Magenta', rgb: '255 70 220' },
  white: { label: 'White', rgb: '255 255 255' },
};

export const isPingColor = (value: unknown): value is PingColor => PING_COLORS.includes(value as PingColor);

/** A circle ping, or where the dot is: map pixels and a colour */
export interface PingMark {
  x: number;
  y: number;
  color: PingColor;
}

/** How long the dot's trail takes to fade */
export const PING_TRAIL_MS = 1000;

/** Trail points kept; pointer moves come at most once a frame, so this is more than a second's worth */
const MAX_TRAIL_POINTS = 240;

interface TrailPoint extends Point {
  t: number;
}

/** The dot and its trail, on a canvas laid over the map. */
export class PingTrail {
  private trail: TrailPoint[] = [];
  /** Where the dot is while the button is held; null once let go */
  private head: Point | null = null;
  private color: PingColor = DEFAULT_PING_COLOR;
  private frame = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    /** Map pixels → the canvas's CSS pixels; read at every draw, so it follows panning and zooming */
    private readonly project: (point: Point) => Point,
    /** The dot's radius and the trail's width, in CSS pixels */
    private readonly size: () => { radius: number; width: number },
  ) {}

  move(at: Point, color: PingColor) {
    this.color = color;
    this.head = { x: at.x, y: at.y };
    this.trail.push({ x: at.x, y: at.y, t: performance.now() });
    if (this.trail.length > MAX_TRAIL_POINTS) this.trail.shift();
    this.schedule();
  }

  /** The button was let go: the dot goes, and its trail fades out. */
  lift() {
    this.head = null;
    this.schedule();
  }

  /** Draw again where the map now is, if anything is shown. */
  redraw() {
    if (this.head || this.trail.length > 0) this.schedule();
  }

  clear() {
    this.trail = [];
    this.head = null;
    this.schedule();
  }

  dispose() {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  private schedule() {
    if (!this.frame) this.frame = requestAnimationFrame(this.draw);
  }

  private draw = (now: number) => {
    this.frame = 0;
    const { canvas } = this;
    const cutoff = now - PING_TRAIL_MS;
    while (this.trail.length > 0 && this.trail[0].t < cutoff) this.trail.shift();
    if (!this.head && this.trail.length === 0) {
      canvas.width = 0;
      canvas.height = 0;
      delete canvas.dataset.active;
      return;
    }
    const scale = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * scale)) canvas.width = Math.round(w * scale);
    if (canvas.height !== Math.round(h * scale)) canvas.height = Math.round(h * scale);
    const context = canvas.getContext('2d');
    if (!context) return;
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.clearRect(0, 0, w, h);
    const { radius, width } = this.size();
    const rgb = PING_COLOR_STYLES[this.color].rgb;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    // Each segment as old as its newer end: the trail thins out behind the dot
    let previous: Point | null = null;
    for (const point of this.trail) {
      const at = this.project(point);
      if (previous) {
        const fresh = 1 - (now - point.t) / PING_TRAIL_MS;
        context.beginPath();
        context.moveTo(previous.x, previous.y);
        context.lineTo(at.x, at.y);
        // A dark edge keeps it seen on a light map as on a dark one
        context.strokeStyle = `rgb(0 0 0 / ${0.45 * fresh})`;
        context.lineWidth = width + 3;
        context.stroke();
        context.strokeStyle = `rgb(${rgb} / ${fresh})`;
        context.lineWidth = width * (0.4 + 0.6 * fresh);
        context.stroke();
      }
      previous = at;
    }
    if (this.head) {
      const at = this.project(this.head);
      context.beginPath();
      context.arc(at.x, at.y, radius * 1.8, 0, Math.PI * 2);
      context.fillStyle = `rgb(${rgb} / 0.25)`;
      context.fill();
      context.beginPath();
      context.arc(at.x, at.y, radius, 0, Math.PI * 2);
      context.fillStyle = `rgb(${rgb})`;
      context.fill();
      context.strokeStyle = 'rgb(0 0 0 / 0.6)';
      context.lineWidth = 2;
      context.stroke();
    }
    canvas.dataset.active = '';
    // Only while the trail still fades: a dot held still needs no more frames
    if (this.trail.length > 0) this.schedule();
  };
}
