/** `node:sqlite` shipped as a built-in in this version. */
export const NODE_SQLITE_MIN = "22.13.0";

export function nodeSupportsSqlite(version = process.versions.node): boolean {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  return major > 22 || (major === 22 && minor >= 13);
}

export function nodeSqliteRequiredMessage(version = process.version): string {
  return `This command needs Node ${NODE_SQLITE_MIN} or newer for node:sqlite. This runtime is ${version}.`;
}

export function assertNodeSqlite(): void {
  if (!nodeSupportsSqlite()) throw new Error(nodeSqliteRequiredMessage());
}

/** Load `node:sqlite` only when a command uses it. A static import crashes Node 20 at startup. */
export async function importNodeSqlite(): Promise<typeof import("node:sqlite")> {
  assertNodeSqlite();
  try {
    return await import("node:sqlite");
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String(error.code) : "";
    const message = error instanceof Error ? error.message : String(error);
    if (code === "ERR_UNKNOWN_BUILTIN_MODULE" || /node:sqlite|built-in module/i.test(message)) {
      throw new Error(nodeSqliteRequiredMessage());
    }
    throw error;
  }
}
