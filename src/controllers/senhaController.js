const bcrypt = require('bcrypt');
const prisma = require('../prisma');
const { enviarEmail } = require('../email');
const { gerarToken, hashDoToken, urlDoSite, buscarTokenValido } = require('../tokens');
const { normalizarEmail, emailValido } = require('../validacaoEmail');

// ---- ESQUECI A SENHA ----
//
// O fluxo tem duas etapas:
//   1. A pessoa informa o e-mail e recebe um link com um token.
//   2. Abrindo o link, ela escolhe a senha nova e o token é conferido.
//
// O token é um número aleatório enorme, guardado na tabela token_usuario.
// Guardar no banco (e não só dentro de um JWT) permite:
// - Uso único de verdade: depois de usado, o token é marcado e não serve mais.
// - Cancelar links antigos: pedir um link novo invalida os anteriores.
//
// O banco guarda só o HASH do token (SHA-256). O token de verdade existe
// apenas no link do e-mail. Se alguém copiar o banco, não consegue usar
// nenhum link — é a mesma ideia do hash da senha.

const TIPO = 'redefinir_senha';
const PRAZO_MINUTOS = 30;

const linkInvalido = { erro: 'Este link é inválido ou expirou. Peça um novo.' };

// Parte "lenta" do pedido: gerar o token, gravar e mandar o e-mail.
async function processarPedido(email) {
  const usuario = await prisma.usuario.findUnique({ where: { email } });
  if (!usuario) return;

  const token = gerarToken();

  await prisma.$transaction([
    // Pediu um link novo? Os anteriores deixam de valer. Assim só o
    // e-mail mais recente funciona, e links esquecidos na caixa de
    // entrada não ficam abertos por aí.
    prisma.tokenUsuario.updateMany({
      where: { id_usuario: usuario.id_usuario, tipo: TIPO, usado_em: null },
      data: { usado_em: new Date() },
    }),
    prisma.tokenUsuario.create({
      data: {
        token_hash: hashDoToken(token),
        tipo: TIPO,
        expira_em: new Date(Date.now() + PRAZO_MINUTOS * 60 * 1000),
        id_usuario: usuario.id_usuario,
      },
    }),
  ]);

  const link = `${urlDoSite()}/redefinir-senha?token=${token}`;

  await enviarEmail({
    para: usuario.email,
    assunto: 'Verdanz — redefinir sua senha',
    texto:
      `Olá, ${usuario.nome_usuario}!\n\n` +
      `Recebemos um pedido para criar uma senha nova na sua conta do Verdanz.\n` +
      `Clique no link abaixo. Ele vale por ${PRAZO_MINUTOS} minutos:\n\n` +
      `${link}\n\n` +
      `Se não foi você, é só ignorar: sua senha continua a mesma.`,
  });
}

// POST /api/usuario/esqueci-senha
async function esqueciSenha(req, res) {
  const email = normalizarEmail(req.body?.email);

  if (!emailValido(email)) {
    return res.status(400).json({ erro: 'Informe um e-mail válido.' });
  }

  // Sem `await` de propósito: a resposta sai na hora, exista o e-mail
  // ou não. Se esperássemos o banco e o envio, a resposta demoraria mais
  // só quando o e-mail existe — e o tempo entregaria essa informação.
  processarPedido(email).catch((erro) => {
    console.error('Falha ao processar pedido de redefinição de senha:', erro);
  });

  // Mesma resposta para e-mail cadastrado ou não, pelo mesmo motivo do
  // login: não revelar quais e-mails existem no sistema.
  res.json({
    mensagem: 'Se esse e-mail estiver cadastrado, você vai receber um link para criar uma senha nova.',
  });
}

// POST /api/usuario/redefinir-senha/verificar
// Chamado assim que a tela do link abre. Se o link já não vale, a tela
// nem mostra os campos: não adianta digitar uma senha que vai ser recusada.
async function verificarToken(req, res) {
  try {
    const registro = await buscarTokenValido(prisma, req.body?.token, TIPO);

    if (!registro) {
      return res.status(400).json(linkInvalido);
    }

    res.json({ valido: true });
  } catch (erro) {
    console.error(erro);
    res.status(500).json({ erro: 'Erro ao verificar o link' });
  }
}

// POST /api/usuario/redefinir-senha
async function redefinirSenha(req, res) {
  try {
    const { token, senha } = req.body || {};

    if (!token || !senha) {
      return res.status(400).json({ erro: 'Token e nova senha são obrigatórios' });
    }

    if (typeof senha !== 'string' || senha.length < 6) {
      return res.status(400).json({ erro: 'A senha deve ter no mínimo 6 caracteres' });
    }

    const senhaHash = await bcrypt.hash(senha, 10);

    // Tudo numa operação só: marcar o token como usado e trocar a senha.
    // Se uma parte falhar, nada é gravado.
    const trocou = await prisma.$transaction(async (tx) => {
      const registro = await buscarTokenValido(tx, token, TIPO);
      if (!registro) return false;

      // O `usado_em: null` no filtro é a trava contra dois cliques ao
      // mesmo tempo: só UMA das requisições consegue marcar o token.
      // A outra recebe count 0 e é recusada.
      const marcado = await tx.tokenUsuario.updateMany({
        where: { id_token: registro.id_token, usado_em: null },
        data: { usado_em: new Date() },
      });
      if (marcado.count !== 1) return false;

      await tx.usuario.update({
        where: { id_usuario: registro.id_usuario },
        data: { senha: senhaHash },
      });

      // Abrir o link que chegou na caixa já prova que a pessoa é dona do
      // e-mail. Se o cadastro ainda não estava confirmado, fica agora:
      // não faria sentido trocar a senha e continuar sem conseguir entrar.
      await tx.usuario.updateMany({
        where: { id_usuario: registro.id_usuario, email_confirmado_em: null },
        data: { email_confirmado_em: new Date() },
      });

      // Trocar a senha cancela os pedidos de troca de e-mail e de exclusão
      // que estiverem abertos. É o que o e-mail de aviso da troca de e-mail
      // promete: se alguém descobriu a senha e pediu para levar a conta para
      // o e-mail dele, a senha nova derruba o link que ele recebeu.
      await tx.tokenUsuario.updateMany({
        where: {
          id_usuario: registro.id_usuario,
          tipo: { in: ['trocar_email', 'excluir_conta'] },
          usado_em: null,
        },
        data: { usado_em: new Date() },
      });

      return true;
    });

    if (!trocou) {
      return res.status(400).json(linkInvalido);
    }

    res.json({ mensagem: 'Senha alterada com sucesso' });
  } catch (erro) {
    console.error(erro);
    res.status(500).json({ erro: 'Erro ao redefinir a senha' });
  }
}

module.exports = {
  esqueciSenha,
  verificarToken,
  redefinirSenha,
};
