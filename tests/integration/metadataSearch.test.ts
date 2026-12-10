import request from 'supertest';
import { createApp } from '../../src/app';
import { setupTestEnvironment, teardownTestEnvironment, clearDatabase } from '../setup';

describe('Metadata Schema & Search Engine Integration Tests', () => {
  const app = createApp();
  let m2mToken: string;

  beforeAll(async () => {
    await setupTestEnvironment();
  });

  afterAll(async () => {
    await teardownTestEnvironment();
  });

  beforeEach(async () => {
    await clearDatabase();

    const regRes = await request(app).post('/v1/dashboard/auth/register').send({
      username: 'search_tester',
      email: 'search@example.com',
      password: 'Password123!',
      organizationName: 'Finance Co',
    });
    const dashboardToken = regRes.body.data.accessToken;

    const credRes = await request(app)
      .post('/v1/dashboard/credentials')
      .set('Authorization', `Bearer ${dashboardToken}`)
      .send({
        name: 'Search App Key',
        scopes: ['bucket:create', 'bucket:read', 'object:upload', 'object:read', 'search:read'],
      });

    const tokRes = await request(app).post('/v1/auth/token').send({
      clientId: credRes.body.data.clientId,
      clientSecret: credRes.body.data.clientSecret,
      grantType: 'client_credentials',
    });
    m2mToken = tokRes.body.accessToken;
  });

  it('Scenario F: Metadata validation and advanced multi-condition search', async () => {
    // 1. Create bucket with schema definition
    await request(app)
      .post('/v1/buckets')
      .set('Authorization', `Bearer ${m2mToken}`)
      .send({
        name: 'loans',
        metadataSchema: [
          { name: 'customerId', type: 'string', required: true, filterable: true },
          { name: 'loanAmount', type: 'number', filterable: true },
          { name: 'status', type: 'string', filterable: true },
          { name: 'applicationDate', type: 'date', filterable: true },
        ],
      });

    // 2. Upload sample files with valid metadata
    const up1 = await request(app)
      .put('/v1/loans/object/loan-1.pdf')
      .set('Authorization', `Bearer ${m2mToken}`)
      .field(
        'metadata',
        JSON.stringify({
          customerId: 'CUST-100',
          loanAmount: 450000,
          status: 'pending',
          applicationDate: '2026-01-15T00:00:00.000Z',
        })
      )
      .attach('file', Buffer.from('Loan 1 Content'), 'loan-1.pdf');

    expect(up1.status).toBe(201);

    await request(app)
      .put('/v1/loans/object/loan-2.pdf')
      .set('Authorization', `Bearer ${m2mToken}`)
      .field(
        'metadata',
        JSON.stringify({
          customerId: 'CUST-200',
          loanAmount: 150000,
          status: 'approved',
          applicationDate: '2026-01-20T00:00:00.000Z',
        })
      )
      .attach('file', Buffer.from('Loan 2 Content'), 'loan-2.pdf');

    await request(app)
      .put('/v1/loans/object/loan-3.pdf')
      .set('Authorization', `Bearer ${m2mToken}`)
      .field(
        'metadata',
        JSON.stringify({
          customerId: 'CUST-100',
          loanAmount: 850000,
          status: 'approved',
          applicationDate: '2026-02-01T00:00:00.000Z',
        })
      )
      .attach('file', Buffer.from('Loan 3 Content'), 'loan-3.pdf');

    // 3. Simple query search: GET /v1/loans/search?customerId=CUST-100
    const simpleRes = await request(app)
      .get('/v1/loans/search?customerId=CUST-100')
      .set('Authorization', `Bearer ${m2mToken}`);

    expect(simpleRes.status).toBe(200);
    expect(simpleRes.body.data.total).toBe(2);

    // 4. Advanced search: customerId == 'CUST-100' AND loanAmount > 500000
    const advRes = await request(app)
      .post('/v1/loans/search/advanced')
      .set('Authorization', `Bearer ${m2mToken}`)
      .send({
        filters: [
          { field: 'customerId', operator: 'equals', value: 'CUST-100' },
          { field: 'loanAmount', operator: 'greaterThan', value: 500000 },
        ],
        logicalOperator: 'AND',
      });

    expect(advRes.status).toBe(200);
    expect(advRes.body.data.total).toBe(1);
    expect(advRes.body.data.results[0].name).toBe('loan-3.pdf');

    // 5. Advanced search: between numbers
    const betweenRes = await request(app)
      .post('/v1/loans/search/advanced')
      .set('Authorization', `Bearer ${m2mToken}`)
      .send({
        filters: [{ field: 'loanAmount', operator: 'between', value: [100000, 400000] }],
      });

    expect(betweenRes.status).toBe(200);
    expect(betweenRes.body.data.total).toBe(1);
    expect(betweenRes.body.data.results[0].name).toBe('loan-2.pdf');

    // 6. Security & Validation: Rejection of undeclared metadata fields
    const invalidFieldSearch = await request(app)
      .post('/v1/loans/search/advanced')
      .set('Authorization', `Bearer ${m2mToken}`)
      .send({
        filters: [{ field: 'injectedField', operator: 'equals', value: 'exploit' }],
      });

    expect(invalidFieldSearch.status).toBe(400);
  });
});
