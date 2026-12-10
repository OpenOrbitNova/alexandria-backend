import path from 'path';
import fs from 'fs';
import { LocalStorageProvider } from '../../src/services/storage/LocalStorageProvider';

describe('LocalStorageProvider Unit Tests', () => {
  const testDir = path.resolve(__dirname, '../../test_storage');
  let provider: LocalStorageProvider;

  beforeAll(() => {
    provider = new LocalStorageProvider(testDir);
  });

  afterAll(async () => {
    if (fs.existsSync(testDir)) {
      await fs.promises.rm(testDir, { recursive: true, force: true });
    }
  });

  it('uploads, verifies metadata, downloads and deletes an object', async () => {
    const bucket = 'test-bucket';
    const key = 'docs/2026/test.txt';
    const content = Buffer.from('Hello Alexandria Storage');

    // 1. Upload
    const uploadRes = await provider.uploadObject({
      bucket,
      key,
      body: content,
      contentType: 'text/plain',
      sizeBytes: content.length,
    });

    expect(uploadRes.key).toBe(key);
    expect(uploadRes.sizeBytes).toBe(content.length);
    expect(uploadRes.checksum).toBeDefined();

    // 2. Check metadata
    const meta = await provider.getObjectMetadata({ bucket, key });
    expect(meta.exists).toBe(true);
    expect(meta.sizeBytes).toBe(content.length);
    expect(meta.contentType).toBe('text/plain');

    // 3. Download
    const download = await provider.downloadObject({ bucket, key });
    const chunks: Buffer[] = [];
    for await (const chunk of download.stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const downloadedBody = Buffer.concat(chunks).toString('utf8');
    expect(downloadedBody).toBe('Hello Alexandria Storage');

    // 4. Delete
    await provider.deleteObject({ bucket, key });
    const afterDelete = await provider.getObjectMetadata({ bucket, key });
    expect(afterDelete.exists).toBe(false);
  });

  it('prevents path traversal attacks', async () => {
    const bucket = 'test-bucket';
    const maliciousKey = '../../evil.txt';
    await expect(
      provider.uploadObject({
        bucket,
        key: maliciousKey,
        body: Buffer.from('malicious'),
        contentType: 'text/plain',
        sizeBytes: 9,
      })
    ).rejects.toThrow('Path traversal detected');
  });
});

