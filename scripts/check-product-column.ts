import { loadConfig } from "../src/config";
import { initMySQL, getPool, closeMySQL } from "../src/db/connection";
import { ensureEdaProjectTables } from "../src/db/edaProjects";

const config = loadConfig();
await initMySQL(config.mysql);
await ensureEdaProjectTables();

const [cols] = await getPool().query("SHOW COLUMNS FROM eda_projects");
const names = (cols as Array<{ Field: string }>).map((col) => col.Field);
console.log("product_id column:", names.includes("product_id"));
await closeMySQL();
