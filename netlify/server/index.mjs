import { createServer } from "node:http";
import { app, init } from "../../server.js";

await init();

export default createServer(app);
