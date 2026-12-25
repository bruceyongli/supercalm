import { storedFileStream } from './stored_file.js';

// Keep attachments, standalone files and relative audio in rendered reports in sync.
export const audioContentTypes = {
  '.wav': 'audio/wav',
  '.wave': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
  '.aif': 'audio/aiff',
  '.aiff': 'audio/aiff',
};

function mediaByteRange(header, size) {
  if (!header) return null;
  const match = String(header).trim().match(/^bytes=(\d*)-(\d*)$/i);
  if (!match || (!match[1] && !match[2]) || size <= 0) return { invalid: true };
  let start;
  let end;
  if (!match[1]) {
    const suffix = Number(match[2]);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= size) {
      return { invalid: true };
    }
    end = Math.min(end, size - 1);
  }
  return { start, end };
}

// Call only after the route has authorized the file. Preserve its response
// policy (including the render grant's CSP and CORS headers) on range requests.
export function streamMediaFile(req, res, target, file, headers) {
  const { size } = file.info;
  const range = mediaByteRange(req.headers.range, size);
  if (range?.invalid) {
    res.writeHead(416, { ...headers, 'accept-ranges': 'bytes', 'content-range': `bytes */${size}`, 'content-length': 0 });
    return res.end();
  }
  const { start, end } = range || { start: 0, end: size - 1 };
  res.writeHead(range ? 206 : 200, {
    ...headers,
    'accept-ranges': 'bytes',
    'content-length': end - start + 1,
    ...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
  });
  if (!size) return res.end();
  const stream = storedFileStream(target, file, { start, end });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}
