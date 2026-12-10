import { IStorageProvider } from './IStorageProvider';
import { LocalStorageProvider } from './LocalStorageProvider';
import { S3StorageProvider } from './S3StorageProvider';
import { env } from '../../config/env';

let storageInstance: IStorageProvider | null = null;

export function getStorageProvider(): IStorageProvider {
  if (!storageInstance) {
    if (env.STORAGE_PROVIDER === 's3') {
      storageInstance = new S3StorageProvider({
        endpoint: env.S3_ENDPOINT,
        region: env.S3_REGION,
        accessKeyId: env.S3_ACCESS_KEY,
        secretAccessKey: env.S3_SECRET_KEY,
        forcePathStyle: env.S3_FORCE_PATH_STYLE,
        defaultBucket: env.S3_BUCKET_NAME,
      });
    } else {
      storageInstance = new LocalStorageProvider(env.LOCAL_STORAGE_PATH);
    }
  }
  return storageInstance;
}

export function setStorageProvider(customProvider: IStorageProvider): void {
  storageInstance = customProvider;
}

export * from './IStorageProvider';
export * from './LocalStorageProvider';
export * from './S3StorageProvider';

