-- Local database identity, independent of any portable backup format.
CREATE TABLE workspace.profile_binding (
    singleton integer PRIMARY KEY CHECK (singleton = 1),
    profile_id uuid NOT NULL,
    system_identifier text NOT NULL CHECK (system_identifier ~ '^[1-9][0-9]{0,19}$'),
    database_oid oid NOT NULL,
    owner_oid oid NOT NULL,
    application_oid oid NOT NULL,
    UNIQUE (profile_id, system_identifier, database_oid)
);

-- Only the future maintenance transaction importing data may insert its receipt.
-- A freshly initialized target has a binding and NO successful import.
CREATE TABLE workspace.profile_import_receipts (
    operation_id uuid PRIMARY KEY,
    source_type text NOT NULL CHECK (source_type IN ('IMPORT', 'RESTORE')),
    source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
    data_scope text NOT NULL CHECK (data_scope <> ''),
    profile_id uuid NOT NULL,
    system_identifier text NOT NULL,
    database_oid oid NOT NULL,
    source_format text NOT NULL CHECK (source_format <> ''),
    source_version integer NOT NULL CHECK (source_version > 0),
    workspace_version integer NOT NULL CHECK (workspace_version >= 4),
    completed_at timestamptz NOT NULL DEFAULT transaction_timestamp(),
    FOREIGN KEY (profile_id, system_identifier, database_oid)
        REFERENCES workspace.profile_binding(profile_id, system_identifier, database_oid),
    UNIQUE (source_type, source_sha256, data_scope)
);
REVOKE ALL ON workspace.profile_binding, workspace.profile_import_receipts FROM PUBLIC;
