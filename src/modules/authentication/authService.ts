import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { User, IUser } from '../../models/User';
import { Organization, IOrganization } from '../../models/Organization';
import { OrganizationMember, IOrganizationMember } from '../../models/OrganizationMember';
import { Role, ensureSystemRoles } from '../../models/Role';
import { RefreshToken } from '../../models/RefreshToken';
import { createAuditRecord } from '../../models/AuditLog';
import { env } from '../../config/env';
import { logger } from '../../utils/logger';
import {
  ConflictError,
  UnauthorizedError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from '../../utils/errors';

export interface RegisterDTO {
  username: string;
  email: string;
  password: string;
  organizationName?: string;
  ipAddress?: string;
  userAgent?: string;
}

export interface LoginDTO {
  login: string;
  password: string;
  ipAddress?: string;
  userAgent?: string;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: Record<string, any>;
  currentOrganization: {
    id: string;
    name: string;
    slug: string;
    type: string;
    role: string;
  };
}

export class AuthService {
  private hashToken(rawToken: string): string {
    return crypto.createHash('sha256').update(rawToken).digest('hex');
  }

  private generateAccessToken(user: IUser, orgId: string): string {
    return jwt.sign(
      {
        sub: user._id.toString(),
        email: user.email,
        username: user.username,
        currentOrgId: orgId,
      },
      env.JWT_DASHBOARD_SECRET,
      {
        expiresIn: env.DASHBOARD_ACCESS_TOKEN_TTL,
        audience: 'alexandria-dashboard',
      }
    );
  }

  private async generateRefreshToken(userId: mongoose.Types.ObjectId, orgId: mongoose.Types.ObjectId): Promise<string> {
    const rawToken = crypto.randomBytes(40).toString('hex');
    const tokenHash = this.hashToken(rawToken);
    const expiresAt = new Date(Date.now() + env.DASHBOARD_REFRESH_TOKEN_TTL * 1000);

    await RefreshToken.create({
      userId,
      tokenHash,
      organizationId: orgId,
      expiresAt,
    });

    return rawToken;
  }

  async register(dto: RegisterDTO): Promise<AuthTokens> {
    const log = logger.scoped('authService', 'register');
    log.info('Registering new user', { email: dto.email, username: dto.username });
    const normalizedEmail = dto.email.trim().toLowerCase();
    const normalizedUsername = dto.username.trim().toLowerCase();

    // Check unique constraints
    const existing = await User.findOne({
      $or: [{ normalizedEmail }, { normalizedUsername }],
    });

    if (existing) {
      if (existing.normalizedEmail === normalizedEmail) {
        log.warn('Registration failed: email already taken', { email: dto.email });
        throw new ConflictError('An account with this email already exists', 'EMAIL_TAKEN');
      }
      log.warn('Registration failed: username already taken', { username: dto.username });
      throw new ConflictError('This username is already taken', 'USERNAME_TAKEN');
    }

    const roles = await ensureSystemRoles();
    const ownerRole = roles['Owner'];

    const passwordHash = await bcrypt.hash(dto.password, 12);

    const user = await User.create({
      username: dto.username.trim(),
      normalizedUsername,
      email: dto.email.trim(),
      normalizedEmail,
      passwordHash,
      status: 'active',
      emailVerified: true,
      lastLoginAt: new Date(),
    });

    // Create workspace/organization
    const isBusiness = !!dto.organizationName;
    const orgName = dto.organizationName?.trim() || `${dto.username.trim()}'s Workspace`;
    const baseSlug = (dto.organizationName || `workspace-${normalizedUsername}`)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    const slug = `${baseSlug}-${crypto.randomBytes(3).toString('hex')}`;

    const organization = await Organization.create({
      name: orgName,
      slug,
      type: isBusiness ? 'business' : 'individual',
      status: 'active',
      contactEmail: normalizedEmail,
      ownerUserId: user._id,
      settings: {
        maxBuckets: 50,
        maxStorageBytes: 53687091200,
        allowedFileTypes: [],
        maxFileSizeBytes: 5368709120,
      },
    });

    // Create Owner membership
    await OrganizationMember.create({
      organizationId: organization._id,
      userId: user._id,
      roleId: ownerRole._id,
      status: 'active',
      joinedAt: new Date(),
    });

    const accessToken = this.generateAccessToken(user, organization._id.toString());
    const refreshToken = await this.generateRefreshToken(user._id, organization._id);

    await createAuditRecord({
      organizationId: organization._id,
      actorType: 'dashboard_user',
      actorId: user._id.toString(),
      action: 'user:register',
      resourceType: 'user',
      resourceId: user._id.toString(),
      ipAddress: dto.ipAddress,
      userAgent: dto.userAgent,
      status: 'success',
      details: { organizationId: organization._id.toString(), orgType: organization.type },
    });

    log.info('User successfully registered and default workspace created', { userId: user._id.toString(), orgId: organization._id.toString() });
    return {
      accessToken,
      refreshToken,
      expiresIn: env.DASHBOARD_ACCESS_TOKEN_TTL,
      user: user.toSafeJSON(),
      currentOrganization: {
        id: organization._id.toString(),
        name: organization.name,
        slug: organization.slug,
        type: organization.type,
        role: 'Owner',
      },
    };
  }

  async login(dto: LoginDTO): Promise<AuthTokens> {
    const log = logger.scoped('authService', 'login');
    log.info('Attempting user login', { identifier: dto.login });
    const loginIdentifier = dto.login.trim().toLowerCase();

    const user = await User.findOne({
      $or: [{ normalizedEmail: loginIdentifier }, { normalizedUsername: loginIdentifier }],
    });

    if (!user) {
      log.warn('Login failed: user not found', { identifier: dto.login });
      throw new UnauthorizedError('Invalid credentials', 'INVALID_CREDENTIALS');
    }

    if (user.status !== 'active') {
      log.warn('Login rejected: user status not active', { userId: user._id.toString(), status: user.status });
      throw new ForbiddenError('Account is suspended. Please contact support.', 'ACCOUNT_SUSPENDED');
    }

    const isValidPassword = await user.comparePassword(dto.password);
    if (!isValidPassword) {
      log.warn('Login failed: invalid password', { userId: user._id.toString() });
      throw new UnauthorizedError('Invalid credentials', 'INVALID_CREDENTIALS');
    }

    // Find primary membership
    const membership = await OrganizationMember.findOne({
      userId: user._id,
      status: 'active',
    }).populate<{ roleId: typeof Role.prototype; organizationId: IOrganization }>([
      'roleId',
      'organizationId',
    ]);

    if (!membership || !membership.organizationId) {
      log.warn('Login failed: no active organization found for user', { userId: user._id.toString() });
      throw new ForbiddenError('No active workspace or organization membership found');
    }

    user.lastLoginAt = new Date();
    await user.save();

    const org = membership.organizationId;
    const role = membership.roleId;

    const accessToken = this.generateAccessToken(user, org._id.toString());
    const refreshToken = await this.generateRefreshToken(user._id, org._id);

    await createAuditRecord({
      organizationId: org._id,
      actorType: 'dashboard_user',
      actorId: user._id.toString(),
      action: 'user:login',
      resourceType: 'user',
      resourceId: user._id.toString(),
      ipAddress: dto.ipAddress,
      userAgent: dto.userAgent,
      status: 'success',
    });

    log.info('User login successful', { userId: user._id.toString(), orgId: org._id.toString(), role: role.name });
    return {
      accessToken,
      refreshToken,
      expiresIn: env.DASHBOARD_ACCESS_TOKEN_TTL,
      user: user.toSafeJSON(),
      currentOrganization: {
        id: org._id.toString(),
        name: org.name,
        slug: org.slug,
        type: org.type,
        role: role.name,
      },
    };
  }

  async refresh(rawRefreshToken: string): Promise<{ accessToken: string; refreshToken: string; expiresIn: number }> {
    const log = logger.scoped('authService', 'refresh');
    log.info('Validating refresh token');
    const tokenHash = this.hashToken(rawRefreshToken);
    const tokenRecord = await RefreshToken.findOne({ tokenHash });

    if (!tokenRecord) {
      log.warn('Refresh failed: token not found in database');
      throw new UnauthorizedError('Invalid refresh token', 'INVALID_REFRESH_TOKEN');
    }

    if (tokenRecord.revokedAt || tokenRecord.expiresAt < new Date()) {
      log.warn('Refresh failed: token is expired or revoked', { revokedAt: tokenRecord.revokedAt, expiresAt: tokenRecord.expiresAt });
      throw new UnauthorizedError('Refresh token expired or revoked', 'TOKEN_REVOKED');
    }

    const user = await User.findById(tokenRecord.userId);
    if (!user || user.status !== 'active') {
      log.warn('Refresh failed: user inactive or missing', { userId: tokenRecord.userId });
      throw new UnauthorizedError('User account not active');
    }

    // Rotate refresh token
    tokenRecord.revokedAt = new Date();
    await tokenRecord.save();

    const newAccessToken = this.generateAccessToken(user, tokenRecord.organizationId.toString());
    const newRefreshToken = await this.generateRefreshToken(user._id, tokenRecord.organizationId);

    log.info('Token rotation successful', { userId: user._id.toString(), orgId: tokenRecord.organizationId.toString() });
    return {
      accessToken: newAccessToken,
      refreshToken: newRefreshToken,
      expiresIn: env.DASHBOARD_ACCESS_TOKEN_TTL,
    };
  }

  async logout(rawRefreshToken: string): Promise<void> {
    const log = logger.scoped('authService', 'logout');
    if (!rawRefreshToken) return;
    const tokenHash = this.hashToken(rawRefreshToken);
    await RefreshToken.updateOne({ tokenHash }, { $set: { revokedAt: new Date() } });
    log.info('Refresh token revoked on logout');
  }

  async getUserOrganizations(userId: string): Promise<any[]> {
    const log = logger.scoped('authService', 'getUserOrganizations');
    log.info('Querying organization memberships', { userId });
    const memberships = await OrganizationMember.find({
      userId: new mongoose.Types.ObjectId(userId),
      status: 'active',
    }).populate<{ organizationId: IOrganization; roleId: typeof Role.prototype }>([
      'organizationId',
      'roleId',
    ]);

    return memberships.map((m) => ({
      organizationId: m.organizationId._id.toString(),
      name: m.organizationId.name,
      slug: m.organizationId.slug,
      type: m.organizationId.type,
      status: m.organizationId.status,
      role: m.roleId.name,
      permissions: m.roleId.permissions,
      joinedAt: m.joinedAt,
    }));
  }

  async switchOrganization(userId: string, targetOrgId: string): Promise<AuthTokens> {
    const log = logger.scoped('authService', 'switchOrganization');
    log.info('Attempting workspace switch', { userId, targetOrgId });
    const user = await User.findById(userId);
    if (!user || user.status !== 'active') {
      log.warn('Switch failed: user inactive or missing', { userId });
      throw new UnauthorizedError('User not found or suspended');
    }

    const membership = await OrganizationMember.findOne({
      userId: user._id,
      organizationId: new mongoose.Types.ObjectId(targetOrgId),
      status: 'active',
    }).populate<{ organizationId: IOrganization; roleId: typeof Role.prototype }>([
      'organizationId',
      'roleId',
    ]);

    if (!membership || !membership.organizationId) {
      log.warn('Switch failed: user is not a member of target org', { userId, targetOrgId });
      throw new ForbiddenError('You are not an active member of this organization');
    }

    const org = membership.organizationId;
    const role = membership.roleId;

    const accessToken = this.generateAccessToken(user, org._id.toString());
    const refreshToken = await this.generateRefreshToken(user._id, org._id);

    log.info('Switched workspace successfully', { userId, orgId: org._id.toString() });
    return {
      accessToken,
      refreshToken,
      expiresIn: env.DASHBOARD_ACCESS_TOKEN_TTL,
      user: user.toSafeJSON(),
      currentOrganization: {
        id: org._id.toString(),
        name: org.name,
        slug: org.slug,
        type: org.type,
        role: role.name,
      },
    };
  }

  async createOrganization(
    userId: string,
    params: { name: string; contactEmail?: string; ipAddress?: string; userAgent?: string }
  ): Promise<any> {
    const log = logger.scoped('authService', 'createOrganization');
    log.info('Creating new organization', { userId, orgName: params.name });
    const user = await User.findById(userId);
    if (!user) {
      log.warn('Create org failed: user not found', { userId });
      throw new NotFoundError('User not found');
    }

    const roles = await ensureSystemRoles();
    const ownerRole = roles['Owner'];

    const baseSlug = params.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    const slug = `${baseSlug}-${crypto.randomBytes(3).toString('hex')}`;

    const organization = await Organization.create({
      name: params.name.trim(),
      slug,
      type: 'business',
      status: 'active',
      contactEmail: params.contactEmail || user.email,
      ownerUserId: user._id,
      settings: {
        maxBuckets: 50,
        maxStorageBytes: 53687091200,
        allowedFileTypes: [],
        maxFileSizeBytes: 5368709120,
      },
    });

    await OrganizationMember.create({
      organizationId: organization._id,
      userId: user._id,
      roleId: ownerRole._id,
      status: 'active',
      joinedAt: new Date(),
    });

    await createAuditRecord({
      organizationId: organization._id,
      actorType: 'dashboard_user',
      actorId: user._id.toString(),
      action: 'organization:create',
      resourceType: 'organization',
      resourceId: organization._id.toString(),
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
      status: 'success',
      details: { name: organization.name, slug: organization.slug },
    });

    log.info('Organization created successfully', { orgId: organization._id.toString(), slug: organization.slug });
    return organization;
  }
}

export const authService = new AuthService();

