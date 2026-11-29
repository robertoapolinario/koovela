import type { ColumnType, Generated } from 'kysely';

/** Tabelas do `backoffice` em `koovela_platform` (data-model.md §2 e §3). */
export type AuditCategory = 'management' | 'financial' | 'support' | 'tenant_admin' | 'audit_access';
export type FlagType = 'release' | 'kill_switch' | 'ops';
export type FlagState = 'active' | 'expired' | 'unused' | 'removed';
export type Environment = 'staging' | 'production';
type Json<T> = ColumnType<T, string, string>;

export interface BackofficeDb {
  backoffice_audit_log: {
    seq: ColumnType<number, number, never>;
    audit_id: Buffer;
    prev_hash: Buffer;
    hash: Buffer;
    occurred_at: Date;
    ingested_at: ColumnType<Date, Date | undefined, never>;
    category: AuditCategory;
    action: string;
    result: 'allowed' | 'denied';
    actor_id: Buffer;
    actor_profile: string;
    tenant_id: Buffer | null;
    support_session_id: Buffer | null;
    target_type: string | null;
    target_id: string | null;
    justification: string | null;
    ip: Buffer | null;
    request_id: Buffer;
    correlation_id: Buffer;
    source_domain: string;
    details: Json<Record<string, unknown>> | null;
  };
  backoffice_audit_head: { id: number; last_seq: number; last_hash: Buffer; updated_at: Generated<Date> };
  backoffice_audit_seal: {
    seal_date: string;
    first_seq: number | null;
    last_seq: number | null;
    record_count: Generated<number>;
    last_hash: Buffer | null;
    merkle_root: Buffer | null;
    external_uri: string | null;
    written_at: Date | null;
    status: Generated<'pending' | 'written' | 'failed'>;
    attempts: Generated<number>;
    broken_seq: number | null;
    verified_at: Date | null;
  };
  backoffice_crypto_key: { version: number; wrapped_dek: string; created_at: Generated<Date> };
  backoffice_audit_subject: { subject_id: Buffer; display_name: string | null; email: string | null; anonymized_at: Date | null; updated_at: Generated<Date> };
  backoffice_audit_query: {
    query_id: Buffer;
    actor_id: Buffer;
    actor_profile: string;
    kind: 'search' | 'export';
    filters: Json<Record<string, unknown>>;
    justification: string | null;
    status: Generated<'pending' | 'ready' | 'failed' | 'expired'>;
    result_uri: string | null;
    result_key: string | null;
    record_count: number | null;
    created_at: Generated<Date>;
    expires_at: Date | null;
  };
  backoffice_dpo_grant: { grant_id: Buffer; account_id: Buffer; granted_by: Buffer; justification: string; created_at: Generated<Date>; expires_at: Date };
  backoffice_feature_flag: {
    flag_key: string;
    type: FlagType;
    description: string;
    owner: string;
    safe_value: boolean | number;
    client: Generated<boolean | number>;
    remove_by: string | null;
    state: Generated<FlagState>;
    version: Generated<number>;
    last_evaluated_at: Date | null;
    updated_at: Generated<Date>;
  };
  backoffice_feature_flag_version: {
    flag_key: string;
    version: number;
    environment: Environment;
    config: Json<Record<string, unknown>>;
    author_id: Buffer;
    justification: string;
    reverted_from: number | null;
    created_at: Generated<Date>;
  };
  backoffice_tenant_projection: { tenant_id: Buffer; state: string; vertical: string | null; updated_at: Date };
  backoffice_outbox: {
    event_id: string;
    event_type: string;
    exchange: string;
    payload: string;
    headers: string;
    created_at: Generated<Date>;
    published_at: Date | null;
    attempts: Generated<number>;
  };
  backoffice_inbox: { consumer: string; event_id: string; processed_at: Generated<Date> };
}

/** JSON do MySQL vem já como objeto ou como texto, conforme o driver. */
export function jsonOf<T>(v: unknown): T {
  return (typeof v === 'string' ? JSON.parse(v) : v) as T;
}
