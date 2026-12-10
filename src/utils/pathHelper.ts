import { BadRequestError } from './errors';

export function normalizeObjectPath(rawPath: string): string {
  if (!rawPath || typeof rawPath !== 'string') {
    throw new BadRequestError('Path must be a non-empty string');
  }

  // Reject null bytes
  if (rawPath.indexOf('\0') !== -1) {
    throw new BadRequestError('Path contains invalid null byte');
  }

  // Normalize separators
  let normalized = rawPath.replace(/\\/g, '/');

  // Strip leading and trailing slashes
  normalized = normalized.replace(/^\/+|\/+$/g, '');

  // Prevent path traversal
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (seg === '..' || seg === '.') {
      throw new BadRequestError('Path traversal sequences (.. or .) are strictly forbidden');
    }
    if (!seg.trim()) {
      throw new BadRequestError('Path contains empty segments');
    }
  }

  if (normalized.length > 1024) {
    throw new BadRequestError('Path exceeds maximum length of 1024 characters');
  }

  return normalized;
}

export function extractFilenameAndExtension(normalizedPath: string): { name: string; extension?: string } {
  const parts = normalizedPath.split('/');
  const name = parts[parts.length - 1];
  const lastDot = name.lastIndexOf('.');
  const extension = lastDot > 0 ? name.slice(lastDot + 1).toLowerCase() : undefined;
  return { name, extension };
}

/**
 * Formats a Content-Disposition header value compliant with RFC 6266 / RFC 5987.
 * Prevents Node.js "TypeError: Invalid character in header content" when filenames
 * contain unicode, non-ASCII characters, or special whitespace (e.g. macOS screenshot narrow spaces \u202F).
 */
export function formatContentDisposition(disposition: 'inline' | 'attachment', filename: string): string {
  const cleanAscii = filename
    .replace(/[^\x20-\x7E]/g, '_')
    .replace(/["\\]/g, '_');

  const encodedUtf8 = encodeURIComponent(filename)
    .replace(/['()]/g, escape)
    .replace(/\*/g, '%2A');

  return `${disposition}; filename="${cleanAscii}"; filename*=UTF-8''${encodedUtf8}`;
}

