import { exactFields, isObject } from './contracts'

const connections = ['NOT_CONFIGURED', 'CONFIGURATION_INVALID', 'CONNECTED', 'CONNECTION_FAILED', 'AUTHENTICATION_FAILED', 'ACCESS_DENIED', 'ROLE_REJECTED'] as const
const schemas = ['NOT_CHECKED', 'INITIALIZATION_REQUIRED', 'INCOMPATIBLE', 'ACCESS_DENIED'] as const
export const storageRequirements = ['WINDOWS_PROFILE_APPROVAL_REQUIRED', 'VOLUME_PROTECTION_REQUIRED', 'FINANCE_IDENTITY_CONFIRMATION_REQUIRED', 'CROSS_DEVICE_VERIFICATION_REQUIRED'] as const
export interface StorageStatus {
  contractVersion?: 2
  profileState?: 'NEW_PROFILE' | 'LEGACY_SQLITE' | 'POSTGRESQL' | 'IDENTITY_MISMATCH' | 'SCHEMA_UNSUPPORTED'
    | 'CONFIGURATION_MISSING' | 'CONFIGURATION_INVALID' | 'UNVERIFIED'
  historyState?: 'LOCAL_SQLITE' | 'MIGRATION_PENDING' | 'POSTGRESQL_HISTORY' | 'UNAVAILABLE' | 'NOT_CHECKED'
  checkedAt: string; backend: 'SQLITE' | 'POSTGRESQL' | 'UNSUPPORTED'; configurationTrust: 'TRUSTED_LOCAL' | 'NOT_CHECKED'; postgresqlConfigured: boolean
  connection: typeof connections[number]; workspaceSchema: typeof schemas[number] | 'V1_READY' | 'V1_V2_READY' | 'V3_READY' | 'V4_READY'
  knowledgeSchema: typeof schemas[number] | 'READY'; financeEnabled: boolean
  financeSchema: typeof schemas[number] | 'DISABLED' | 'NOT_CONFIGURED' | 'READY' | 'CONNECTION_FAILED' | 'AUTHENTICATION_FAILED' | 'ROLE_REJECTED'
  migration: 'EXPLICIT_APPROVAL_REQUIRED'; encryptedBackup: 'MAINTENANCE_ONLY'; restore: 'BLOCKED_SECURITY_REQUIREMENTS'
  securityRequirements: typeof storageRequirements[number][]
  errorCode: 'NONE' | 'CONFIGURATION_INCOMPLETE' | 'CONFIGURATION_INVALID' | 'CONNECTION_FAILED' | 'AUTHENTICATION_FAILED' | 'PERMISSION_DENIED' | 'SCHEMA_INCOMPATIBLE' | 'ROLE_REJECTED' | 'DATABASE_IDENTITY_MISMATCH' | 'HISTORY_MIGRATION_REQUIRED'
}
function validProfile(value: Record<string, unknown>) {
  const { profileState, historyState, backend, errorCode, workspaceSchema } = value
  if ((workspaceSchema === 'V3_READY' || workspaceSchema === 'V4_READY') && profileState !== 'POSTGRESQL') return false
  if (errorCode === 'HISTORY_MIGRATION_REQUIRED' && (profileState !== 'SCHEMA_UNSUPPORTED' || !value.postgresqlConfigured || value.connection !== 'CONNECTED'
    || workspaceSchema !== 'INCOMPATIBLE' || value.knowledgeSchema !== 'INCOMPATIBLE')) return false
  switch (profileState) {
    case 'LEGACY_SQLITE':
    case 'NEW_PROFILE': return backend === 'SQLITE' && historyState === 'LOCAL_SQLITE'
    case 'POSTGRESQL': return backend === 'POSTGRESQL' && value.configurationTrust === 'TRUSTED_LOCAL' && value.connection === 'CONNECTED'
      && value.knowledgeSchema === 'READY' && errorCode === 'NONE'
      && (workspaceSchema === 'V1_V2_READY' && (historyState === 'MIGRATION_PENDING' || historyState === 'UNAVAILABLE')
        || (workspaceSchema === 'V3_READY' || workspaceSchema === 'V4_READY') && historyState === 'POSTGRESQL_HISTORY')
    case 'IDENTITY_MISMATCH': return backend === 'POSTGRESQL' && errorCode === 'DATABASE_IDENTITY_MISMATCH' && historyState === 'NOT_CHECKED'
    case 'SCHEMA_UNSUPPORTED': return backend === 'POSTGRESQL' && (errorCode === 'SCHEMA_INCOMPATIBLE' || errorCode === 'HISTORY_MIGRATION_REQUIRED') && historyState === 'NOT_CHECKED'
    case 'CONFIGURATION_MISSING': return backend === 'POSTGRESQL' && errorCode === 'CONFIGURATION_INCOMPLETE' && historyState === 'NOT_CHECKED'
    case 'CONFIGURATION_INVALID': return (backend === 'UNSUPPORTED' || errorCode === 'CONFIGURATION_INVALID') && historyState === 'NOT_CHECKED'
    case 'UNVERIFIED': return historyState === 'NOT_CHECKED' && errorCode !== 'DATABASE_IDENTITY_MISMATCH'
    default: return false
  }
}
export function isStorageStatus(value: unknown): value is StorageStatus {
  if (!isObject(value)) return false
  const fields = ['checkedAt', 'backend', 'configurationTrust', 'postgresqlConfigured', 'connection', 'workspaceSchema', 'knowledgeSchema', 'financeEnabled', 'financeSchema', 'migration', 'encryptedBackup', 'restore', 'securityRequirements', 'errorCode']
  if ('contractVersion' in value) {
    if (value.contractVersion !== 2 || !validProfile(value)) return false
    fields.push('contractVersion', 'profileState', 'historyState')
  } else if (value.errorCode === 'DATABASE_IDENTITY_MISMATCH' || value.errorCode === 'HISTORY_MIGRATION_REQUIRED' || value.workspaceSchema === 'V3_READY' || value.workspaceSchema === 'V4_READY') return false
  return exactFields(value, fields)
    && typeof value.checkedAt === 'string' && value.checkedAt.length <= 40 && Number.isFinite(Date.parse(value.checkedAt))
    && ['SQLITE', 'POSTGRESQL', 'UNSUPPORTED'].includes(value.backend as string) && typeof value.postgresqlConfigured === 'boolean'
    && ['TRUSTED_LOCAL', 'NOT_CHECKED'].includes(value.configurationTrust as string)
    && (value.configurationTrust !== 'TRUSTED_LOCAL' || value.backend === 'POSTGRESQL' && value.postgresqlConfigured)
    && (connections as readonly unknown[]).includes(value.connection)
    && [...schemas, 'V1_READY', 'V1_V2_READY', 'V3_READY', 'V4_READY'].includes(value.workspaceSchema as never)
    && [...schemas, 'READY'].includes(value.knowledgeSchema as never)
    && typeof value.financeEnabled === 'boolean' && [...schemas, 'DISABLED', 'NOT_CONFIGURED', 'READY', 'CONNECTION_FAILED', 'AUTHENTICATION_FAILED', 'ROLE_REJECTED'].includes(value.financeSchema as never)
    && (value.financeEnabled || value.financeSchema === 'DISABLED')
    && (value.knowledgeSchema !== 'READY' || value.workspaceSchema === 'V1_V2_READY' || value.workspaceSchema === 'V3_READY' || value.workspaceSchema === 'V4_READY')
    && value.migration === 'EXPLICIT_APPROVAL_REQUIRED' && value.encryptedBackup === 'MAINTENANCE_ONLY' && value.restore === 'BLOCKED_SECURITY_REQUIREMENTS'
    && Array.isArray(value.securityRequirements) && value.securityRequirements.length === storageRequirements.length && value.securityRequirements.every((item, index) => item === storageRequirements[index])
    && ['NONE', 'CONFIGURATION_INCOMPLETE', 'CONFIGURATION_INVALID', 'CONNECTION_FAILED', 'AUTHENTICATION_FAILED', 'PERMISSION_DENIED', 'SCHEMA_INCOMPATIBLE', 'ROLE_REJECTED', 'DATABASE_IDENTITY_MISMATCH', 'HISTORY_MIGRATION_REQUIRED'].includes(value.errorCode as string)
}

export interface StorageStartupStatus {
  runtime: 'AVAILABLE' | 'UNAVAILABLE' | 'STARTING'; failure: 'NONE' | 'STARTUP_CAUSE_UNAVAILABLE' | 'NATIVE_AUTHENTICATION_UNAVAILABLE'
    | 'STARTING' | 'ADMISSION_DENIED' | 'CONFIGURATION_UNTRUSTED' | 'CREDENTIAL_UNAVAILABLE' | 'DATABASE_CONNECTION_FAILED'
    | 'POSTGRESQL_NOT_CONFIGURED' | 'CONFIGURATION_MISSING' | 'DATABASE_IDENTITY_MISMATCH' | 'SCHEMA_INCOMPATIBLE' | 'HISTORY_MIGRATION_REQUIRED'
    | 'DATABASE_AUTHENTICATION_FAILED' | 'SCHEMA_NOT_READY' | 'STARTUP_TIMEOUT' | 'PROCESS_EXITED' | 'STARTUP_CANCELLED'
  configurationTrust: 'NOT_CHECKED'; canQueryStorage: boolean
  configurationAction: 'TRUSTED_CONTEXT_REQUIRED' | 'NATIVE_SETUP_AVAILABLE'; confirmationRequired: true
}
export function isStorageStartupStatus(value: unknown): value is StorageStartupStatus {
  return isObject(value) && exactFields(value, ['runtime', 'failure', 'configurationTrust', 'canQueryStorage', 'configurationAction', 'confirmationRequired'])
    && ['AVAILABLE', 'UNAVAILABLE', 'STARTING'].includes(value.runtime as string)
    && ['NONE', 'STARTUP_CAUSE_UNAVAILABLE', 'NATIVE_AUTHENTICATION_UNAVAILABLE', 'STARTING', 'ADMISSION_DENIED', 'CONFIGURATION_UNTRUSTED',
      'POSTGRESQL_NOT_CONFIGURED', 'CONFIGURATION_MISSING', 'DATABASE_IDENTITY_MISMATCH', 'SCHEMA_INCOMPATIBLE', 'HISTORY_MIGRATION_REQUIRED',
      'CREDENTIAL_UNAVAILABLE', 'DATABASE_CONNECTION_FAILED', 'DATABASE_AUTHENTICATION_FAILED', 'SCHEMA_NOT_READY', 'STARTUP_TIMEOUT', 'PROCESS_EXITED', 'STARTUP_CANCELLED'].includes(value.failure as string)
    && value.configurationTrust === 'NOT_CHECKED' && typeof value.canQueryStorage === 'boolean'
    && ['TRUSTED_CONTEXT_REQUIRED', 'NATIVE_SETUP_AVAILABLE'].includes(value.configurationAction as string) && value.confirmationRequired === true
    && (value.runtime === 'STARTING' ? value.failure === 'STARTING' && !value.canQueryStorage
      : value.runtime === 'UNAVAILABLE' ? value.failure !== 'NONE' && value.failure !== 'STARTING' && !value.canQueryStorage
      : value.canQueryStorage ? value.failure === 'NONE' : value.failure === 'NATIVE_AUTHENTICATION_UNAVAILABLE')
}
