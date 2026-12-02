import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import pg from "pg";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";

async function init(pool) {
 await pool.query(`
 CREATE SEQUENCE IF NOT EXISTS playercraft_user_id_seq START 1;
 CREATE TABLE IF NOT EXISTS users (
  id BIGINT PRIMARY KEY DEFAULT nextval('playercraft_user_id_seq'),
  username VARCHAR(24) NOT NULL,
  username_key VARCHAR(24) NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
 );
 CREATE TABLE IF NOT EXISTS messages (
  id UUID PRIMARY KEY,
  sender_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at TIMESTAMPTZ
 );
 CREATE INDEX IF NOT EXISTS messages_pair_idx ON messages(sender_id, recipient_id, created_at);
 `);
}

function publicUser(u) { return { id: String(u.id).padStart(8,"0"), username:u.username }; }

function databaseError(res, error, message) {
  console.error("Falha no banco de dados:", error.cause?.code ?? error.code ?? error.name);
  res.status(500).json({error:message});
}

function asyncRoute(handler) {
  return async (req, res) => {
    try { await handler(req, res); }
    catch (error) { databaseError(res, error, "Não foi possível concluir a operação."); }
  };
}

export function createApp(query) {
  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret || jwtSecret.length < 32) {
    throw new Error("Configure JWT_SECRET com pelo menos 32 caracteres para iniciar a API.");
  }
  const app = express();
  app.set("trust proxy", 1);
  app.use(helmet({ crossOriginResourcePolicy: false }));
  app.use(cors({ origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(",") : true }));
  app.use(express.json({ limit: "1mb" }));
  app.use("/api/auth", rateLimit({ windowMs: 15*60*1000, max: 40, standardHeaders: true, legacyHeaders: false }));

  function tokenFor(user) { return jwt.sign({ sub: String(user.id), username: user.username }, jwtSecret, { expiresIn: "30d", issuer: "playercraft-api" }); }
  function auth(req,res,next) {
    const header=req.headers.authorization||"", token=header.startsWith("Bearer ")?header.slice(7):"";
    try { req.user=jwt.verify(token,jwtSecret,{issuer:"playercraft-api"}); next(); }
    catch { res.status(401).json({error:"Sessão inválida. Entre novamente."}); }
  }

  app.get("/health",(_,res)=>res.json({ok:true,service:"PlayerCraft API"}));
  app.post("/api/auth/register", async (req,res)=>{
    try {
      const username=String(req.body.username||"").trim().replace(/\s+/g," ");
      const password=String(req.body.password||"");
      if(username.length<3||username.length>24||!/^[\p{L}\p{N}_ .-]+$/u.test(username)) return res.status(400).json({error:"Nome deve ter 3 a 24 caracteres e usar letras, números, espaço, _ . -"});
      if(password.length<8) return res.status(400).json({error:"Use uma senha com pelo menos 8 caracteres."});
      const key=username.toLocaleLowerCase("pt-BR");
      const hash=await bcrypt.hash(password,12);
      const result=await query(sql`INSERT INTO users(username,username_key,password_hash) VALUES(${username},${key},${hash}) RETURNING id,username`);
      const user=result.rows[0]; res.status(201).json({user:publicUser(user),token:tokenFor(user)});
    } catch(error) {
      if((error.cause?.code ?? error.code)==="23505") return res.status(409).json({error:"Esse nome de usuário já está cadastrado."});
      databaseError(res, error, "Não foi possível criar a conta.");
    }
  });
  app.post("/api/auth/login",async(req,res)=>{
    try {
      const key=String(req.body.username||"").trim().toLocaleLowerCase("pt-BR");
      const password=String(req.body.password||"");
      const result=await query(sql`SELECT id,username,password_hash FROM users WHERE username_key=${key}`);
      const user=result.rows[0];
      if(!user||!await bcrypt.compare(password,user.password_hash)) return res.status(401).json({error:"Nome de usuário ou senha incorretos."});
      res.json({user:publicUser(user),token:tokenFor(user)});
    } catch(error){databaseError(res, error, "Falha ao entrar.");}
  });
  app.get("/api/me",auth,asyncRoute(async(req,res)=>{
    const result=await query(sql`SELECT id,username FROM users WHERE id=${req.user.sub}`);
    if(!result.rowCount)return res.status(404).json({error:"Conta não encontrada."});
    res.json({user:publicUser(result.rows[0])});
  }));
  app.get("/api/users/:id",auth,asyncRoute(async(req,res)=>{
    const id=String(req.params.id).replace(/\D/g,"");
    if(!id)return res.status(400).json({error:"ID inválido."});
    const result=await query(sql`SELECT id,username FROM users WHERE id=${id}`);
    if(!result.rowCount)return res.status(404).json({error:"Usuário não encontrado."});
    res.json({user:publicUser(result.rows[0])});
  }));
  app.get("/api/messages/:otherId",auth,asyncRoute(async(req,res)=>{
    const other=String(req.params.otherId).replace(/\D/g,"");
    const limit=Math.min(100,Math.max(1,Number(req.query.limit)||50));
    const result=await query(sql`SELECT id,sender_id,recipient_id,message,created_at FROM messages
      WHERE (sender_id=${req.user.sub} AND recipient_id=${other}) OR (sender_id=${other} AND recipient_id=${req.user.sub})
      ORDER BY created_at DESC LIMIT ${limit}`);
    res.json({messages:result.rows.reverse().map(message=>({id:message.id,fromId:String(message.sender_id),toId:String(message.recipient_id),text:message.message,createdAt:new Date(message.created_at)}))});
  }));
  app.post("/api/messages",auth,asyncRoute(async(req,res)=>{
    const to=String(req.body.toId||"").replace(/\D/g,""), message=String(req.body.text||"").trim();
    if(!to||to===String(req.user.sub))return res.status(400).json({error:"Destinatário inválido."});
    if(!message||message.length>2000)return res.status(400).json({error:"Mensagem deve ter de 1 a 2000 caracteres."});
    const recipient=await query(sql`SELECT id FROM users WHERE id=${to}`);
    if(!recipient.rowCount)return res.status(404).json({error:"Destinatário não encontrado."});
    const id=crypto.randomUUID();
    const result=await query(sql`INSERT INTO messages(id,sender_id,recipient_id,message) VALUES(${id},${req.user.sub},${to},${message}) RETURNING created_at`);
    res.status(201).json({message:{id,fromId:String(req.user.sub),toId:to,text:message,createdAt:new Date(result.rows[0].created_at)}});
  }));
  app.delete("/api/messages/:id",auth,asyncRoute(async(req,res)=>{
    const result=await query(sql`DELETE FROM messages WHERE id=${req.params.id} AND sender_id=${req.user.sub} RETURNING id`);
    if(!result.rowCount)return res.status(404).json({error:"Mensagem não encontrada ou não pertence a você."});
    res.json({ok:true});
  }));

  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("Configure DATABASE_URL para iniciar a API.");
  const pool = new pg.Pool({ connectionString, ssl: process.env.PGSSL === "false" ? false : { rejectUnauthorized: false }, connectionTimeoutMillis: 5000 });
  const db = drizzle({ client: pool });
  const app = createApp(statement => db.execute(statement));
  await init(pool);
  const port = Number(process.env.PORT || 8080);
  app.listen(port, "0.0.0.0", () => console.log("PlayerCraft API ativa na porta " + port));
}
