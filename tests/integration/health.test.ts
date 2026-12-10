import request from 'supertest';
import { createApp } from '../../src/app';

describe('Health Check Endpoints', () => {
  const app = createApp();

  it('GET /health returns 200 with platform information', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('healthy');
    expect(res.body.platform).toBe('Alexandria');
    expect(res.body.version).toBe('1.0.0');
  });

  it('GET /v1/health returns 200 with storage engine information', async () => {
    const res = await request(app).get('/v1/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('healthy');
    expect(res.body.platform).toBe('Alexandria Storage Engine');
  });
});

