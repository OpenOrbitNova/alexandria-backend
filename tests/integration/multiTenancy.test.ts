import request from 'supertest';
import { createApp } from '../../src/app';
import { setupTestEnvironment, teardownTestEnvironment, clearDatabase } from '../setup';

describe('Multi-Tenancy Hard Isolation Integration Tests', () => {
  const app = createApp();

  beforeAll(async () => {
    await setupTestEnvironment();
  });

  afterAll(async () => {
    await teardownTestEnvironment();
  });

  afterEach(async () => {
    await clearDatabase();
  });

  it('Strict Tenant Isolation: Org A cannot access, download, or search Org B resources', async () => {
    // 1. Register Org A (Tenant A)
    const orgARes = await request(app).post('/v1/dashboard/auth/register').send({
      username: 'companyA_admin',
      email: 'admin@companya.com',
      password: 'Password123!',
      organizationName: 'Company A Corp',
    });
    const tokenA = orgARes.body.data.accessToken;

    // 2. Register Org B (Tenant B)
    const orgBRes = await request(app).post('/v1/dashboard/auth/register').send({
      username: 'companyB_admin',
      email: 'admin@companyb.com',
      password: 'Password123!',
      organizationName: 'Company B Corp',
    });
    const tokenB = orgBRes.body.data.accessToken;

    // 3. Org A creates a bucket 'confidential-vault'
    const bucketARes = await request(app)
      .post('/v1/dashboard/buckets')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'confidential-vault',
        description: 'Company A Secret Vault',
      });
    expect(bucketARes.status).toBe(201);
    const bucketAId = bucketARes.body.data._id;

    // 4. Org A uploads a secret file
    await request(app)
      .post(`/v1/dashboard/buckets/${bucketAId}/files/upload`)
      .set('Authorization', `Bearer ${tokenA}`)
      .attach('file', Buffer.from('TOP SECRET FINANCIALS'), 'secret.pdf');

    // 5. Org B tries to list Org A's buckets -> Org B should see 0 buckets
    const listB = await request(app)
      .get('/v1/dashboard/buckets')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(listB.status).toBe(200);
    expect(listB.body.data.length).toBe(0);

    // 6. Org B tries to access Org A's bucket by ID -> 404 Not Found
    const getB = await request(app)
      .get(`/v1/dashboard/buckets/${bucketAId}`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(getB.status).toBe(404);

    // 7. Org B tries to download Org A's file directly -> 404 Not Found
    const downloadB = await request(app)
      .get(`/v1/dashboard/buckets/${bucketAId}/files/download?path=secret.pdf`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(downloadB.status).toBe(404);

    // 8. Org B creates an M2M credential and tries to query Org A's bucket -> 404
    const credB = await request(app)
      .post('/v1/dashboard/credentials')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ name: 'App B' });

    const tokB = await request(app).post('/v1/auth/token').send({
      clientId: credB.body.data.clientId,
      clientSecret: credB.body.data.clientSecret,
      grantType: 'client_credentials',
    });

    const m2mAccess = await request(app)
      .get('/v1/confidential-vault/object/secret.pdf')
      .set('Authorization', `Bearer ${tokB.body.accessToken}`);

    expect(m2mAccess.status).toBe(404);
  });

  it('A single user can belong to multiple organizations and switch context', async () => {
    // 1. User registers John Doe
    const userRes = await request(app).post('/v1/dashboard/auth/register').send({
      username: 'johndoe',
      email: 'john@gmail.com',
      password: 'Password123!',
    });
    const johnToken = userRes.body.data.accessToken;
    const personalOrgId = userRes.body.data.currentOrganization.id;

    // 2. John creates a business organization: ABC Finance
    const orgRes = await request(app)
      .post('/v1/dashboard/organizations')
      .set('Authorization', `Bearer ${johnToken}`)
      .send({ name: 'ABC Finance' });

    expect(orgRes.status).toBe(201);
    const abcOrgId = orgRes.body.data._id;

    // 3. User lists their organizations -> sees both Personal and ABC Finance
    const orgsList = await request(app)
      .get('/v1/dashboard/auth/organizations')
      .set('Authorization', `Bearer ${johnToken}`);

    expect(orgsList.status).toBe(200);
    expect(orgsList.body.data.length).toBe(2);

    // 4. John switches context to ABC Finance
    const switchRes = await request(app)
      .post('/v1/dashboard/auth/switch-organization')
      .set('Authorization', `Bearer ${johnToken}`)
      .send({ organizationId: abcOrgId });

    expect(switchRes.status).toBe(200);
    expect(switchRes.body.data.currentOrganization.id).toBe(abcOrgId);
    expect(switchRes.body.data.currentOrganization.name).toBe('ABC Finance');
  });
});

