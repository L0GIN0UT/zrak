/* global process, console */
// Verifies an exported MP4 of the export spike: ffprobe facts and the frame counter that the
// spike's render stamps into the top-left corner (16 blocks of 24 px, bit i = block i).
// Usage: node export-spike-verify.mjs <mp4> <expectedFrames> <fps> <width> <height>
import { spawnSync } from 'node:child_process';

const [file, framesArg, fpsArg, wArg, hArg] = process.argv.slice(2);
const frames = Number(framesArg);
const fps = Number(fpsArg);
const probe = spawnSync(
  'ffprobe',
  ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', file],
  { encoding: 'utf8', maxBuffer: 1 << 26 },
);
if (probe.status !== 0) {
  console.log(JSON.stringify({ ok: false, error: probe.stderr }));
  process.exit(1);
}
const info = JSON.parse(probe.stdout);
const v = info.streams.find((s) => s.codec_type === 'video');
const a = info.streams.find((s) => s.codec_type === 'audio');
const facts = {
  videoFrames: Number(v?.nb_read_frames),
  rFrameRate: v?.r_frame_rate,
  avgFrameRate: v?.avg_frame_rate,
  size: `${v?.width}x${v?.height}`,
  pixFmt: v?.pix_fmt,
  colorSpace: v?.color_space,
  colorRange: v?.color_range,
  videoDuration: Number(v?.duration),
  audio: a
    ? { codec: a.codec_name, duration: Number(a.duration), sampleRate: a.sample_rate }
    : null,
  formatDuration: Number(info.format.duration),
};

// Decode the counter strip: crop 384x24, scale to 16x1 with nearest neighbour, gray.
const dec = spawnSync(
  'ffmpeg',
  [
    '-v',
    'error',
    '-i',
    file,
    '-an',
    '-vf',
    'crop=384:24:0:0,scale=16:1:flags=neighbor,format=gray',
    '-f',
    'rawvideo',
    'pipe:1',
  ],
  { maxBuffer: 1 << 28 },
);
const raw = dec.stdout;
const count = Math.floor(raw.length / 16);
let wrong = 0;
let firstWrong = -1;
for (let i = 0; i < count; i++) {
  let value = 0;
  for (let b = 0; b < 16; b++) if ((raw[i * 16 + b] ?? 0) > 128) value |= 1 << b;
  if (value !== i) {
    wrong++;
    if (firstWrong < 0) firstWrong = i;
  }
}
const audioOk = a ? Math.abs(facts.audio.duration - frames / fps) <= 1 / fps : false;
const checks = {
  frameCountExact: facts.videoFrames === frames && count === frames,
  fps: facts.rFrameRate === `${fps}/1`,
  size: facts.size === `${wArg}x${hArg}`,
  durationExact: Math.abs(facts.videoDuration - frames / fps) < 1e-3,
  audioPresent: Boolean(a),
  audioWithinOneFrame: audioOk,
  counterSequenceIntact: wrong === 0 && count === frames,
};
console.log(
  JSON.stringify({
    ok: Object.values(checks).every(Boolean),
    checks,
    facts,
    decodedCounters: count,
    wrongCounters: wrong,
    firstWrong,
  }),
);
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
