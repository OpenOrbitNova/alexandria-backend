import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { ApiCredential, IApiCredential } from '../../models/ApiCredential';
import { Organization } from '../../models/Organization';
import { Bucket } from '../../models/Bucket';
import { createAuditRecord } from '../../models/AuditLog';
import { env } from '../../config/env';
import { logger } from '../../utils/logger';
import {
  BadRequestError,
  NotFoundError,
  UnauthorizedError,
  ForbiddenError,
} from '../../utils/errors';

export interface CreateCredentialDTO {
  organizationId: string;
  userId: string;
  name: string;
  allowedBuckets?: string[];
  scopes?: string[];
  expiresInDays?: number;
  ipAddress?: string;
  userAgent?: string;
}

export interface CredentialCreationResult {
  id: string;
  clientId: string;
  clientSecret: string; // Plaintext returned ONLY ONCE!
  name: string;
  allowedBuckets: string[];
  scopes: string[];
  expiresAt?: Date;
  createdAt: Date;
}

export interface TokenExchangeDTO {
  clientId: string;
  clientSecret: string;
  grantType: string;
}

export interface TokenResponse {
  accessToken: string;
  tokenType: string;
  expiresIn: number;
}

export class CredentialService {
  async createCredential(dto: CreateCredentialDTO): Promise<CredentialCreationResult> {
    const log = logger.scoped('credentialService', 'createCredential');
    log.info('Creating API credential', { orgId: dto.organizationId, userId: dto.userId, name: dto.name });
    const orgObjectId = new mongoose.Types.ObjectId(dto.organizationId);
    const userObjectId = new mongoose.Types.ObjectId(dto.userId);

    // Validate allowed buckets if specified
    const allowedBucketObjectIds: mongoose.Types.ObjectId[] = [];
    if (dto.allowedBuckets && dto.allowedBuckets.length > 0) {
      for (const bucketId of dto.allowedBuckets) {
        const bucket = await Bucket.findOne({
          _id: new mongoose.Types.ObjectId(bucketId),
          organizationId: orgObjectId,
        });
        if (!bucket) {
          log.warn('Bucket validation failed for credential creation', { bucketId, orgId: dto.organizationId });
          throw new BadRequestError(`Bucket '${bucketId}' does not belong to this organization`);
        }
        allowedBucketObjectIds.push(bucket._id);
      }
    }

    // Generate Client ID and Secret
    const clientId = `alex_live_${crypto.randomBytes(16).toString('hex')}`;
    const clientSecret = `alex_sec_${crypto.randomBytes(24).toString('hex')}`;
    const clientSecretHash = await bcrypt.hash(clientSecret, 12);

    let expiresAt: Date | undefined;
    if (dto.expiresInDays && dto.expiresInDays > 0) {
      expiresAt = new Date(Date.now() + dto.expiresInDays * 24 * 60 * 60 * 1000);
    }

    const credential = await ApiCredential.create({
      organizationId: orgObjectId,
      clientId,
      clientSecretHash,
      name: dto.name.trim(),
      status: 'active',
      allowedBuckets: allowedBucketObjectIds,
      scopes: dto.scopes && dto.scopes.length > 0 ? dto.scopes : ['object:read', 'object:upload', 'object:download', 'search:read', 'version:read'],
      tokenVersion: 1,
      expiresAt,
      createdBy: userObjectId,
    });

    await createAuditRecord({
      organizationId: orgObjectId,
      actorType: 'dashboard_user',
      actorId: dto.userId,
      credentialId: credential._id,
      action: 'credential:create',
      resourceType: 'credential',
      resourceId: credential._id.toString(),
      ipAddress: dto.ipAddress,
      userAgent: dto.userAgent,
      status: 'success',
      details: { name: credential.name, clientId: credential.clientId },
    });

    log.info('API credential successfully created', { credentialId: credential._id.toString(), clientId: credential.clientId });
    return {
      id: credential._id.toString(),
      clientId: credential.clientId,
      clientSecret, // Plaintext secret displayed ONLY here
      name: credential.name,
      allowedBuckets: allowedBucketObjectIds.map((b) => b.toString()),
      scopes: credential.scopes,
      expiresAt: credential.expiresAt,
      createdAt: credential.createdAt,
    };
  }

  async listCredentials(organizationId: string): Promise<any[]> {
    const log = logger.scoped('credentialService', 'listCredentials');
    log.info('Listing API credentials', { orgId: organizationId });
    const credentials = await ApiCredential.find({
      organizationId: new mongoose.Types.ObjectId(organizationId),
    })
      .populate('allowedBuckets', 'name')
      .sort({ createdAt: -1 });

    return credentials.map((c) => ({
      id: c._id.toString(),
      name: c.name,
      clientId: c.clientId,
      status: c.status,
      allowedBuckets: c.allowedBuckets,
      scopes: c.scopes,
      lastUsedAt: c.lastUsedAt,
      expiresAt: c.expiresAt,
      createdAt: c.createdAt,
    }));
  }

  async revokeCredential(organizationId: string, credentialId: string, userId: string): Promise<void> {
    const log = logger.scoped('credentialService', 'revokeCredential');
    log.info('Revoking API credential', { orgId: organizationId, credentialId, userId });
    const cred = await ApiCredential.findOne({
      _id: new mongoose.Types.ObjectId(credentialId),
      organizationId: new mongoose.Types.ObjectId(organizationId),
    });

    if (!cred) {
      log.warn('Credential not found for revocation', { credentialId, orgId: organizationId });
      throw new NotFoundError('API Credential not found');
    }

    cred.status = 'revoked';
    cred.tokenVersion += 1; // Immediate token invalidation!
    await cred.save();

    await createAuditRecord({
      organizationId: cred.organizationId,
      actorType: 'dashboard_user',
      actorId: userId,
      credentialId: cred._id,
      action: 'credential:revoke',
      resourceType: 'credential',
      resourceId: cred._id.toString(),
      status: 'success',
      details: { clientId: cred.clientId },
    });
    log.info('API credential successfully revoked', { credentialId, clientId: cred.clientId });
  }

  async exchangeToken(dto: TokenExchangeDTO): Promise<TokenResponse> {
    const log = logger.scoped('credentialService', 'exchangeToken');
    log.info('Exchanging client credentials for storage access token', { clientId: dto.clientId });

    if (dto.grantType !== 'client_credentials') {
      log.warn('Unsupported grant type requested', { grantType: dto.grantType });
      throw new BadRequestError("Unsupported grant_type. Expected 'client_credentials'");
    }

    const credential = await ApiCredential.findOne({ clientId: dto.clientId });
    if (!credential) {
      log.warn('Credential lookup failed: invalid clientId', { clientId: dto.clientId });
      throw new UnauthorizedError('Invalid client credentials', 'INVALID_CREDENTIALS');
    }

    if (credential.status !== 'active') {
      log.warn('Credential rejected: revoked', { clientId: dto.clientId, status: credential.status });
      throw new UnauthorizedError('API Credential has been revoked', 'CREDENTIAL_REVOKED');
    }

    if (credential.expiresAt && credential.expiresAt < new Date()) {
      log.warn('Credential rejected: expired', { clientId: dto.clientId, expiresAt: credential.expiresAt });
      throw new UnauthorizedError('API Credential has expired', 'CREDENTIAL_EXPIRED');
    }

    const isMatch = await credential.compareSecret(dto.clientSecret);
    if (!isMatch) {
      log.warn('Credential rejected: secret mismatch', { clientId: dto.clientId });
      throw new UnauthorizedError('Invalid client credentials', 'INVALID_CREDENTIALS');
    }

    const organization = await Organization.findById(credential.organizationId);
    if (!organization || organization.status !== 'active') {
      log.warn('Organization suspended or inactive for credential', { orgId: credential.organizationId });
      throw new ForbiddenError('Organization is suspended or disabled');
    }

    // Update last used timestamp
    credential.lastUsedAt = new Date();
    await credential.save();

    // Issue JWT: Exactly 30 minutes (1800 seconds)
    const expiresIn = env.STORAGE_ACCESS_TOKEN_TTL;
    const accessToken = jwt.sign(
      {
        sub: credential._id.toString(),
        clientId: credential.clientId,
        orgId: organization._id.toString(),
        tokenVersion: credential.tokenVersion,
      },
      env.JWT_STORAGE_SECRET,
      {
        expiresIn,
        audience: 'alexandria-storage',
      }
    );

    log.info('Storage access token successfully generated', { clientId: dto.clientId, orgId: organization._id.toString() });
    return {
      accessToken,
      tokenType: 'Bearer',
      expiresIn,
    };
  }
}

export const credentialService = new CredentialService();

