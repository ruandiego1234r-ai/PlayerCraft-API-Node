import { createServer } from "node:http";
import { getDatabase } from "@netlify/database";
import { drizzle } from "drizzle-orm/netlify-db";
import { createApp } from "../../server.js";

let db;
const app = createApp(statement => {
  db ??= drizzle({ client: getDatabase() });
  return db.execute(statement);
});

export default createServer(app);
