import { Router, Response, NextFunction } from 'express';
import { authenticateDashboardUser, AuthenticatedDashboardRequest } from '../middleware/dashboardAuth';
import { requireOrgPermission } from '../middleware/authorization';
import { credentialService } from '../modules/credentials/credentialService';
import { validateRequest } from '../middleware/validate';
import { logger } from '../utils/logger';
import { z } from 'zod';

const router = Router();
router.use(authenticateDashboardUser);

const createCredSchema = z.object({
  name: z.string().min(2).max(50),
  allowedBuckets: z.array(z.string()).optional(),
  scopes: z.array(z.string()).optional(),
  expiresInDays: z.number().int().positive().optional(),
});

// List credentials
router.get(
  '/credentials',
  requireOrgPermission('credential:read'),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('dashboardCredentialController', 'listCredentials');
    try {
      routeLog.info('Listing API credentials for workspace', { orgId: req.organization!.id, userId: req.user!.id });
      const credentials = await credentialService.listCredentials(req.organization!.id);
      routeLog.info('API credentials retrieved count', { count: credentials.length });
      res.status(200).json({ success: true, data: credentials });
    } catch (error) {
      routeLog.error('Failed to list credentials', error);
      next(error);
    }
  }
);

// Create credential (Returns plaintext secret ONLY ONCE!)
router.post(
  '/credentials',
  requireOrgPermission('credential:create'),
  validateRequest({ body: createCredSchema }),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('dashboardCredentialController', 'createCredential');
    try {
      routeLog.info('Creating API credential', { orgId: req.organization!.id, name: req.body.name });
      const result = await credentialService.createCredential({
        organizationId: req.organization!.id,
        userId: req.user!.id,
        name: req.body.name,
        allowedBuckets: req.body.allowedBuckets,
        scopes: req.body.scopes,
        expiresInDays: req.body.expiresInDays,
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      });

      routeLog.info('API credential created successfully', { credentialId: result.id, clientId: result.clientId });
      res.status(201).json({
        success: true,
        data: result,
      });
    } catch (error) {
      routeLog.error('Failed to create API credential', error);
      next(error);
    }
  }
);

// Revoke credential
router.delete(
  '/credentials/:credentialId',
  requireOrgPermission('credential:revoke'),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('dashboardCredentialController', 'revokeCredential');
    try {
      routeLog.info('Revoking API credential', { orgId: req.organization!.id, credentialId: req.params.credentialId });
      await credentialService.revokeCredential(req.organization!.id, req.params.credentialId, req.user!.id);
      routeLog.info('API credential successfully revoked', { credentialId: req.params.credentialId });
      res.status(200).json({ success: true, message: 'Credential revoked successfully' });
    } catch (error) {
      routeLog.error('Failed to revoke API credential', error);
      next(error);
    }
  }
);

export default router;

