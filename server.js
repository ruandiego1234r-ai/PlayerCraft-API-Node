import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import pg from "pg";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";

const DATABASE_URL = process.env.DATABASE_URL;
const JWT_SECRET = process.env.JWT_SECRET;
if (!DATABASE_URL) throw new Error("Configure DATABASE_URL para iniciar a API.");
if (!JWT_SECRET || JWT_SECRET.length < 32) {
  throw new Error("Configure JWT_SECRET com pelo menos 32 caracteres para iniciar a API.");
}
const { Pool } = pg;
const app = express();
app.set("trust proxy", 1);
app.use(helmet({ crossOriginResourcePolicy: false }));
app.use(cors({ origin: process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(",") : true }));
app.use(express.json({ limit: "1mb" }));
app.use("/api/auth", rateLimit({ windowMs: 15*60*1000, max: 40, standardHeaders: true, legacyHeaders: false }));
const pool = new Pool({ connectionString: DATABASE_URL, ssl: process.env.PGSSL === "false" ? false : { rejectUnauthorized: false }, connectionTimeoutMillis: 5000 });
async function init() {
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
function tokenFor(user) { return jwt.sign({ sub: String(user.id), username: user.username }, JWT_SECRET, { expiresIn: "30d", issuer: "playercraft-api" }); }
function auth(req,res,next) {
 const h=req.headers.authorization||"", token=h.startsWith("Bearer ")?h.slice(7):"";
 try { req.user=jwt.verify(token,JWT_SECRET,{issuer:"playercraft-api"}); next(); }
 catch { res.status(401).json({error:"Sessão inválida. Entre novamente."}); }
}
function publicUser(u) { return { id: String(u.id).padStart(8,"0"), username:u.username }; }
app.get("/health",(_,res)=>res.json({ok:true,service:"PlayerCraft API"}));
app.post("/api/auth/register", async (req,res)=>{
 try {
  let username=String(req.body.username||"").trim().replace(/\s+/g," ");
  let password=String(req.body.password||"");
  if(username.length<3||username.length>24||!/^[\p{L}\p{N}_ .-]+$/u.test(username)) return res.status(400).json({error:"Nome deve ter 3 a 24 caracteres e usar letras, números, espaço, _ . -"});
  if(password.length<8) return res.status(400).json({error:"Use uma senha com pelo menos 8 caracteres."});
  const key=username.toLocaleLowerCase("pt-BR");
  const hash=await bcrypt.hash(password,12);
  const r=await pool.query("INSERT INTO users(username,username_key,password_hash) VALUES($1,$2,$3) RETURNING id,username", [username,key,hash]);
  const user=r.rows[0]; res.status(201).json({user:publicUser(user),token:tokenFor(user)});
 } catch(e) {
  if(e.code==="23505") return res.status(409).json({error:"Esse nome de usuário já está cadastrado."});
  console.error(e); res.status(500).json({error:"Não foi possível criar a conta."});
 }
});
app.post("/api/auth/login",async(req,res)=>{
 try {
  const key=String(req.body.username||"").trim().toLocaleLowerCase("pt-BR");
  const password=String(req.body.password||"");
  const r=await pool.query("SELECT id,username,password_hash FROM users WHERE username_key=$1",[key]);
  const u=r.rows[0];
  if(!u||!await bcrypt.compare(password,u.password_hash)) return res.status(401).json({error:"Nome de usuário ou senha incorretos."});
  res.json({user:publicUser(u),token:tokenFor(u)});
 } catch(e){console.error(e);res.status(500).json({error:"Falha ao entrar."});}
});
app.get("/api/me",auth,async(req,res)=>{
 const r=await pool.query("SELECT id,username FROM users WHERE id=$1",[req.user.sub]);
 if(!r.rowCount)return res.status(404).json({error:"Conta não encontrada."});
 res.json({user:publicUser(r.rows[0])});
});
app.get("/api/users/:id",auth,async(req,res)=>{
 const id=String(req.params.id).replace(/\D/g,"");
 if(!id)return res.status(400).json({error:"ID inválido."});
 const r=await pool.query("SELECT id,username FROM users WHERE id=$1",[id]);
 if(!r.rowCount)return res.status(404).json({error:"Usuário não encontrado."});
 res.json({user:publicUser(r.rows[0])});
});
app.get("/api/messages/:otherId",auth,async(req,res)=>{
 const other=String(req.params.otherId).replace(/\D/g,"");
 const limit=Math.min(100,Math.max(1,Number(req.query.limit)||50));
 const r=await pool.query(`SELECT id,sender_id,recipient_id,message,created_at FROM messages
 WHERE (sender_id=$1 AND recipient_id=$2) OR (sender_id=$2 AND recipient_id=$1)
 ORDER BY created_at DESC LIMIT $3`,[req.user.sub,other,limit]);
 res.json({messages:r.rows.reverse().map(m=>({id:m.id,fromId:String(m.sender_id),toId:String(m.recipient_id),text:m.message,createdAt:m.created_at}))});
});
app.post("/api/messages",auth,async(req,res)=>{
 const to=String(req.body.toId||"").replace(/\D/g,""), message=String(req.body.text||"").trim();
 if(!to||to===String(req.user.sub))return res.status(400).json({error:"Destinatário inválido."});
 if(!message||message.length>2000)return res.status(400).json({error:"Mensagem deve ter de 1 a 2000 caracteres."});
 const recipient=await pool.query("SELECT id FROM users WHERE id=$1",[to]);
 if(!recipient.rowCount)return res.status(404).json({error:"Destinatário não encontrado."});
 const id=crypto.randomUUID();
 const r=await pool.query("INSERT INTO messages(id,sender_id,recipient_id,message) VALUES($1,$2,$3,$4) RETURNING created_at",[id,req.user.sub,to,message]);
 res.status(201).json({message:{id,fromId:String(req.user.sub),toId:to,text:message,createdAt:r.rows[0].created_at}});
});
app.delete("/api/messages/:id",auth,async(req,res)=>{
 const r=await pool.query("DELETE FROM messages WHERE id=$1 AND sender_id=$2 RETURNING id",[req.params.id,req.user.sub]);
 if(!r.rowCount)return res.status(404).json({error:"Mensagem não encontrada ou não pertence a você."});
 res.json({ok:true});
});

export { app, init };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await init();
  const port = Number(process.env.PORT || 8080);
  app.listen(port, "0.0.0.0", () => console.log("PlayerCraft API ativa na porta " + port));
}
