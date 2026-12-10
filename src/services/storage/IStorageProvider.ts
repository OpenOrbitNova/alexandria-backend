import { Readable } from 'stream';

export interface StorageUploadParams {
  bucket: string;
  key: string;
  body: Buffer | Readable;
  contentType: string;
  sizeBytes: number;
  checksum?: string;
}

export interface StorageUploadResult {
  key: string;
  checksum: string;
  sizeBytes: number;
}

export interface StorageDownloadResult {
  stream: Readable;
  contentType: string;
  sizeBytes: number;
  checksum: string;
}

export interface StorageMetadataResult {
  exists: boolean;
  sizeBytes?: number;
  contentType?: string;
  checksum?: string;
}

export interface IStorageProvider {
  uploadObject(params: StorageUploadParams): Promise<StorageUploadResult>;
  downloadObject(params: { bucket: string; key: string }): Promise<StorageDownloadResult>;
  deleteObject(params: { bucket: string; key: string }): Promise<void>;
  getObjectMetadata(params: { bucket: string; key: string }): Promise<StorageMetadataResult>;
  generatePresignedDownloadUrl(params: { bucket: string; key: string; expiresInSeconds?: number }): Promise<string>;
  checkObjectExists(params: { bucket: string; key: string }): Promise<boolean>;
}

