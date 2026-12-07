/**
 * The registry v2 tables (docs/care-v2.md §4 "registry") as the repositories see them:
 * camelCase field names, the primary key, whether the key is a serial, and which fields
 * are JSON or binary. PgRepository maps each field to its snake_case column; the
 * MemoryRepository keeps rows with these field names.
 */
export class CareTables {
  static DEFS = {
    patients: {
      table: "patients", key: "id", serial: false,
      fields: ["id", "name", "dob", "bloodGroup", "guardianOf", "addressLine", "city", "lat", "lon", "phone", "email",
        "insurerKey", "memberNo", "emergencyName", "emergencyPhone"],
    },
    profileItems: {
      table: "profile_items", key: "id", serial: true,
      fields: ["id", "patientId", "kind", "label", "detail", "status", "evidenceDocId", "reviewedBy", "reviewedAt", "reviewNote", "createdAt", "updatedAt"],
    },
    documents: {
      table: "documents", key: "id", serial: true, binary: ["data"],
      fields: ["id", "patientId", "owner", "issuerKey", "title", "mime", "sizeBytes", "sha256", "data", "createdAt", "updatedAt"],
    },
    recordCopies: {
      table: "record_copies", key: "id", serial: true, json: ["summary"],
      fields: ["id", "patientId", "issuerKey", "issuerRef", "version", "kind", "title", "summary", "documentId", "superseded", "createdAt", "updatedAt"],
    },
    shareGrants: {
      table: "share_grants", key: "code", serial: false,
      fields: ["code", "patientId", "granteeKey", "purpose", "appointmentRef", "itemIds", "recordIds", "status", "requestedBy", "expiresAt", "createdAt", "updatedAt"],
    },
    notifications: {
      table: "notifications", key: "id", serial: true,
      fields: ["id", "patientId", "fromKey", "kind", "title", "body", "linkRef", "readAt", "createdAt", "updatedAt"],
    },
    basketItems: {
      table: "basket_items", key: "id", serial: true,
      fields: ["id", "patientId", "providerKey", "providerRef", "serviceCode", "description", "amountCents", "serviceDate", "documentIds",
        "include", "status", "claimRef", "note", "createdAt", "updatedAt"],
    },
    threads: {
      table: "threads", key: "id", serial: true,
      fields: ["id", "patientId", "partyKey", "partyRef", "subject", "status", "createdAt", "updatedAt"],
    },
    threadMessages: {
      table: "thread_messages", key: "id", serial: true,
      fields: ["id", "threadId", "author", "body", "documentId", "createdAt", "updatedAt"],
    },
  };

  /** The v2 tables, children first: the order to empty them in. */
  static RESET_ORDER = ["threadMessages", "threads", "basketItems", "notifications", "shareGrants", "recordCopies", "profileItems", "documents"];

  /**
   * :param name: A table name from DEFS.
   * :return: Its definition.
   * :raises Error: For an unknown table (a programming error, never user input).
   */
  static def(name) {
    const def = CareTables.DEFS[name];
    if (!def) {
      throw new Error(`Unknown table ${name}.`);
    }
    return def;
  }

  /**
   * :param field: A camelCase field.
   * :return: Its snake_case column.
   */
  static column(field) {
    return field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
  }

  /**
   * The SQL that adds the v2 columns and tables. Idempotent: safe on the live database.
   */
  static SCHEMA = `
    ALTER TABLE patients ADD COLUMN IF NOT EXISTS blood_group     text;
    ALTER TABLE patients ADD COLUMN IF NOT EXISTS address_line    text;
    ALTER TABLE patients ADD COLUMN IF NOT EXISTS city            text;
    ALTER TABLE patients ADD COLUMN IF NOT EXISTS lat             numeric(9,6);
    ALTER TABLE patients ADD COLUMN IF NOT EXISTS lon             numeric(9,6);
    ALTER TABLE patients ADD COLUMN IF NOT EXISTS phone           text;
    ALTER TABLE patients ADD COLUMN IF NOT EXISTS email           text;
    ALTER TABLE patients ADD COLUMN IF NOT EXISTS insurer_key     text;
    ALTER TABLE patients ADD COLUMN IF NOT EXISTS member_no       text;
    ALTER TABLE patients ADD COLUMN IF NOT EXISTS emergency_name  text;
    ALTER TABLE patients ADD COLUMN IF NOT EXISTS emergency_phone text;
    CREATE TABLE IF NOT EXISTS documents (
      id          serial      PRIMARY KEY,
      patient_id  text        NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      owner       text        NOT NULL CHECK (owner IN ('patient','issuer')),
      issuer_key  text,
      title       text        NOT NULL,
      mime        text        NOT NULL CHECK (mime IN ('application/pdf','image/png','image/jpeg')),
      size_bytes  integer     NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
      sha256      text        NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
      data        bytea       NOT NULL,
      created_at  timestamptz NOT NULL DEFAULT now(),
      updated_at  timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS documents_patient ON documents (patient_id);
    CREATE TABLE IF NOT EXISTS profile_items (
      id              serial      PRIMARY KEY,
      patient_id      text        NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      kind            text        NOT NULL CHECK (kind IN ('allergy','condition','medicine','vaccination','note')),
      label           text        NOT NULL,
      detail          text        NOT NULL DEFAULT '',
      status          text        NOT NULL DEFAULT 'self_reported' CHECK (status IN ('self_reported','pending_review','verified','rejected')),
      evidence_doc_id integer     REFERENCES documents(id) ON DELETE SET NULL,
      reviewed_by     text,
      reviewed_at     timestamptz,
      review_note     text,
      created_at      timestamptz NOT NULL DEFAULT now(),
      updated_at      timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS profile_items_patient ON profile_items (patient_id);
    CREATE INDEX IF NOT EXISTS profile_items_status ON profile_items (status);
    CREATE TABLE IF NOT EXISTS record_copies (
      id          serial      PRIMARY KEY,
      patient_id  text        NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      issuer_key  text        NOT NULL,
      issuer_ref  text        NOT NULL,
      version     integer     NOT NULL CHECK (version >= 1),
      kind        text        NOT NULL CHECK (kind IN ('visit_note','diagnosis','lab_order','lab_report','prescription','referral','invoice','discharge')),
      title       text        NOT NULL,
      summary     jsonb       NOT NULL DEFAULT '{}'::jsonb,
      document_id integer     REFERENCES documents(id) ON DELETE SET NULL,
      superseded  boolean     NOT NULL DEFAULT false,
      created_at  timestamptz NOT NULL DEFAULT now(),
      updated_at  timestamptz NOT NULL DEFAULT now(),
      UNIQUE (issuer_key, issuer_ref, version)
    );
    CREATE INDEX IF NOT EXISTS record_copies_patient ON record_copies (patient_id);
    CREATE TABLE IF NOT EXISTS share_grants (
      code            text        PRIMARY KEY,
      patient_id      text        NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      grantee_key     text        NOT NULL,
      purpose         text        NOT NULL,
      appointment_ref text,
      item_ids        integer[]   NOT NULL DEFAULT '{}',
      record_ids      integer[]   NOT NULL DEFAULT '{}',
      status          text        NOT NULL CHECK (status IN ('pending','approved','declined','revoked','expired')),
      requested_by    text        NOT NULL CHECK (requested_by IN ('patient','provider')),
      expires_at      timestamptz NOT NULL,
      created_at      timestamptz NOT NULL DEFAULT now(),
      updated_at      timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS share_grants_patient ON share_grants (patient_id);
    CREATE TABLE IF NOT EXISTS notifications (
      id          serial      PRIMARY KEY,
      patient_id  text        NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      from_key    text        NOT NULL,
      kind        text        NOT NULL,
      title       text        NOT NULL,
      body        text        NOT NULL DEFAULT '',
      link_ref    text,
      read_at     timestamptz,
      created_at  timestamptz NOT NULL DEFAULT now(),
      updated_at  timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS notifications_patient ON notifications (patient_id);
    CREATE TABLE IF NOT EXISTS basket_items (
      id            serial      PRIMARY KEY,
      patient_id    text        NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      provider_key  text        NOT NULL,
      provider_ref  text,
      service_code  text        NOT NULL,
      description   text        NOT NULL,
      amount_cents  integer     NOT NULL CHECK (amount_cents >= 0),
      service_date  date        NOT NULL,
      document_ids  integer[]   NOT NULL DEFAULT '{}',
      include       boolean     NOT NULL DEFAULT true,
      status        text        NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','paid','rejected')),
      claim_ref     text,
      note          text,
      created_at    timestamptz NOT NULL DEFAULT now(),
      updated_at    timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS basket_items_patient ON basket_items (patient_id);
    CREATE TABLE IF NOT EXISTS threads (
      id          serial      PRIMARY KEY,
      patient_id  text        NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      party_key   text        NOT NULL,
      subject     text        NOT NULL,
      status      text        NOT NULL DEFAULT 'open' CHECK (status IN ('open','answered','closed')),
      created_at  timestamptz NOT NULL DEFAULT now(),
      updated_at  timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS threads_patient ON threads (patient_id);
    ALTER TABLE threads ADD COLUMN IF NOT EXISTS party_ref text;
    CREATE TABLE IF NOT EXISTS thread_messages (
      id          serial      PRIMARY KEY,
      thread_id   integer     NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
      author      text        NOT NULL CHECK (author IN ('patient','party')),
      body        text        NOT NULL,
      document_id integer     REFERENCES documents(id) ON DELETE SET NULL,
      created_at  timestamptz NOT NULL DEFAULT now(),
      updated_at  timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS thread_messages_thread ON thread_messages (thread_id);
  `;
}
