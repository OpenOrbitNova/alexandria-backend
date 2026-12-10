import express, { Express, Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import cookieParser from 'cookie-parser';
import { env } from './config/env';
import { errorHandler } from './middleware/errorHandler';
import { referenceHeadersMiddleware } from './middleware/referenceHeaders';

// Route imports
import dashboardAuthRoutes from './routes/dashboardAuthRoutes';
import dashboardOrgRoutes from './routes/dashboardOrgRoutes';
import dashboardBucketRoutes from './routes/dashboardBucketRoutes';
import dashboardCredentialRoutes from './routes/dashboardCredentialRoutes';
import dashboardAuditRoutes from './routes/dashboardAuditRoutes';
import dashboardFileRoutes from './routes/dashboardFileRoutes';
import machineAuthRoutes from './routes/machineAuthRoutes';
import storageBucketRoutes from './routes/storageBucketRoutes';
import storageObjectRoutes from './routes/storageObjectRoutes';

export function createApp(): Express {
  const app = express();

  // Security headers
  app.use(helmet());

  // Cross-Origin Resource Sharing
  app.use(
    cors({
      origin: env.FRONTEND_URL,
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'],
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'X-Requested-With',
        'x-alexandria-version-id',
        'urc',
        'unique-reference-code',
        'clientTimestamp',
        'client-timestamp',
      ],
      exposedHeaders: [
        'ETag',
        'Content-Length',
        'Content-Disposition',
        'x-alexandria-version-id',
        'urc',
        'unique-reference-code',
        'clientTimestamp',
      ],
    })
  );

  // Request logger
  if (env.NODE_ENV !== 'test') {
    app.use(morgan('dev'));
  }

  // Parsers
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));
  app.use(cookieParser(env.COOKIE_SECRET));

  // System Health Checks
  app.get('/health', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'healthy',
      platform: 'Alexandria',
      version: '1.0.0',
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/v1/health', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'healthy',
      platform: 'Alexandria Storage Engine',
      version: '1.0.0',
      timestamp: new Date().toISOString(),
    });
  });

  // Mandatory Reference Code & Client Timestamp Header Validation
  app.use(referenceHeadersMiddleware);

  // Dashboard API Routes
  app.use('/v1/dashboard/auth', dashboardAuthRoutes);
  app.use('/v1/dashboard', dashboardOrgRoutes);
  app.use('/v1/dashboard', dashboardBucketRoutes);
  app.use('/v1/dashboard', dashboardCredentialRoutes);
  app.use('/v1/dashboard', dashboardAuditRoutes);
  app.use('/v1/dashboard', dashboardFileRoutes);

  // Machine-to-Machine Storage API Routes
  app.use('/v1/auth', machineAuthRoutes);
  app.use('/v1', storageBucketRoutes);
  app.use('/v1', storageObjectRoutes);

  // Central Error Handler
  app.use(errorHandler);

  return app;
}
