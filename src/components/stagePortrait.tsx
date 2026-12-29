import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { rasterizeSvgFrame } from '../engine/mediaExporter';
import { createRigMemory, stepRigFrame } from '../engine/rigEngine';
import type { AvatarProfile } from '../engine/types';
import { AvatarSvg } from './AvatarSvg';

const VIEW_SIZE = 400; // the character drawings use a 400 x 400 view box
const PICTURE_SIZE = 384;
const MARGIN = 1.12; // room around the character, because Stage Framework also shows it in a circle

function createCanvas(size: number) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D context is unavailable.');
  return { canvas, ctx };
}

/** Finds the square around everything visible in the drawing, in view box units. */
async function findCharacterSquare(svg: SVGSVGElement) {
  const { ctx } = createCanvas(VIEW_SIZE);
  ctx.drawImage(await rasterizeSvgFrame(svg, VIEW_SIZE), 0, 0);
  const { data } = ctx.getImageData(0, 0, VIEW_SIZE, VIEW_SIZE);
  let [left, top, right, bottom] = [VIEW_SIZE, VIEW_SIZE, 0, 0];
  for (let y = 0; y < VIEW_SIZE; y += 1) {
    for (let x = 0; x < VIEW_SIZE; x += 1) {
      if (data[(y * VIEW_SIZE + x) * 4 + 3] < 40) continue; // skip faint shadows and glows
      left = Math.min(left, x);
      right = Math.max(right, x + 1);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y + 1);
    }
  }
  if (right <= left) return { x: 0, y: 0, size: VIEW_SIZE };
  const size = Math.max(right - left, bottom - top) * MARGIN;
  return { x: (left + right - size) / 2, y: (top + bottom - size) / 2, size };
}

/** Draws the character at rest, without the round backdrop, and returns it as an image data URL. */
export async function drawStagePortrait(profile: AvatarProfile): Promise<string> {
  const emotion = profile.personality.defaultEmotion;
  const frame = stepRigFrame(
    profile,
    {
      timeMs: 0,
      emotion,
      gestureId: 'none',
      gestureStartMs: 0,
      pointerX: 0,
      pointerY: 0,
      isSpeaking: false,
      viseme: 'rest',
      audioOpenness: 0,
      reducedMotion: true,
    },
    createRigMemory(emotion)
  );
  const holder = document.createElement('div');
  const root = createRoot(holder);
  try {
    flushSync(() => root.render(<AvatarSvg profile={profile} frame={frame} />));
    const svg = holder.querySelector('svg');
    if (!svg) throw new Error('The character could not be drawn.');
    svg
      .querySelectorAll('circle[fill="url(#rf-stage-glow)"], circle[fill="url(#rf-sp-glow)"]')
      .forEach((backdrop) => backdrop.remove());

    const square = await findCharacterSquare(svg);
    const scale = PICTURE_SIZE / square.size;
    const { canvas, ctx } = createCanvas(PICTURE_SIZE);
    const drawing = await rasterizeSvgFrame(svg, Math.round(VIEW_SIZE * scale));
    ctx.drawImage(drawing, -square.x * scale, -square.y * scale, VIEW_SIZE * scale, VIEW_SIZE * scale);
    return canvas.toDataURL('image/webp', 0.9);
  } finally {
    root.unmount();
  }
}
