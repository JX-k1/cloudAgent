import "dotenv/config";
import mysql from "mysql2/promise";

const pool = mysql.createPool({
  host: process.env.MYSQL_HOST || "127.0.0.1",
  port: Number(process.env.MYSQL_PORT || 3306),
  user: process.env.MYSQL_USER || "root",
  password: process.env.MYSQL_PASSWORD || "",
  database: process.env.MYSQL_DATABASE || "cloud_agent",
  dateStrings: true,
});

async function main() {
  const [devices] = await pool.query(
    `SELECT id, name, status, connector_version, kicad_version, last_seen_at
       FROM eda_devices ORDER BY last_seen_at DESC LIMIT 5`,
  );
  const [plans] = await pool.query(
    `SELECT id, project_id, channel, status, revision, backup_id, created_at,
            applied_at, expires_at, result_json
       FROM eda_plans ORDER BY created_at DESC LIMIT 10`,
  );
  const [messages] = await pool.query(
    `SELECT id, project_id, role, LEFT(content, 500) AS content, created_at
       FROM eda_chat_messages ORDER BY id DESC LIMIT 6`,
  );
  console.log(JSON.stringify({ devices, plans, messages }, null, 2));
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
