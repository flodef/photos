import {
  pgTable,
  uuid,
  text,
  bigint,
  integer,
  doublePrecision,
  boolean,
  timestamp,
  pgEnum,
  index,
  primaryKey,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const mediaSourceEnum = pgEnum("media_source", [
  "phone",
  "whatsapp",
  "telegram",
  "takeout",
  "import",
  "documents",
]);
export const mediaKindEnum = pgEnum("media_kind", ["photo", "video"]);
export const takenAtSourceEnum = pgEnum("taken_at_source", [
  "exif",
  "sidecar",
  "filename",
  "mtime",
]);
export const albumKindEnum = pgEnum("album_kind", ["takeout", "user"]);
export const dupDecisionEnum = pgEnum("dup_decision", [
  "primary",
  "not_duplicate",
]);

export const media = pgTable(
  "media",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    path: text("path").notNull().unique(),
    source: mediaSourceEnum("source").notNull(),
    kind: mediaKindEnum("kind").notNull(),
    mime: text("mime"),
    size: bigint("size", { mode: "number" }).notNull(),
    mtime: timestamp("mtime", { withTimezone: true }).notNull(),
    sha256: text("sha256"),
    phash: bigint("phash", { mode: "bigint" }),
    width: integer("width"),
    height: integer("height"),
    durationMs: integer("duration_ms"),
    takenAt: timestamp("taken_at", { withTimezone: true }).notNull(),
    takenAtSource: takenAtSourceEnum("taken_at_source").notNull(),
    lat: doublePrecision("lat"),
    lon: doublePrecision("lon"),
    camera: text("camera"),
    description: text("description"),
    isEdited: boolean("is_edited").notNull().default(false),
    hasThumbs: boolean("has_thumbs").notNull().default(false),
    dupGroup: uuid("dup_group"),
    isPrimary: boolean("is_primary").notNull().default(true),
    ocrText: text("ocr_text"),
    // local absolute path this file was moved FROM when sent to documents —
    // enables the "move back to photos" button. Null for never-moved media.
    movedFrom: text("moved_from"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("media_timeline_idx")
      .on(t.takenAt.desc())
      .where(sql`${t.isPrimary} AND ${t.deletedAt} IS NULL`),
    index("media_sha256_idx").on(t.sha256),
    index("media_dup_group_idx").on(t.dupGroup),
    index("media_source_idx").on(t.source),
  ],
);

export const albums = pgTable(
  "albums",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    kind: albumKindEnum("kind").notNull(),
    takeoutFolder: text("takeout_folder"),
    coverMediaId: uuid("cover_media_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [uniqueIndex("albums_takeout_folder_idx").on(t.takeoutFolder)],
);

export const albumMedia = pgTable(
  "album_media",
  {
    albumId: uuid("album_id")
      .notNull()
      .references(() => albums.id, { onDelete: "cascade" }),
    mediaId: uuid("media_id")
      .notNull()
      .references(() => media.id, { onDelete: "cascade" }),
    addedAt: timestamp("added_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.albumId, t.mediaId] })],
);

export const shares = pgTable("shares", {
  id: uuid("id").primaryKey().defaultRandom(),
  albumId: uuid("album_id")
    .notNull()
    .references(() => albums.id, { onDelete: "cascade" }),
  token: text("token").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});

export const dupOverrides = pgTable("dup_overrides", {
  mediaId: uuid("media_id")
    .primaryKey()
    .references(() => media.id, { onDelete: "cascade" }),
  decision: dupDecisionEnum("decision").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// Better Auth tables
export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const session = pgTable("session", {
  id: text("id").primaryKey(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  token: text("token").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
});

export const account = pgTable("account", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id")
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: timestamp("access_token_expires_at", {
    withTimezone: true,
  }),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at", {
    withTimezone: true,
  }),
  scope: text("scope"),
  password: text("password"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const syncState = pgTable("sync_state", {
  prefix: text("prefix").primaryKey(),
  lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
  phonePending: integer("phone_pending").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const moveRequests = pgTable("move_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  mediaId: uuid("media_id")
    .notNull()
    .references(() => media.id, { onDelete: "cascade" }),
  direction: text("direction").notNull(), // 'to_documents' | 'to_photos'
  requestedAt: timestamp("requested_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  processedAt: timestamp("processed_at", { withTimezone: true }),
  error: text("error"),
});

export const deletionRequests = pgTable("deletion_requests", {
  id: uuid("id").primaryKey().defaultRandom(),
  mediaId: uuid("media_id")
    .notNull()
    .references(() => media.id, { onDelete: "cascade" }),
  requestedAt: timestamp("requested_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  processedAt: timestamp("processed_at", { withTimezone: true }),
  error: text("error"),
});
