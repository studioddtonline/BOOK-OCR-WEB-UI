import { parseArgs } from "node:util";
import { loadConfig } from "../config.js";
import { LoginTokenStore } from "../auth/token-store.js";

const usage = \`使い方: npm run token -- <create|list|revoke> [オプション]
  create --name <名前> [--expires-in-days <日数>]
  list
  revoke --name <名前>

トークンは作成時に一度だけ表示されます。DBにはSHA-256ハッシュのみ保存します。\`;

let store: LoginTokenStore | undefined;
try {
  const config = loadConfig();
  store = new LoginTokenStore(config.auth.databasePath);
  const [command, ...args] = process.argv.slice(2);
  const parsed = parseArgs({
    args,
    options: { name: { type: "string" }, "expires-in-days": { type: "string" } },
    strict: true,
    allowPositionals: false,
  });
  const name = parsed.values.name;
  if (command === "list") {
    const rows = store.list();
    console.log(rows.length ? ["NAME STATUS CREATED EXPIRES LAST_USED", ...rows.map((r) =>
      [r.name, r.status, new Date(r.createdAt * 1000).toISOString(), r.expiresAt ? new Date(r.expiresAt * 1000).toISOString() : "-", r.lastUsedAt ? new Date(r.lastUsedAt * 1000).toISOString() : "-"].join("  "))].join("\\n") : "(トークンはありません)");
  } else if (command === "revoke") {
    if (!name) throw new Error("--name が必要です");
    if (!store.revoke(name)) throw new Error("有効なトークンが見つかりません");
    console.log("失効しました: " + name);
  } else if (command === "create") {
    if (!name) throw new Error("--name が必要です");
    const expiry = parsed.values["expires-in-days"] === undefined ? undefined : Number(parsed.values["expires-in-days"]);
    const result = store.create({ name, ...(expiry === undefined ? {} : { expiresInDays: expiry }) });
    console.log("作成しました: " + result.record.name);
    console.log("このトークンは今回だけ表示されます。安全な場所に保存してください:");
    console.log(result.token);
  } else {
    console.log(usage);
    process.exitCode = command ? 2 : 0;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Token command failed");
  console.error(usage);
  process.exitCode = 1;
} finally {
  store?.close();
}