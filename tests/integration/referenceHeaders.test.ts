import request from 'supertest';
import crypto from 'crypto';
import { createApp } from '../../src/app';
import { setupTestEnvironment, teardownTestEnvironment } from '../setup';

describe('Mandatory Reference Headers Middleware', () => {
  const app = createApp();

  beforeAll(async () => {
    await setupTestEnvironment();
  });

  afterAll(async () => {
    await teardownTestEnvironment();
  });

  const validUuid = crypto.randomUUID();
  const validTimestamp = '1710532800000';

  it('rejects requests missing urc and unique-reference-code with 400', async () => {
    const res = await request(app)
      .post('/v1/auth/token')
      .set('x-enforce-reference-headers', 'true')
      .send({ clientId: 'test', clientSecret: 'test' });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('MISSING_REFERENCE_HEADERS');
  });

  it('rejects requests where urc and unique-reference-code do not match with 400', async () => {
    const res = await request(app)
      .post('/v1/auth/token')
      .set('urc', validUuid)
      .set('unique-reference-code', crypto.randomUUID())
      .set('clientTimestamp', validTimestamp)
      .send({ clientId: 'test', clientSecret: 'test' });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('REFERENCE_CODE_MISMATCH');
  });

  it('rejects requests where urc is not a valid UUIDv4 with 400', async () => {
    const res = await request(app)
      .post('/v1/auth/token')
      .set('urc', 'not-a-valid-uuid-v4')
      .set('unique-reference-code', 'not-a-valid-uuid-v4')
      .set('clientTimestamp', validTimestamp)
      .send({ clientId: 'test', clientSecret: 'test' });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('INVALID_REFERENCE_CODE_FORMAT');
  });

  it('rejects requests missing clientTimestamp with 400', async () => {
    const res = await request(app)
      .post('/v1/auth/token')
      .set('urc', validUuid)
      .set('unique-reference-code', validUuid)
      .send({ clientId: 'test', clientSecret: 'test' });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('MISSING_CLIENT_TIMESTAMP');
  });

  it('rejects requests with invalid clientTimestamp format with 400', async () => {
    const res = await request(app)
      .post('/v1/auth/token')
      .set('urc', validUuid)
      .set('unique-reference-code', validUuid)
      .set('clientTimestamp', 'invalid-timestamp')
      .send({ clientId: 'test', clientSecret: 'test' });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('INVALID_CLIENT_TIMESTAMP_FORMAT');
  });

  it('accepts requests with matching valid UUIDv4 urc and 13-digit clientTimestamp', async () => {
    const res = await request(app)
      .post('/v1/auth/token')
      .set('urc', validUuid)
      .set('unique-reference-code', validUuid)
      .set('clientTimestamp', validTimestamp)
      .send({ clientId: 'invalid', clientSecret: 'invalid', grantType: 'client_credentials' });

    // It should pass through the reference headers middleware and reach the auth controller (which returns 401 for invalid creds, not 400 for headers)
    expect(res.status).toBe(401);
    expect(res.headers['urc']).toBe(validUuid);
    expect(res.headers['unique-reference-code']).toBe(validUuid);
    expect(res.headers['clienttimestamp']).toBe(validTimestamp);
  });
});
