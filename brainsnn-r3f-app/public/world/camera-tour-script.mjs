import { MAX_CAMERA_KEYFRAMES, MAX_CAMERA_DURATION, MAX_SHOT_NAME } from './camera-path.mjs';
import { createDirectedShot } from './camera-tour-director.mjs';

const shotStyles = new Map([
  ['wide', 'overview'], ['overview', 'overview'], ['approach', 'approach'],
  ['detail', 'detail'], ['hold', 'hold'],
]);

/** Each line moves from the previous pose to its requested framing over its duration.
 * A hold keeps the previous pose throughout, or the viewer's pose on the first line.
 * The extra endpoint gives the final instruction its full screen time.
 */
export function compileShotScript(script, view, defaultSeconds = 3) {
  if (typeof script !== 'string' || script.length > 8192) throw Error('Use a shot list under 8,192 characters.');
  if (!Number.isFinite(defaultSeconds) || defaultSeconds < 0.5 || defaultSeconds > 15) {
    throw Error('Choose a default shot duration between 0.5 and 15 seconds.');
  }
  const frames = [];
  let time = 0;
  let pose = view;
  for (const [index, raw] of script.split(/\r?\n/).entries()) {
    if (!raw.trim()) continue;
    const error = message => Error(`Line ${index + 1}: ${message}`);
    if (frames.length >= MAX_CAMERA_KEYFRAMES - 1) throw error('Use up to 31 shots.');
    const match = /^\s*([a-z]+)(?:\s+(\d+(?:\.\d{1,2})?)\s*(?:s|sec|seconds?)?)?\s*(?:\|\s*(.*?))?\s*$/i.exec(raw);
    const style = match && shotStyles.get(match[1].toLowerCase());
    if (!style) throw error('Use wide, approach, detail or hold, then an optional duration and | title.');
    const seconds = match[2] === undefined ? defaultSeconds : Number(match[2]);
    if (seconds < 0.5 || seconds > 15) throw error('Each shot must last 0.5 to 15 seconds.');
    const title = match[3]?.trim() || style.charAt(0).toUpperCase() + style.slice(1);
    if (title.length > MAX_SHOT_NAME) throw error(`Use at most ${MAX_SHOT_NAME} characters for the title.`);
    frames.push({ eye: [...pose.eye], target: [...pose.target], fov: pose.fov, time, shot: {name: title} });
    if (style !== 'hold') pose = createDirectedShot(view, style);
    time = Math.round((time + seconds) * 100) / 100;
    if (time > MAX_CAMERA_DURATION) throw error('The complete shot list must fit in 60 seconds.');
  }
  if (!frames.length) throw Error('Enter at least one shot.');
  const last = frames.at(-1);
  frames.push({ eye: [...pose.eye], target: [...pose.target], fov: pose.fov, time, shot: {...last.shot} });
  return frames;
}
