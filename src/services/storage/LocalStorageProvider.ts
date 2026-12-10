import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { Readable } from 'stream';
import {
  IStorageProvider,
  StorageUploadParams,
  StorageUploadResult,
  StorageDownloadResult,
  StorageMetadataResult,
} from './IStorageProvider';
import { NotFoundError, AppError } from '../../utils/errors';

export class LocalStorageProvider implements IStorageProvider {
  private baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = path.resolve(baseDir);
    if (!fs.existsSync(this.baseDir)) {
      fs.mkdirSync(this.baseDir, { recursive: true });
    }
  }

  private resolveSafePath(bucket: string, key: string): string {
    const sanitizedKey = key.replace(/\\/g, '/');
    const fullPath = path.resolve(this.baseDir, bucket, sanitizedKey);
    const bucketRoot = path.resolve(this.baseDir, bucket);

    if (!fullPath.startsWith(bucketRoot)) {
      throw new AppError('Path traversal detected in storage key', 400, 'INVALID_STORAGE_PATH');
    }
    return fullPath;
  }

  async uploadObject(params: StorageUploadParams): Promise<StorageUploadResult> {
    const targetPath = this.resolveSafePath(params.bucket, params.key);
    const dir = path.dirname(targetPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    const hash = crypto.createHash('sha256');

    if (Buffer.isBuffer(params.body)) {
      hash.update(params.body);
      await fs.promises.writeFile(targetPath, params.body);
      const checksum = hash.digest('hex');

      // Write metadata companion file
      const metaPath = `${targetPath}.meta.json`;
      await fs.promises.writeFile(
        metaPath,
        JSON.stringify({
          contentType: params.contentType,
          sizeBytes: params.body.length,
          checksum,
        })
      );

      return {
        key: params.key,
        checksum,
        sizeBytes: params.body.length,
      };
    } else {
      const streamBody = params.body as Readable;
      const outStream = fs.createWriteStream(targetPath);
      let bytesWritten = 0;

      await new Promise<void>((resolve, reject) => {
        streamBody.on('data', (chunk: Buffer | string) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          hash.update(buf);
          bytesWritten += buf.length;
        });
        streamBody.pipe(outStream);
        outStream.on('finish', () => resolve());
        outStream.on('error', reject);
        streamBody.on('error', reject);
      });

      const checksum = hash.digest('hex');
      const metaPath = `${targetPath}.meta.json`;
      await fs.promises.writeFile(
        metaPath,
        JSON.stringify({
          contentType: params.contentType,
          sizeBytes: bytesWritten,
          checksum,
        })
      );

      return {
        key: params.key,
        checksum,
        sizeBytes: bytesWritten,
      };
    }
  }

  async downloadObject(params: { bucket: string; key: string }): Promise<StorageDownloadResult> {
    const targetPath = this.resolveSafePath(params.bucket, params.key);
    if (!fs.existsSync(targetPath)) {
      throw new NotFoundError(`Object '${params.key}' not found in storage`);
    }

    const stat = await fs.promises.stat(targetPath);
    let contentType = 'application/octet-stream';
    let checksum = '';

    const metaPath = `${targetPath}.meta.json`;
    if (fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(await fs.promises.readFile(metaPath, 'utf8'));
        contentType = meta.contentType || contentType;
        checksum = meta.checksum || '';
      } catch (e) {
        // Fallback
      }
    }

    const stream = fs.createReadStream(targetPath);
    return {
      stream,
      contentType,
      sizeBytes: stat.size,
      checksum,
    };
  }

  async deleteObject(params: { bucket: string; key: string }): Promise<void> {
    const targetPath = this.resolveSafePath(params.bucket, params.key);
    if (fs.existsSync(targetPath)) {
      await fs.promises.unlink(targetPath);
    }
    const metaPath = `${targetPath}.meta.json`;
    if (fs.existsSync(metaPath)) {
      await fs.promises.unlink(metaPath).catch(() => {});
    }
  }

  async getObjectMetadata(params: { bucket: string; key: string }): Promise<StorageMetadataResult> {
    const targetPath = this.resolveSafePath(params.bucket, params.key);
    if (!fs.existsSync(targetPath)) {
      return { exists: false };
    }

    const stat = await fs.promises.stat(targetPath);
    let contentType = 'application/octet-stream';
    let checksum = '';

    const metaPath = `${targetPath}.meta.json`;
    if (fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(await fs.promises.readFile(metaPath, 'utf8'));
        contentType = meta.contentType || contentType;
        checksum = meta.checksum || '';
      } catch (e) {
        // fallback
      }
    }

    return {
      exists: true,
      sizeBytes: stat.size,
      contentType,
      checksum,
    };
  }

  async generatePresignedDownloadUrl(params: {
    bucket: string;
    key: string;
    expiresInSeconds?: number;
  }): Promise<string> {
    // For local dev, return direct download URL placeholder or signed token path
    return `/v1/${params.bucket}/object/${params.key}`;
  }

  async checkObjectExists(params: { bucket: string; key: string }): Promise<boolean> {
    const targetPath = this.resolveSafePath(params.bucket, params.key);
    return fs.existsSync(targetPath);
  }
}
