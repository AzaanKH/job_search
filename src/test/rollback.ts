import { getDb } from "@/lib/db";

/** Use with beforeEach to keep suite fixtures and undo each test's edits. */
export function rollbackAfterTest() {
  const db = getDb();
  db.exec("SAVEPOINT test_case");
  return () => {
    db.exec("ROLLBACK TO test_case; RELEASE test_case");
  };
}
