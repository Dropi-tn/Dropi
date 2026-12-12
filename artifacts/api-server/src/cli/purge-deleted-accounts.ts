import { pathToFileURL } from "node:url";
import { pool } from "@workspace/db";
import { ACCOUNT_DELETION_GRACE_DAYS, purgeDeletedAccounts } from "../lib/privacy/account";

// Anonymise the accounts deleted more than ACCOUNT_DELETION_GRACE_DAYS ago (#165):
// Firebase user deleted, phone number, lang and Firebase uid cleared, addresses,
// quotes and roles removed. Idempotent. Meant for the retention job (#115); until
// that exists, an operator runs it with the production DATABASE_URL and Firebase
// admin credentials, or against a throwaway database:
//
//   pnpm --filter @workspace/api-server exec tsx src/cli/purge-deleted-accounts.ts
//
// Prints a count only (no ids, no personal data).
async function main() {
  try {
    const count = await purgeDeletedAccounts();
    console.log(`anonymised ${count} account(s) deleted more than ${ACCOUNT_DELETION_GRACE_DAYS} days ago`);
  } finally {
    await pool.end();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((err: unknown) => {
    console.error("purge failed:", (err as { code?: string })?.code ?? (err as Error)?.message);
    process.exitCode = 1;
  });
}
