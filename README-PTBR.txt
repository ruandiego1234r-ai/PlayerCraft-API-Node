PLAYERCRAFT API — NODE.JS

Este pacote contém o servidor de contas PlayerCraft em Node.js/Express.
Ele é separado do Worker do Cloudflare e pode ser publicado no Netlify ou no Render.

IMPORTANTE
- No Render, use uma base PostgreSQL vazia ou uma nova base/branch do Neon para evitar conflito com tabelas antigas.
- Não coloque a URL do Neon nem segredos no GitHub.
- O serviço gratuito do Render pode dormir após um período sem uso; a primeira chamada pode demorar.
- O app Android ainda precisa receber a URL pública do Render em PLAYERCRAFT_API e ser reconstruído para usar este servidor.

ARQUIVOS
- server.js: API de cadastro/login e mensagens.
- package.json: dependências e comando npm start.
- render.yaml: configuração de implantação do Render.
- .env.example: exemplo local; NÃO publique um .env real.

PUBLICAR NO NETLIFY
- O Netlify Server usa o Netlify Database; não usa a variável DATABASE_URL do Render.
- Configure JWT_SECRET com pelo menos 32 caracteres no ambiente do servidor.
- O Netlify aplica as migrações de netlify/database/migrations/ durante o deploy.
- A rota /health retorna o estado do servidor sem consultar o banco.

PUBLICAR NO GITHUB PELO CELULAR
1. Crie um repositório novo chamado PlayerCraft-API-Node.
2. Envie os arquivos deste ZIP para a raiz do repositório (server.js, package.json, render.yaml, .env.example e este README).
3. Não envie nenhum arquivo .env real.

PUBLICAR NO RENDER
1. Entre no Render e escolha New > Web Service.
2. Conecte o repositório PlayerCraft-API-Node.
3. O render.yaml configura o serviço como Node.js, build `npm install` e start `npm start`.
4. Em Environment, adicione DATABASE_URL com a URL de conexão do Neon (use a URL pooled se o Neon fornecer).
5. Não compartilhe DATABASE_URL. Gere JWT_SECRET no Render com uma chave aleatória longa (mínimo 32 caracteres).
6. Depois que publicar, abra https://SUA-URL.onrender.com/health. Deve aparecer {"ok":true,"service":"PlayerCraft API"}.

DEPOIS DA PUBLICAÇÃO
O endereço do Render precisa ser colocado no app Android no valor de PLAYERCRAFT_API. Não substitua por URL do GitHub. A API usa:
POST /api/auth/register
POST /api/auth/login
GET /health

SEGURANÇA
- Use HTTPS.
- Configure os segredos somente nas variáveis de ambiente do serviço de hospedagem.
- Nunca envie senhas, tokens ou URL completa do banco no chat.
