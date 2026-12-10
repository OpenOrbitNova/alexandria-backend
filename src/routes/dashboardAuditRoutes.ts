import { Router, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import { authenticateDashboardUser, AuthenticatedDashboardRequest } from '../middleware/dashboardAuth';
import { requireOrgPermission } from '../middleware/authorization';
import { AuditLog } from '../models/AuditLog';
import { logger } from '../utils/logger';

const router = Router();
router.use(authenticateDashboardUser);

router.get(
  '/audit',
  requireOrgPermission('audit:read'),
  async (req: AuthenticatedDashboardRequest, res: Response, next: NextFunction) => {
    const routeLog = logger.scoped('dashboardAuditController', 'listAuditLogs');
    try {
      const orgId = new mongoose.Types.ObjectId(req.organization!.id);
      const page = Math.max(1, Number(req.query.page) || 1);
      const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
      const skip = (page - 1) * limit;

      routeLog.info('Querying audit log entries', { orgId: req.organization!.id, page, limit });
      const query: any = { organizationId: orgId };
      if (req.query.actorType) query.actorType = req.query.actorType;
      if (req.query.action) query.action = req.query.action;
      if (req.query.resourceType) query.resourceType = req.query.resourceType;

      const [total, logs] = await Promise.all([
        AuditLog.countDocuments(query),
        AuditLog.find(query).sort({ createdAt: -1 }).skip(skip).limit(limit),
      ]);

      routeLog.info('Audit log entries retrieved', { total, returned: logs.length });
      res.status(200).json({
        success: true,
        data: {
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit) || 1,
          logs,
        },
      });
    } catch (error) {
      routeLog.error('Failed to list audit logs', error);
      next(error);
    }
  }
);

export default router;

