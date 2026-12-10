import request from 'supertest';
import { createApp } from '../../src/app';
import { setupTestEnvironment, teardownTestEnvironment, clearDatabase } from '../setup';

describe('Storage & Object Versioning Integration Tests', () => {
  const app = createApp();
  let m2mToken: string;
  let dashboardToken: string;

  beforeAll(async () => {
    await setupTestEnvironment();
  });

  afterAll(async () => {
    await teardownTestEnvironment();
  });

  beforeEach(async () => {
    await clearDatabase();

    // Setup base user & M2M credential
    const regRes = await request(app).post('/v1/dashboard/auth/register').send({
      username: 'storage_tester',
      email: 'storage@example.com',
      password: 'Password123!',
      organizationName: 'Storage Corp',
    });
    dashboardToken = regRes.body.data.accessToken;

    const credRes = await request(app)
      .post('/v1/dashboard/credentials')
      .set('Authorization', `Bearer ${dashboardToken}`)
      .send({
        name: 'Full Storage Key',
        scopes: [
          'bucket:create',
          'bucket:read',
          'bucket:update',
          'bucket:delete',
          'object:upload',
          'object:read',
          'object:download',
          'object:delete',
          'metadata:read',
          'metadata:update',
          'version:read',
          'version:download',
          'search:read',
        ],
      });

    const tokRes = await request(app).post('/v1/auth/token').send({
      clientId: credRes.body.data.clientId,
      clientSecret: credRes.body.data.clientSecret,
      grantType: 'client_credentials',
    });
    m2mToken = tokRes.body.accessToken;
  });

  it('Scenario E: Non-versioned bucket overwrites safely and allows deletion', async () => {
    // 1. Create non-versioned bucket
    await request(app)
      .post('/v1/buckets')
      .set('Authorization', `Bearer ${m2mToken}`)
      .send({
        name: 'temporary-files',
        versioning: false,
      });

    // 2. Upload file to nested path: 'reports/daily.txt'
    const upload1 = await request(app)
      .put('/v1/temporary-files/object/reports/daily.txt')
      .set('Authorization', `Bearer ${m2mToken}`)
      .attach('file', Buffer.from('Daily Report Day 1'), 'daily.txt');

    expect(upload1.status).toBe(201);
    expect(upload1.body.data.isVersioned).toBe(false);

    // 3. Upload again to same path with new content
    const upload2 = await request(app)
      .put('/v1/temporary-files/object/reports/daily.txt')
      .set('Authorization', `Bearer ${m2mToken}`)
      .attach('file', Buffer.from('Daily Report Day 2 Updated'), 'daily.txt');

    expect(upload2.status).toBe(201);

    // 4. Download returns Day 2 content
    const getRes = await request(app)
      .get('/v1/temporary-files/object/reports/daily.txt')
      .set('Authorization', `Bearer ${m2mToken}`);

    expect(getRes.status).toBe(200);
    expect(getRes.text).toBe('Daily Report Day 2 Updated');

    // 5. Deletion succeeds on non-versioned bucket
    const delRes = await request(app)
      .delete('/v1/temporary-files/object/reports/daily.txt')
      .set('Authorization', `Bearer ${m2mToken}`);

    expect(delRes.status).toBe(204);

    // 6. Object is gone
    const checkGone = await request(app)
      .get('/v1/temporary-files/object/reports/daily.txt')
      .set('Authorization', `Bearer ${m2mToken}`);

    expect(checkGone.status).toBe(404);
  });

  it('Scenario D: Version-enabled bucket creates immutable versions, downloads historical, and rejects deletion', async () => {
    // 1. Create bucket with versioning enabled
    await request(app)
      .post('/v1/buckets')
      .set('Authorization', `Bearer ${m2mToken}`)
      .send({
        name: 'loan-documents',
        versioning: true,
      });

    const nestedPath = 'applications/2026/loan-123.pdf';

    // 2. First upload creates Version 1
    const upload1 = await request(app)
      .put(`/v1/loan-documents/object/${nestedPath}`)
      .set('Authorization', `Bearer ${m2mToken}`)
      .field('metadata', JSON.stringify({ customerId: 'CUST-001', status: 'draft' }))
      .attach('file', Buffer.from('PDF Content Version 1'), 'loan-123.pdf');

    expect(upload1.status).toBe(201);
    expect(upload1.body.data.versionNumber).toBe(1);
    const ver1Id = upload1.body.data.versionId;

    // 3. Second upload to identical path creates Version 2
    const upload2 = await request(app)
      .put(`/v1/loan-documents/object/${nestedPath}`)
      .set('Authorization', `Bearer ${m2mToken}`)
      .field('metadata', JSON.stringify({ customerId: 'CUST-001', status: 'approved' }))
      .attach('file', Buffer.from('PDF Content Version 2 Final'), 'loan-123.pdf');

    expect(upload2.status).toBe(201);
    expect(upload2.body.data.versionNumber).toBe(2);
    const ver2Id = upload2.body.data.versionId;

    // 4. GET returns latest Version 2 by default
    const getLatest = await request(app)
      .get(`/v1/loan-documents/object/${nestedPath}`)
      .set('Authorization', `Bearer ${m2mToken}`);

    expect(getLatest.status).toBe(200);
    expect(getLatest.body.toString('utf8')).toBe('PDF Content Version 2 Final');

    // 5. GET versions endpoint returns history ordered descending
    const versionsRes = await request(app)
      .get(`/v1/loan-documents/object/${nestedPath}/versions`)
      .set('Authorization', `Bearer ${m2mToken}`);

    expect(versionsRes.status).toBe(200);
    expect(versionsRes.body.data.versionCount).toBe(2);
    expect(versionsRes.body.data.versions.length).toBe(2);
    expect(versionsRes.body.data.versions[0].versionNumber).toBe(2);
    expect(versionsRes.body.data.versions[0].isLatest).toBe(true);
    expect(versionsRes.body.data.versions[0].metadata.status).toBe('approved');
    expect(versionsRes.body.data.versions[1].versionNumber).toBe(1);
    expect(versionsRes.body.data.versions[1].isLatest).toBe(false);
    expect(versionsRes.body.data.versions[1].metadata.status).toBe('draft');

    // 6. Explicit historical download of Version 1 works
    const getV1 = await request(app)
      .get(`/v1/loan-documents/object/${nestedPath}/versions/${ver1Id}`)
      .set('Authorization', `Bearer ${m2mToken}`);

    expect(getV1.status).toBe(200);
    expect(getV1.body.toString('utf8')).toBe('PDF Content Version 1');

    // 7. CRITICAL RULE: Object deletion MUST BE REJECTED with 409 Conflict
    const delAttempt = await request(app)
      .delete(`/v1/loan-documents/object/${nestedPath}`)
      .set('Authorization', `Bearer ${m2mToken}`);

    expect(delAttempt.status).toBe(409);
    expect(delAttempt.body.error.code).toBe('OBJECT_DELETION_NOT_ALLOWED');
    expect(delAttempt.body.error.message).toContain('Object deletion is disabled for buckets with versioning enabled');

    // 8. Bucket deletion also prohibited while containing versioned objects
    const delBucket = await request(app)
      .delete('/v1/buckets/loan-documents')
      .set('Authorization', `Bearer ${m2mToken}`);

    expect(delBucket.status).toBe(409);
  });
});
