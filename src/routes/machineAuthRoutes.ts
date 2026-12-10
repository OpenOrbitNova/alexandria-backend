import { Router, Request, Response, NextFunction } from 'express';
import { credentialService } from '../modules/credentials/credentialService';
import { validateRequest } from '../middleware/validate';
import { logger } from '../utils/logger';
import { z } from 'zod';

const router = Router();

const tokenSchema = z.object({
  clientId: z.string().min(1),
  clientSecret: z.string().min(1),
  grantType: z.literal('client_credentials'),
});

router.post(
  '/token',
  validateRequest({ body: tokenSchema }),
  async (req: Request, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('machineAuthController', 'exchangeToken');
    try {
      routeLog.info('Machine token exchange initiated', { clientId: req.body.clientId });
      const result = await credentialService.exchangeToken({
        clientId: req.body.clientId,
        clientSecret: req.body.clientSecret,
        grantType: req.body.grantType,
      });

      routeLog.info('Machine token exchange succeeded', { clientId: req.body.clientId, expiresIn: result.expiresIn });
      res.status(200).json(result);
    } catch (error) {
      routeLog.error('Machine token exchange failed', error);
      next(error);
    }
  }
);

export default router;

