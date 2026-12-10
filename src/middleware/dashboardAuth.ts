import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { UnauthorizedError, ForbiddenError } from '../utils/errors';
import { User, IUser } from '../models/User';
import { Organization, IOrganization } from '../models/Organization';
import { OrganizationMember, IOrganizationMember } from '../models/OrganizationMember';
import { Role, IRole } from '../models/Role';
import { logger } from '../utils/logger';

export interface DashboardUserPayload {
  sub: string;
  email: string;
  username: string;
  currentOrgId: string;
  aud: string;
}

export interface AuthenticatedDashboardRequest extends Request {
  user?: {
    id: string;
    email: string;
    username: string;
    userDoc: IUser;
  };
  organization?: {
    id: string;
    orgDoc: IOrganization;
    membership: IOrganizationMember;
    role: IRole;
    permissions: string[];
  };
}

export async function authenticateDashboardUser(
  req: AuthenticatedDashboardRequest,
  _res: Response,
  next: NextFunction
): Promise<void> {
  const log = logger.scoped('dashboardAuthMiddleware', 'authenticateDashboardUser');
  try {
    let token: string | undefined;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.split(' ')[1];
    } else if (req.query?.token && typeof req.query.token === 'string') {
      token = req.query.token;
    } else if (req.query?.accessToken && typeof req.query.accessToken === 'string') {
      token = req.query.accessToken;
    }

    if (!token) {
      log.warn('Dashboard auth rejected: Missing or invalid Authorization header or token query parameter');
      throw new UnauthorizedError('Missing or invalid Authorization header');
    }

    let payload: DashboardUserPayload;

    try {
      payload = jwt.verify(token, env.JWT_DASHBOARD_SECRET) as DashboardUserPayload;
    } catch (err: any) {
      if (err.name === 'TokenExpiredError') {
        log.warn('Dashboard auth rejected: Token expired');
        throw new UnauthorizedError('Dashboard token expired', 'TOKEN_EXPIRED');
      }
      log.warn('Dashboard auth rejected: Invalid token signature', err);
      throw new UnauthorizedError('Invalid dashboard token', 'INVALID_TOKEN');
    }

    if (payload.aud !== 'alexandria-dashboard') {
      log.warn('Dashboard auth rejected: Invalid token audience', { aud: payload.aud });
      throw new UnauthorizedError('Invalid token audience for dashboard API', 'INVALID_AUDIENCE');
    }

    const user = await User.findById(payload.sub);
    if (!user) {
      log.warn('Dashboard auth rejected: User not found', { userId: payload.sub });
      throw new UnauthorizedError('User not found');
    }

    if (user.status !== 'active') {
      log.warn('Dashboard auth rejected: User account suspended', { userId: user._id.toString() });
      throw new ForbiddenError('User account is suspended');
    }

    // Verify organization and membership
    const org = await Organization.findById(payload.currentOrgId);
    if (!org) {
      log.warn('Dashboard auth rejected: Assigned organization not found', { orgId: payload.currentOrgId });
      throw new UnauthorizedError('Assigned organization not found');
    }

    if (org.status !== 'active') {
      log.warn('Dashboard auth rejected: Organization suspended', { orgId: org._id.toString() });
      throw new ForbiddenError('Organization is suspended or disabled');
    }

    const membership = await OrganizationMember.findOne({
      organizationId: org._id,
      userId: user._id,
      status: 'active',
    });

    if (!membership) {
      log.warn('Dashboard auth rejected: User is not active member', { userId: user._id.toString(), orgId: org._id.toString() });
      throw new ForbiddenError('User is not an active member of this organization');
    }

    const role = await Role.findById(membership.roleId);
    if (!role) {
      log.warn('Dashboard auth rejected: Role not found', { roleId: membership.roleId });
      throw new ForbiddenError('User assigned role not found');
    }

    req.user = {
      id: user._id.toString(),
      email: user.email,
      username: user.username,
      userDoc: user,
    };

    req.organization = {
      id: org._id.toString(),
      orgDoc: org,
      membership,
      role,
      permissions: role.permissions,
    };

    log.debug('Dashboard user successfully authenticated', { userId: user._id.toString(), orgId: org._id.toString(), role: role.name });
    next();
  } catch (error) {
    next(error);
  }
}

