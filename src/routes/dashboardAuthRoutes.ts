import { Router, Request, Response, NextFunction } from 'express';
import { authService } from '../modules/authentication/authService';
import { authenticateDashboardUser, AuthenticatedDashboardRequest } from '../middleware/dashboardAuth';
import { validateRequest } from '../middleware/validate';
import { logger } from '../utils/logger';
import { z } from 'zod';

const router = Router();

const registerSchema = z.object({
  username: z.string().min(3).max(30),
  email: z.string().email(),
  password: z.string().min(8),
  organizationName: z.string().optional(),
});

const loginSchema = z.object({
  login: z.string().min(1),
  password: z.string().min(1),
});

const switchOrgSchema = z.object({
  organizationId: z.string().min(1),
});

router.post(
  '/register',
  validateRequest({ body: registerSchema }),
  async (req: Request, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('dashboardAuthController', 'register');
    try {
      routeLog.info('Dashboard registration initiated', { email: req.body.email, username: req.body.username });
      const result = await authService.register({
        ...req.body,
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      });

      res.cookie('refreshToken', result.refreshToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict',
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });

      routeLog.info('Dashboard registration succeeded', { userId: result.user.id, orgId: result.currentOrganization.id });
      res.status(201).json({
        success: true,
        data: result,
      });
    } catch (error) {
      routeLog.error('Dashboard registration failed', error);
      next(error);
    }
  }
);

router.post(
  '/login',
  validateRequest({ body: loginSchema }),
  async (req: Request, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('dashboardAuthController', 'login');
    try {
      routeLog.info('Dashboard login initiated', { login: req.body.login });
      const result = await authService.login({
        ...req.body,
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
      });

      res.cookie('refreshToken', result.refreshToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict',
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });

      routeLog.info('Dashboard login succeeded', { userId: result.user.id, orgId: result.currentOrganization.id });
      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      routeLog.error('Dashboard login failed', error);
      next(error);
    }
  }
);

router.post('/logout', async (req: Request, res: Response, next: NextFunction) => {
  const routeLog = logger.scoped('dashboardAuthController', 'logout');
  try {
    const rawToken = req.cookies?.refreshToken || req.body?.refreshToken;
    if (rawToken) {
      await authService.logout(rawToken);
    }
    res.clearCookie('refreshToken');
    routeLog.info('Dashboard logout completed');
    res.status(200).json({ success: true, message: 'Logged out successfully' });
  } catch (error) {
    routeLog.error('Dashboard logout error', error);
    next(error);
  }
});

router.post('/refresh', async (req: Request, res: Response, next: NextFunction) => {
  const routeLog = logger.scoped('dashboardAuthController', 'refresh');
  try {
    const rawToken = req.cookies?.refreshToken || req.body?.refreshToken;
    if (!rawToken) {
      routeLog.warn('Refresh rejected: no refresh token provided');
      res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Refresh token required' } });
      return;
    }

    const result = await authService.refresh(rawToken);

    res.cookie('refreshToken', result.refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'strict',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    routeLog.info('Dashboard token refresh succeeded');
    res.status(200).json({
      success: true,
      data: {
        accessToken: result.accessToken,
        expiresIn: result.expiresIn,
      },
    });
  } catch (error) {
    routeLog.error('Dashboard token refresh failed', error);
    next(error);
  }
});

router.get(
  '/me',
  authenticateDashboardUser,
  async (req: AuthenticatedDashboardRequest, res: Response) => {
    const routeLog = logger.scoped('dashboardAuthController', 'me');
    routeLog.info('Fetching current user profile and active workspace', { userId: req.user?.id, orgId: req.organization?.id });
    res.status(200).json({
      success: true,
      data: {
        user: req.user?.userDoc.toSafeJSON(),
        activeOrganization: {
          id: req.organization?.id,
          name: req.organization?.orgDoc.name,
          slug: req.organization?.orgDoc.slug,
          type: req.organization?.orgDoc.type,
          role: req.organization?.role.name,
          permissions: req.organization?.permissions,
        },
      },
    });
  }
);

router.get(
  '/organizations',
  authenticateDashboardUser,
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('dashboardAuthController', 'organizations');
    try {
      routeLog.info('Fetching user organizations list', { userId: req.user?.id });
      const orgs = await authService.getUserOrganizations(req.user!.id);
      res.status(200).json({
        success: true,
        data: orgs,
      });
    } catch (error) {
      routeLog.error('Failed to fetch user organizations', error);
      next(error);
    }
  }
);

router.post(
  '/switch-organization',
  authenticateDashboardUser,
  validateRequest({ body: switchOrgSchema }),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('dashboardAuthController', 'switchOrganization');
    try {
      routeLog.info('Switching active organization', { userId: req.user?.id, targetOrgId: req.body.organizationId });
      const result = await authService.switchOrganization(req.user!.id, req.body.organizationId);

      res.cookie('refreshToken', result.refreshToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict',
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });

      routeLog.info('Switched active organization successfully', { userId: req.user?.id, activeOrgId: result.currentOrganization.id });
      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (error) {
      routeLog.error('Failed to switch organization', error);
      next(error);
    }
  }
);

export default router;

