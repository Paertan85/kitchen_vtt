// “Report a problem”: what a report holds, and the zip it is saved as. The GM
// reads the text first, and exactly that text is what is saved: nothing is
// ever sent anywhere by the app.

import { app, screen } from 'electron';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import { pipeline } from 'node:stream/promises';
import * as yazl from 'yazl';
import type { ProblemReport } from '../src/types/map';
import { readLog } from './log';

const gigabytes = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

/** The graphics cards, as far as the system names them, and what is drawn by them. */
async function graphics(): Promise<string[]> {
  const lines: string[] = [];
  try {
    const info = (await app.getGPUInfo('basic')) as {
      gpuDevice?: { active?: boolean; vendorId?: number; deviceId?: number; driverVersion?: string }[];
      auxAttributes?: { glRenderer?: string };
    };
    const hex = (value?: number) => (value ?? 0).toString(16).padStart(4, '0');
    for (const card of info.gpuDevice ?? []) {
      const driver = card.driverVersion ? `, driver ${card.driverVersion}` : '';
      lines.push(
        `Graphics card: ${hex(card.vendorId)}:${hex(card.deviceId)}${driver}${card.active ? ' (in use)' : ''}`,
      );
    }
    if (info.auxAttributes?.glRenderer) lines.push(`Drawn with: ${info.auxAttributes.glRenderer}`);
  } catch {
    lines.push('Graphics card: unknown');
  }
  const status = app.getGPUFeatureStatus() as unknown as Record<string, string>;
  lines.push(
    `Hardware: drawing ${status.gpu_compositing}, video ${status.video_decode}, canvas ${status['2d_canvas']}`,
  );
  return lines;
}

/** What the report says, for the GM to read before it is saved. */
export async function makeReport(gmDisplayId: number | null, playerDisplayId: number | null) {
  const screens = screen.getAllDisplays().map((display, index) => {
    const { width, height } = display.size;
    const scale = display.scaleFactor;
    const uses = [
      display.id === gmDisplayId && 'GM window',
      display.id === playerDisplayId && 'player screen',
    ].filter(Boolean);
    return (
      `Screen ${index + 1}: ${Math.round(width * scale)} × ${Math.round(height * scale)}, ` +
      `scale ${Math.round(scale * 100)} %, ${Math.round(display.displayFrequency)} Hz` +
      (uses.length > 0 ? ` (${uses.join(', ')})` : '')
    );
  });
  const about = [
    `Kitchen VTT ${app.getVersion()}${app.isPackaged ? '' : ' (run from source)'}`,
    `Electron ${process.versions.electron}, Chromium ${process.versions.chrome}`,
    `System: ${os.version()} ${os.release()}, ${process.arch}`,
    `Processor: ${os.cpus()[0]?.model.trim() ?? 'unknown'}`,
    `Memory: ${gigabytes(os.totalmem())}, ${gigabytes(os.freemem())} free`,
    ...(await graphics()),
    ...screens,
  ].join('\n');
  const report: ProblemReport = { about, log: readLog() || 'Nothing has gone wrong that was noted.' };
  return report;
}

/** Save the report as a zip; a file cut short is deleted. */
export async function saveReport(report: ProblemReport, file: string): Promise<void> {
  const zip = new yazl.ZipFile();
  zip.addBuffer(Buffer.from(`${report.about}\n`), 'about.txt');
  zip.addBuffer(Buffer.from(`${report.log}\n`), 'log.txt');
  zip.end();
  try {
    await pipeline(zip.outputStream, createWriteStream(file));
  } catch (err) {
    await fs.rm(file, { force: true }).catch(() => undefined);
    throw err;
  }
}
