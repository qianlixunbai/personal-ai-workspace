-- Preserve the original Instant strings, public model snapshot and result JSON byte-for-byte.
CREATE TABLE workspace.knowledge_answers (
    id text COLLATE "C" PRIMARY KEY CHECK (id = (id::uuid)::text),
    question text NOT NULL CHECK (char_length(question) BETWEEN 1 AND 3000),
    query text NOT NULL CHECK (char_length(query) <= 256),
    profile text NOT NULL, prompt text NOT NULL,
    created text COLLATE "C" NOT NULL, finished text,
    status text NOT NULL CHECK (status IN ('QUEUED','SUCCEEDED','FAILED','CANCELLED','TIMED_OUT')),
    result text CHECK (octet_length(result) <= 60000),
    error_code text, error_phase text,
    CHECK ((status = 'QUEUED') = (finished IS NULL)),
    CHECK ((status = 'SUCCEEDED') = (result IS NOT NULL)),
    CHECK ((status IN ('FAILED','CANCELLED','TIMED_OUT')) = (error_code IS NOT NULL)),
    CHECK ((error_code IS NULL) = (error_phase IS NULL))
);
CREATE INDEX knowledge_answers_order ON workspace.knowledge_answers(created DESC, id DESC);
CREATE TRIGGER knowledge_answer_terminal_immutable BEFORE UPDATE ON workspace.knowledge_answers
    FOR EACH ROW WHEN (OLD.status <> 'QUEUED' OR NEW.status = 'QUEUED')
    EXECUTE FUNCTION workspace.reject_immutable_update();
CREATE TRIGGER knowledge_answer_pending_retained BEFORE DELETE ON workspace.knowledge_answers
    FOR EACH ROW WHEN (OLD.status = 'QUEUED') EXECUTE FUNCTION workspace.reject_immutable_update();

-- The optional scope is a historical reference. Removing a document must never remove it.
CREATE TABLE workspace.knowledge_answer_scopes (
    id text COLLATE "C" PRIMARY KEY REFERENCES workspace.knowledge_answers(id) ON DELETE CASCADE,
    document_id text COLLATE "C" NOT NULL CHECK (document_id = (document_id::uuid)::text
        AND document_id <> '00000000-0000-0000-0000-000000000000'),
    source_revision text NOT NULL CHECK (source_revision ~ '^([1-9]|10)$')
);
