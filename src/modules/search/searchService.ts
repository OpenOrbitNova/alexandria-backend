import mongoose from 'mongoose';
import { StoredObject } from '../../models/StoredObject';
import { IBucket, IMetadataFieldDefinition } from '../../models/Bucket';
import { BadRequestError } from '../../utils/errors';
import { logger } from '../../utils/logger';

export interface SearchFilter {
  field: string;
  operator:
    | 'equals'
    | 'notEquals'
    | 'contains'
    | 'startsWith'
    | 'endsWith'
    | 'greaterThan'
    | 'lessThan'
    | 'greaterThanOrEqual'
    | 'lessThanOrEqual'
    | 'between'
    | 'in'
    | 'exists';
  value: any;
}

export interface AdvancedSearchDTO {
  organizationId: string;
  bucket: IBucket;
  filters: SearchFilter[];
  logicalOperator?: 'AND' | 'OR';
  sort?: {
    field?: string;
    order?: 'asc' | 'desc';
  };
  pagination?: {
    limit?: number;
    page?: number;
  };
}

export interface SearchResult {
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  results: any[];
}

export class SearchService {
  private compileCondition(
    filter: SearchFilter,
    schemaMap: Map<string, IMetadataFieldDefinition>
  ): Record<string, any> {
    const fieldDef = schemaMap.get(filter.field);
    if (!fieldDef) {
      throw new BadRequestError(`Field '${filter.field}' is not defined in the bucket metadata schema`);
    }

    if (!fieldDef.searchable && !fieldDef.filterable) {
      throw new BadRequestError(`Field '${filter.field}' is not marked as searchable or filterable`);
    }

    const targetField = `metadata.${filter.field}`;
    const op = filter.operator;
    const rawVal = filter.value;

    switch (op) {
      case 'equals':
        return { [targetField]: this.castValue(rawVal, fieldDef.type) };

      case 'notEquals':
        return { [targetField]: { $ne: this.castValue(rawVal, fieldDef.type) } };

      case 'contains':
        if (fieldDef.type !== 'string') {
          throw new BadRequestError(`'contains' operator is only valid for string fields`);
        }
        return {
          [targetField]: { $regex: String(rawVal).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' },
        };

      case 'startsWith':
        if (fieldDef.type !== 'string') {
          throw new BadRequestError(`'startsWith' operator is only valid for string fields`);
        }
        return {
          [targetField]: { $regex: `^${String(rawVal).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, $options: 'i' },
        };

      case 'endsWith':
        if (fieldDef.type !== 'string') {
          throw new BadRequestError(`'endsWith' operator is only valid for string fields`);
        }
        return {
          [targetField]: { $regex: `${String(rawVal).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' },
        };

      case 'greaterThan':
        return { [targetField]: { $gt: this.castValue(rawVal, fieldDef.type) } };

      case 'greaterThanOrEqual':
        return { [targetField]: { $gte: this.castValue(rawVal, fieldDef.type) } };

      case 'lessThan':
        return { [targetField]: { $lt: this.castValue(rawVal, fieldDef.type) } };

      case 'lessThanOrEqual':
        return { [targetField]: { $lte: this.castValue(rawVal, fieldDef.type) } };

      case 'between':
        if (!Array.isArray(rawVal) || rawVal.length !== 2) {
          throw new BadRequestError(`'between' operator requires an array of two values: [min, max]`);
        }
        return {
          [targetField]: {
            $gte: this.castValue(rawVal[0], fieldDef.type),
            $lte: this.castValue(rawVal[1], fieldDef.type),
          },
        };

      case 'in':
        if (!Array.isArray(rawVal)) {
          throw new BadRequestError(`'in' operator requires an array of values`);
        }
        return {
          [targetField]: { $in: rawVal.map((v) => this.castValue(v, fieldDef.type)) },
        };

      case 'exists':
        return { [targetField]: { $exists: Boolean(rawVal) } };

      default:
        throw new BadRequestError(`Unsupported search operator: ${op}`);
    }
  }

  private castValue(val: any, type: string): any {
    switch (type) {
      case 'number':
        const n = Number(val);
        if (isNaN(n)) throw new BadRequestError(`Value '${val}' cannot be parsed as a number`);
        return n;
      case 'date':
        const d = new Date(val);
        if (isNaN(d.getTime())) throw new BadRequestError(`Value '${val}' cannot be parsed as an ISO Date`);
        return d;
      case 'boolean':
        return Boolean(val === true || val === 'true' || val === 1);
      default:
        return val;
    }
  }

  async search(dto: AdvancedSearchDTO): Promise<SearchResult> {
    const log = logger.scoped('searchService', 'search');
    log.info('Executing advanced metadata search', {
      bucket: dto.bucket.name,
      filterCount: dto.filters?.length || 0,
      logicalOperator: dto.logicalOperator || 'AND',
    });
    const orgId = new mongoose.Types.ObjectId(dto.organizationId);
    const bucketId = dto.bucket._id;

    const schemaMap = new Map<string, IMetadataFieldDefinition>();
    for (const f of dto.bucket.metadataSchema) {
      schemaMap.set(f.name, f);
    }

    const rootQuery: any = {
      organizationId: orgId,
      bucketId,
      fileStatus: 'active',
    };

    if (dto.filters && dto.filters.length > 0) {
      const compiledClauses = dto.filters.map((f) => this.compileCondition(f, schemaMap));
      if (dto.logicalOperator === 'OR') {
        rootQuery.$or = compiledClauses;
      } else {
        rootQuery.$and = compiledClauses;
      }
    }

    const page = Math.max(1, dto.pagination?.page || 1);
    const limit = Math.min(100, Math.max(1, dto.pagination?.limit || 20));
    const skip = (page - 1) * limit;

    let sortOption: any = { createdAt: -1 };
    if (dto.sort && dto.sort.field) {
      const order = dto.sort.order === 'asc' ? 1 : -1;
      if (dto.sort.field.startsWith('metadata.')) {
        sortOption = { [dto.sort.field]: order };
      } else if (schemaMap.has(dto.sort.field)) {
        sortOption = { [`metadata.${dto.sort.field}`]: order };
      } else if (['name', 'path', 'createdAt', 'updatedAt'].includes(dto.sort.field)) {
        sortOption = { [dto.sort.field]: order };
      }
    }

    const [total, docs] = await Promise.all([
      StoredObject.countDocuments(rootQuery),
      StoredObject.find(rootQuery).sort(sortOption).skip(skip).limit(limit),
    ]);

    const results = docs.map((d) => ({
      id: d._id.toString(),
      name: d.name,
      path: d.path,
      file: d.file,
      metadata: d.metadata,
      currentVersionId: d.currentVersionId,
      versionCount: d.versionCount,
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
    }));

    log.info('Search query completed', { totalMatches: total, returnedResults: results.length, page });
    return {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
      results,
    };
  }

  async simpleSearch(params: {
    organizationId: string;
    bucket: IBucket;
    queryParams: Record<string, any>;
  }): Promise<SearchResult> {
    const log = logger.scoped('searchService', 'simpleSearch');
    log.info('Executing simple metadata search', { bucket: params.bucket.name, params: params.queryParams });
    const filters: SearchFilter[] = [];
    const schemaMap = new Map<string, IMetadataFieldDefinition>();
    for (const f of params.bucket.metadataSchema) {
      schemaMap.set(f.name, f);
    }

    for (const [key, val] of Object.entries(params.queryParams)) {
      if (key === 'page' || key === 'limit' || key === 'sort') continue;
      if (schemaMap.has(key)) {
        filters.push({
          field: key,
          operator: 'equals',
          value: val,
        });
      }
    }

    return this.search({
      organizationId: params.organizationId,
      bucket: params.bucket,
      filters,
      pagination: {
        page: Number(params.queryParams.page) || 1,
        limit: Number(params.queryParams.limit) || 20,
      },
    });
  }
}

export const searchService = new SearchService();

