// Creates the admin user flodef@free.fr with the password from `pass photos/admin-password`.
// Sign-up endpoint is disabled, so this inserts the credential account directly.
// Usage: bun scripts/create-admin.ts
import * as fs from "fs";

if (!process.env.DATABASE_URL) {
  try {
    const envFile = fs.readFileSync(
      "/home/flo/.config/photos/indexer.env",
      "utf8",
    );
    for (const line of envFile.split("\n")) {
      const [k, ...rest] = line.split("=");
      if (k && rest.length) process.env[k.trim()] = rest.join("=").trim();
    }
  } catch {
    // ignore
  }
}

const { execSync } = await import("child_process");
const password = execSync("pass show photos/admin-password")
  .toString()
  .split("\n")[0];

const { hashPassword } = await import("better-auth/crypto");
const { db } = await import("../db");
const { user, account } = await import("../db/schema");
const { eq } = await import("drizzle-orm");

const email = "flodef@free.fr";
const existing = await db
  .select()
  .from(user)
  .where(eq(user.email, email))
  .limit(1);
if (existing.length > 0) {
  console.log("admin already exists");
  process.exit(0);
}

const userId = crypto.randomUUID();
await db.insert(user).values({
  id: userId,
  name: "Flo",
  email,
  emailVerified: true,
});
const hashed = await hashPassword(password);
await db.insert(account).values({
  id: crypto.randomUUID(),
  accountId: userId,
  providerId: "credential",
  userId,
  password: hashed,
});
console.log("admin created:", email);
process.exit(0);
