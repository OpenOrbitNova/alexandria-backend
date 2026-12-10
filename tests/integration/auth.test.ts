import request from 'supertest';
import { createApp } from '../../src/app';
import { setupTestEnvironment, teardownTestEnvironment, clearDatabase } from '../setup';

describe('Authentication & Dual-System Authorization Integration Tests', () => {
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

  it('allows user registration and automatically creates personal workspace', async () => {
    const res = await request(app)
      .post('/v1/dashboard/auth/register')
      .send({
        username: 'johndoe',
        email: 'john@example.com',
        password: 'Password123!',
      });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.accessToken).toBeDefined();
    expect(res.body.data.currentOrganization.role).toBe('Owner');
    expect(res.body.data.currentOrganization.type).toBe('individual');
    expect(res.body.data.user.email).toBe('john@example.com');
  });

  it('rejects duplicate email registration', async () => {
    await request(app).post('/v1/dashboard/auth/register').send({
      username: 'user1',
      email: 'duplicate@example.com',
      password: 'Password123!',
    });

    const res = await request(app).post('/v1/dashboard/auth/register').send({
      username: 'user2',
      email: 'duplicate@example.com',
      password: 'Password123!',
    });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('supports dashboard login, token refresh, and logout', async () => {
    await request(app).post('/v1/dashboard/auth/register').send({
      username: 'alice',
      email: 'alice@example.com',
      password: 'SecurePassword123!',
    });

    // 1. Login
    const loginRes = await request(app).post('/v1/dashboard/auth/login').send({
      login: 'alice@example.com',
      password: 'SecurePassword123!',
    });

    expect(loginRes.status).toBe(200);
    const { accessToken, refreshToken } = loginRes.body.data;
    expect(accessToken).toBeDefined();

    // 2. Refresh
    const refreshRes = await request(app)
      .post('/v1/dashboard/auth/refresh')
      .send({ refreshToken });

    expect(refreshRes.status).toBe(200);
    expect(refreshRes.body.data.accessToken).toBeDefined();

    // 3. Logout
    const logoutRes = await request(app)
      .post('/v1/dashboard/auth/logout')
      .send({ refreshToken });
    expect(logoutRes.status).toBe(200);

    // 4. Old refresh token rejected
    const retryRefresh = await request(app)
      .post('/v1/dashboard/auth/refresh')
      .send({ refreshToken });
    expect(retryRefresh.status).toBe(401);
  });

  it('System Isolation: Dashboard tokens are rejected by programmatic storage APIs', async () => {
    const regRes = await request(app).post('/v1/dashboard/auth/register').send({
      username: 'bob',
      email: 'bob@example.com',
      password: 'Password123!',
    });

    const dashboardToken = regRes.body.data.accessToken;

    // Try calling storage API with dashboard token
    const storageRes = await request(app)
      .get('/v1/buckets')
      .set('Authorization', `Bearer ${dashboardToken}`);

    expect(storageRes.status).toBe(401);
    expect(['INVALID_AUDIENCE', 'INVALID_TOKEN']).toContain(storageRes.body.error.code);
  });

  it('System Isolation: Storage tokens are rejected by dashboard APIs', async () => {
    // 1. Register dashboard user
    const regRes = await request(app).post('/v1/dashboard/auth/register').send({
      username: 'developer',
      email: 'dev@example.com',
      password: 'Password123!',
    });
    const dashboardToken = regRes.body.data.accessToken;

    // 2. Generate M2M API Credential via dashboard
    const credRes = await request(app)
      .post('/v1/dashboard/credentials')
      .set('Authorization', `Bearer ${dashboardToken}`)
      .send({
        name: 'CI/CD Key',
        scopes: ['bucket:read', 'object:read', 'object:upload'],
      });

    expect(credRes.status).toBe(201);
    const { clientId, clientSecret } = credRes.body.data;

    // 3. Exchange for 30m storage token
    const tokenRes = await request(app).post('/v1/auth/token').send({
      clientId,
      clientSecret,
      grantType: 'client_credentials',
    });

    expect(tokenRes.status).toBe(200);
    expect(tokenRes.body.expiresIn).toBe(1800); // 30 minutes!
    const storageToken = tokenRes.body.accessToken;

    // 4. Try calling dashboard API with storage token
    const dashMeRes = await request(app)
      .get('/v1/dashboard/auth/me')
      .set('Authorization', `Bearer ${storageToken}`);

    expect(dashMeRes.status).toBe(401);
    expect(['INVALID_AUDIENCE', 'INVALID_TOKEN']).toContain(dashMeRes.body.error.code);
  });

  it('Instant credential revocation immediately invalidates existing storage tokens', async () => {
    // 1. Setup user & credential
    const reg = await request(app).post('/v1/dashboard/auth/register').send({
      username: 'admin',
      email: 'admin@example.com',
      password: 'Password123!',
    });
    const dashToken = reg.body.data.accessToken;

    const cred = await request(app)
      .post('/v1/dashboard/credentials')
      .set('Authorization', `Bearer ${dashToken}`)
      .send({ name: 'Revocable App', scopes: ['bucket:read'] });

    const credId = cred.body.data.id;
    const { clientId, clientSecret } = cred.body.data;

    // 2. Get storage token
    const tok = await request(app).post('/v1/auth/token').send({
      clientId,
      clientSecret,
      grantType: 'client_credentials',
    });
    const storageToken = tok.body.accessToken;

    // 3. Works before revocation
    const check1 = await request(app)
      .get('/v1/buckets')
      .set('Authorization', `Bearer ${storageToken}`);
    expect(check1.status).toBe(200);

    // 4. Revoke credential
    await request(app)
      .delete(`/v1/dashboard/credentials/${credId}`)
      .set('Authorization', `Bearer ${dashToken}`);

    // 5. Instantly rejected (even though token has not expired!)
    const check2 = await request(app)
      .get('/v1/buckets')
      .set('Authorization', `Bearer ${storageToken}`);
    expect(check2.status).toBe(401);
    expect(['TOKEN_REVOKED', 'CREDENTIAL_REVOKED']).toContain(check2.body.error.code);
  });
});
