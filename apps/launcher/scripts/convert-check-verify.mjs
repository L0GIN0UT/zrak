/* global process, console, Buffer */
// Verifies one output of the converter end-to-end check with ffprobe / ffmpeg.
// Usage: node convert-check-verify.mjs <spec.json> where the json file holds
//   { path, format, frames, fps, width, height, audio: bool, audioSec?, startSec?, counter: bool,
//     alpha: bool }
// Prints one JSON line { ok, checks, facts }.
import { spawnSync } from 'node:child_process';
import {
  readdirSync,
  readFileSync,
  statSync,
  openSync,
  readSync,
  closeSync,
  existsSync,
} from 'node:fs';
import { join } from 'node:path';

const spec = JSON.parse(readFileSync(process.argv[2] ?? '', 'utf8').replace(/^\uFEFF/, ''));
const { format, frames, fps, width, height } = spec;
const fpsFrac =
  { 23.976: '24000/1001', 29.97: '30000/1001', 59.94: '60000/1001' }[fps] ?? `${fps}/1`;

function probe(file) {
  const r = spawnSync(
    'ffprobe',
    ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', file],
    { encoding: 'utf8', maxBuffer: 1 << 26 },
  );
  if (r.status !== 0) return null;
  return JSON.parse(r.stdout);
}

function counters(file, pattern) {
  const args = ['-v', 'error'];
  if (pattern) args.push('-framerate', String(fps));
  args.push(
    '-i',
    file,
    '-an',
    '-vf',
    'crop=384:24:0:0,scale=16:1:flags=neighbor,format=gray',
    '-f',
    'rawvideo',
    'pipe:1',
  );
  const dec = spawnSync('ffmpeg', args, { maxBuffer: 1 << 28 });
  const raw = dec.stdout;
  const n = Math.floor(raw.length / 16);
  const first = Math.round((spec.startSec ?? 0) * fps);
  let wrong = 0;
  let firstWrong = -1;
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (let b = 0; b < 16; b++) if ((raw[i * 16 + b] ?? 0) > 128) v |= 1 << b;
    if (v !== first + i) {
      wrong++;
      if (firstWrong < 0) firstWrong = i;
    }
  }
  return { decoded: n, wrong, firstWrong };
}

/** Alpha range of the first frame (an engine picture has ink on transparent: 0 and 255 both occur). */
function alphaRange(file, pattern) {
  const args = ['-v', 'error'];
  if (pattern) args.push('-framerate', String(fps));
  args.push('-i', file, '-frames:v', '1', '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1');
  const r = spawnSync('ffmpeg', args, { maxBuffer: 1 << 28 });
  let min = 255;
  let max = 0;
  for (let i = 3; i < r.stdout.length; i += 4) {
    const a = r.stdout[i];
    if (a < min) min = a;
    if (a > max) max = a;
  }
  return { min, max };
}

/** Alpha at the left and right edge of the middle row of the first frame. */
function alphaRamp(file, pattern) {
  const args = ['-v', 'error'];
  if (pattern) args.push('-framerate', String(fps));
  args.push('-i', file, '-frames:v', '1', '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1');
  const r = spawnSync('ffmpeg', args, { maxBuffer: 1 << 28 });
  const px = (x, y) => r.stdout[(y * width + x) * 4 + 3] ?? -1;
  const y = Math.floor(height / 2);
  return { left: px(20, y), right: px(width - 20, y) };
}

function atomOrder(file) {
  // faststart: `moov` must come before `mdat`.
  const fd = openSync(file, 'r');
  const buf = Buffer.alloc(1 << 16);
  const n = readSync(fd, buf, 0, buf.length, 0);
  closeSync(fd);
  const text = buf.subarray(0, n).toString('latin1');
  const moov = text.indexOf('moov');
  const mdat = text.indexOf('mdat');
  return { moov, mdat, moovFirst: moov >= 0 && (mdat < 0 || moov < mdat) };
}

const out = { ok: false, checks: {}, facts: {} };
const done = (extra = {}) => {
  Object.assign(out.checks, extra);
  out.ok = Object.values(out.checks).every(Boolean);
  console.log(JSON.stringify(out));
  process.exit(out.ok ? 0 : 1);
};

if (!existsSync(spec.path)) done({ outputExists: false });
const common = (v, a, info) => {
  out.facts = {
    videoFrames: Number(v?.nb_read_frames),
    rFrameRate: v?.r_frame_rate,
    size: `${v?.width}x${v?.height}`,
    pixFmt: v?.pix_fmt,
    codec: v?.codec_name,
    profile: v?.profile,
    colorSpace: v?.color_space,
    videoDuration: Number(v?.duration),
    formatDuration: Number(info.format.duration),
    audio: a ? { codec: a.codec_name, duration: Number(a.duration) } : null,
  };
  const c = {
    frameCountExact: out.facts.videoFrames === frames,
    fps: out.facts.rFrameRate === fpsFrac,
    size: out.facts.size === `${width}x${height}`,
  };
  if (format !== 'gif')
    c.durationExact =
      Math.abs(out.facts.videoDuration - (frames * 1) / fps) < 2e-3 * Math.max(1, frames / 300);
  if (spec.audio) {
    c.audioPresent = Boolean(a);
    c.audioWithinOneFrame = a
      ? Math.abs(Number(a.duration) - frames / fps) <= 1 / fps + 0.02
      : false;
  } else {
    c.noAudio = !a;
  }
  return c;
};

if (format === 'png-sequence') {
  if (!statSync(spec.path).isDirectory()) done({ isFolder: false });
  const files = readdirSync(spec.path)
    .filter((f) => f.endsWith('.png'))
    .sort();
  const first = join(spec.path, files[0] ?? '');
  const info = probe(first);
  const v = info?.streams?.[0];
  out.facts = {
    files: files.length,
    pixFmt: v?.pix_fmt,
    size: `${v?.width}x${v?.height}`,
    first: files[0],
    last: files[files.length - 1],
  };
  const checks = {
    frameCountExact: files.length === frames,
    sequential: files.every(
      (f, i) => /_\d{5}\.png$/.test(f) && Number(f.match(/_(\d{5})\.png$/)[1]) === i + 1,
    ),
    size: out.facts.size === `${width}x${height}`,
    rgba: v?.pix_fmt === 'rgba',
    notPartFolder: !spec.path.endsWith('.part'),
  };
  if (spec.alpha) {
    if (spec.alphaMode === 'ink') {
      const range = alphaRange(first, false);
      out.facts.alpha = range;
      checks.alphaTransparentAndInk = range.min === 0 && range.max > 200;
    } else {
      const ramp = alphaRamp(first, false);
      out.facts.alpha = ramp;
      checks.alphaVaries = ramp.left >= 0 && ramp.left < ramp.right && ramp.left < 255;
    }
  }
  if (spec.counter) {
    // The pattern is an image2 pattern: a literal % in the folder or file name must be doubled.
    const stem = files[0].replace(/_\d{5}\.png$/, '').replace(/%/g, '%%');
    const c = counters(join(spec.path.replace(/%/g, '%%'), `${stem}_%05d.png`), true);
    out.facts.counters = c;
    checks.counterSequenceIntact = c.wrong === 0 && c.decoded === frames;
  }
  done(checks);
}

if (format === 'png' || format === 'jpg') {
  // One picture: codec, size, pixel format and (png) the exact pixels the preview showed.
  const info1 = probe(spec.path);
  if (!info1) done({ probeable: false });
  const v1 = info1.streams.find((s) => s.codec_type === 'video');
  out.facts = { size: `${v1?.width}x${v1?.height}`, pixFmt: v1?.pix_fmt, codec: v1?.codec_name };
  const checks1 = {
    size: out.facts.size === `${width}x${height}`,
    noPartLeft: !existsSync(`${spec.path}.part`),
    sizeOnDisk: statSync(spec.path).size > 0,
  };
  if (format === 'png') {
    checks1.codecPng = v1?.codec_name === 'png';
    checks1.pixFmt = v1?.pix_fmt === (spec.alpha ? 'rgba' : 'rgb24');
  } else {
    checks1.codecJpeg = v1?.codec_name === 'mjpeg';
    checks1.pixFmt = /^yuvj444p$/.test(v1?.pix_fmt ?? '');
  }
  const dec = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      spec.path,
      '-frames:v',
      '1',
      '-pix_fmt',
      'rgba',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { maxBuffer: 1 << 28 },
  );
  const exported = dec.stdout;
  let ink = 0;
  for (let i = 0; i < exported.length; i += 4)
    if (exported[i] + exported[i + 1] + exported[i + 2] > 0) ink++;
  out.facts.inkShare = Number((ink / Math.max(1, exported.length / 4)).toFixed(3));
  checks1.hasPicture = ink > 0 && exported.length === width * height * 4;
  if (spec.previewDump && existsSync(spec.previewDump)) {
    const seen = readFileSync(spec.previewDump);
    let differing = 0;
    let maxDiff = 0;
    const n = Math.min(seen.length, exported.length);
    for (let i = 0; i < n; i++) {
      const d = Math.abs(seen[i] - exported[i]);
      if (d) differing++;
      if (d > maxDiff) maxDiff = d;
    }
    out.facts.previewVsExport = {
      bytes: n,
      differing,
      maxDiff,
      sameLength: seen.length === exported.length,
    };
    // PNG is lossless: the file must be the preview's pixels. JPEG is lossy, so only closeness.
    checks1.previewMatches =
      seen.length === exported.length && (format === 'png' ? differing === 0 : maxDiff <= 24);
  }
  done(checks1);
}

const info = probe(spec.path);
if (!info) done({ probeable: false });
const v = info.streams.find((s) => s.codec_type === 'video');
const a = info.streams.find((s) => s.codec_type === 'audio');
const checks = common(v, a, info);
checks.sizeOnDisk = statSync(spec.path).size > 0;
if (format === 'mp4') {
  checks.codecH264 = v?.codec_name === 'h264';
  checks.pixFmt = v?.pix_fmt === 'yuv420p';
  checks.bt709 = v?.color_space === 'bt709';
  checks.faststart = atomOrder(spec.path).moovFirst;
} else if (format === 'prores4444') {
  checks.codecProres = v?.codec_name === 'prores' && /4444/.test(v?.profile ?? '');
  // The encoder is fed yuva444p10le; ffmpeg's decoder reports a 4444 stream as 12-bit.
  checks.pixFmt = /^yuva444p1[02]le$/.test(v?.pix_fmt ?? '');
  if (spec.audio) checks.audioPcm = a?.codec_name === 'pcm_s16le';
} else if (format === 'gif') {
  checks.codecGif = v?.codec_name === 'gif';
  checks.durationClose = Math.abs(out.facts.videoDuration - frames / fps) <= 0.011 * frames + 0.1;
  const head = readFileSync(spec.path).subarray(0, 2048).toString('latin1');
  const i = head.indexOf('NETSCAPE2.0');
  checks.loopsForever =
    i >= 0 && head.charCodeAt(i + 11 + 1 + 1) === 0 && head.charCodeAt(i + 11 + 1 + 2) === 0;
  delete checks.durationExact;
}
if (spec.alpha && format === 'prores4444') {
  if (spec.alphaMode === 'ink') {
    const range = alphaRange(spec.path, false);
    out.facts.alpha = range;
    checks.alphaTransparentAndInk = range.min === 0 && range.max > 200;
  } else {
    const ramp = alphaRamp(spec.path, false);
    out.facts.alpha = ramp;
    checks.alphaVaries = ramp.left >= 0 && ramp.left < ramp.right && ramp.left < 255;
  }
}
if (spec.counter && format !== 'gif') {
  const c = counters(spec.path, false);
  out.facts.counters = c;
  checks.counterSequenceIntact = c.wrong === 0 && c.decoded === frames;
}
done(checks);
