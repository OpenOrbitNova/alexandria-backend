import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Readable } from 'stream';
import crypto from 'crypto';
import {
  IStorageProvider,
  StorageUploadParams,
  StorageUploadResult,
  StorageDownloadResult,
  StorageMetadataResult,
} from './IStorageProvider';
import { NotFoundError, AppError } from '../../utils/errors';
import { logger } from '../../utils/logger';

export interface S3Config {
  endpoint?: string;
  region: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  forcePathStyle?: boolean;
  defaultBucket?: string;
}

export class S3StorageProvider implements IStorageProvider {
  private client: S3Client;
  private defaultBucket?: string;
  private config: S3Config;

  constructor(config: S3Config) {
    this.config = config;
    this.defaultBucket = config.defaultBucket;
    this.client = new S3Client({
      endpoint: config.endpoint || undefined,
      region: config.region || 'auto',
      credentials:
        config.accessKeyId && config.secretAccessKey
          ? {
              accessKeyId: config.accessKeyId,
              secretAccessKey: config.secretAccessKey,
            }
          : undefined,
      forcePathStyle: config.forcePathStyle ?? true,
    });
  }

  private resolveBucket(bucketParam: string): string {
    return this.defaultBucket || bucketParam;
  }

  async uploadObject(params: StorageUploadParams): Promise<StorageUploadResult> {
    const log = logger.scoped('S3StorageProvider', 'uploadObject');
    const targetBucket = this.resolveBucket(params.bucket);

    try {
      let buffer: Buffer;
      if (Buffer.isBuffer(params.body)) {
        buffer = params.body;
      } else {
        const chunks: Buffer[] = [];
        for await (const chunk of params.body) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        buffer = Buffer.concat(chunks);
      }

      const checksum = crypto.createHash('sha256').update(buffer).digest('hex');

      log.info(`Uploading object binary to S3/R2 (${buffer.length} bytes)`, {
        bucket: targetBucket,
        key: params.key,
        contentType: params.contentType,
        endpoint: this.config.endpoint,
      });

      await this.client.send(
        new PutObjectCommand({
          Bucket: targetBucket,
          Key: params.key,
          Body: buffer,
          ContentType: params.contentType,
          Metadata: {
            sha256: checksum,
          },
        })
      );

      log.info(`Object binary uploaded successfully`, {
        bucket: targetBucket,
        key: params.key,
        checksum,
        sizeBytes: buffer.length,
      });

      return {
        key: params.key,
        checksum,
        sizeBytes: buffer.length,
      };
    } catch (error: any) {
      log.error(`S3/R2 binary upload failed: ${error.message}`, {
        bucket: targetBucket,
        key: params.key,
        endpoint: this.config.endpoint,
        errorName: error.name,
        errorCode: error.Code || error.code,
        httpStatusCode: error.$metadata?.httpStatusCode,
        $metadata: error.$metadata,
        $fault: error.$fault,
        remediation:
          error.$metadata?.httpStatusCode === 401
            ? 'Check that S3_ACCESS_KEY and S3_SECRET_KEY in .env are valid R2 API token credentials with Object Read & Write permissions.'
            : undefined,
      });

      throw new AppError(`S3 upload failed: ${error.message}`, 500, 'STORAGE_UPLOAD_FAILED', error);
    }
  }

  async downloadObject(params: { bucket: string; key: string }): Promise<StorageDownloadResult> {
    const log = logger.scoped('S3StorageProvider', 'downloadObject');
    const targetBucket = this.resolveBucket(params.bucket);

    try {
      const command = new GetObjectCommand({
        Bucket: targetBucket,
        Key: params.key,
      });

      const response = await this.client.send(command);

      if (!response.Body) {
        log.error(`Object body returned empty from S3/R2`, { bucket: targetBucket, key: params.key });
        throw new NotFoundError(`Object body empty for '${params.key}'`);
      }

      const stream = response.Body as Readable;
      const sizeBytes = response.ContentLength || 0;
      const contentType = response.ContentType || 'application/octet-stream';
      const checksum = response.Metadata?.sha256 || response.ETag?.replace(/"/g, '') || '';

      log.info(`Object retrieved from S3/R2`, {
        bucket: targetBucket,
        key: params.key,
        sizeBytes,
        contentType,
      });

      return {
        stream,
        contentType,
        sizeBytes,
        checksum,
      };
    } catch (error: any) {
      if (error.name === 'NoSuchKey' || error.$metadata?.httpStatusCode === 404) {
        log.warn(`Object key not found in S3/R2 bucket`, { bucket: targetBucket, key: params.key });
        throw new NotFoundError(`Object '${params.key}' not found in storage bucket`);
      }

      log.error(`S3/R2 download failed: ${error.message}`, {
        bucket: targetBucket,
        key: params.key,
        httpStatusCode: error.$metadata?.httpStatusCode,
      });

      throw new AppError(`S3 download failed: ${error.message}`, 500, 'STORAGE_DOWNLOAD_FAILED', error);
    }
  }

  async deleteObject(params: { bucket: string; key: string }): Promise<void> {
    const log = logger.scoped('S3StorageProvider', 'deleteObject');
    const targetBucket = this.resolveBucket(params.bucket);

    try {
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: targetBucket,
          Key: params.key,
        })
      );
      log.info(`Deleted physical object from S3/R2`, { bucket: targetBucket, key: params.key });
    } catch (error: any) {
      log.error(`S3/R2 delete failed: ${error.message}`, {
        bucket: targetBucket,
        key: params.key,
        httpStatusCode: error.$metadata?.httpStatusCode,
      });
      throw new AppError(`S3 delete failed: ${error.message}`, 500, 'STORAGE_DELETE_FAILED', error);
    }
  }

  async getObjectMetadata(params: { bucket: string; key: string }): Promise<StorageMetadataResult> {
    const log = logger.scoped('S3StorageProvider', 'getObjectMetadata');
    const targetBucket = this.resolveBucket(params.bucket);

    try {
      const response = await this.client.send(
        new HeadObjectCommand({
          Bucket: targetBucket,
          Key: params.key,
        })
      );

      return {
        exists: true,
        sizeBytes: response.ContentLength,
        contentType: response.ContentType,
        checksum: response.Metadata?.sha256 || response.ETag?.replace(/"/g, ''),
      };
    } catch (error: any) {
      if (error.name === 'NotFound' || error.$metadata?.httpStatusCode === 404) {
        return { exists: false };
      }
      log.error(`S3/R2 headObject failed: ${error.message}`, {
        bucket: targetBucket,
        key: params.key,
        httpStatusCode: error.$metadata?.httpStatusCode,
      });
      throw new AppError(`S3 headObject failed: ${error.message}`, 500, 'STORAGE_METADATA_FAILED', error);
    }
  }

  async generatePresignedDownloadUrl(params: {
    bucket: string;
    key: string;
    expiresInSeconds?: number;
  }): Promise<string> {
    const targetBucket = this.resolveBucket(params.bucket);
    try {
      const command = new GetObjectCommand({
        Bucket: targetBucket,
        Key: params.key,
      });
      return await getSignedUrl(this.client, command, { expiresIn: params.expiresInSeconds || 900 });
    } catch (error: any) {
      logger.scoped('S3StorageProvider', 'generatePresignedDownloadUrl').error(
        `Failed to generate signed download URL: ${error.message}`,
        error
      );
      throw new AppError(`Failed to generate signed download URL: ${error.message}`, 500, 'PRESIGN_URL_FAILED', error);
    }
  }

  async checkObjectExists(params: { bucket: string; key: string }): Promise<boolean> {
    const meta = await this.getObjectMetadata(params);
    return meta.exists;
  }
}
