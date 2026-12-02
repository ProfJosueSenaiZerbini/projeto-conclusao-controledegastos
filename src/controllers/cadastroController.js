const prisma = require('../prisma');
const { enviarEmail } = require('../email');
const { gerarToken, hashDoToken, urlDoSite, buscarTokenValido } = require('../tokens');

// ---- CONFIRMAR O E-MAIL DO CADASTRO ----
//
// Sem esta etapa, qualquer um criava conta com "fulano@naoexiste.com" ou
// com o e-mail de outra pessoa. Agora a conta nasce "não confirmada" e só
// pode entrar depois que alguém com acesso àquela caixa clica no link.
//
// São dois tokens por cadastro, com papéis diferentes:
//
//   confirmar_cadastro  -> vai no link do E-MAIL. Quem clica prova que é
//                          dono da caixa. Uso único, vale PRAZO_MINUTOS.
//   acompanhar_cadastro -> fica com a TELA que está esperando. Serve só
//                          para perguntar "já confirmou?" e pedir reenvio.
//                          Não confirma nada: quem tem só ele não prova
//                          ser dono do e-mail.
//
// Separar os dois é o que deixa a tela de espera perguntar a situação sem
// precisar do token do e-mail (que ela não tem, e não pode ter).

const TIPO_CONFIRMAR = 'confirmar_cadastro';
const TIPO_ACOMPANHAR = 'acompanhar_cadastro';
const PRAZO_MINUTOS = 60;
const PRAZO_ACOMPANHAR_HORAS = 24;
// Intervalo mínimo entre dois reenvios. Sem ele, um clique repetido (ou
// um script) dispararia dezenas de e-mails para a mesma caixa.
const ESPERA_REENVIO_SEGUNDOS = 60;

// Contas cujo ÚLTIMO envio falhou (SMTP fora do ar, endereço recusado...).
//
// O envio acontece em segundo plano (ver enviarLinkDeConfirmacao), então a
// resposta do cadastro já saiu quando a falha aparece. Guardar aqui deixa
// a tela de espera descobrir na próxima consulta e avisar a pessoa, em vez
// de ela esperar para sempre um e-mail que nunca saiu.
//
// Fica na memória do servidor: se ele reiniciar, a marca some. O pior caso
// é a tela não mostrar o aviso — a pessoa ainda tem o botão de reenviar.
const falhasDeEnvio = new Set();

const minutosAte = (data) => new Date(Date.now() + data * 60 * 1000);

// Cria um link de confirmação novo e cancela os anteriores (só o mais
// recente vale, igual ao "esqueci a senha"). Recebe o `cliente` para
// funcionar dentro de uma transação. Devolve o token e o prazo.
async function novoLinkDeConfirmacao(cliente, id_usuario) {
  const token = gerarToken();
  const expira_em = minutosAte(PRAZO_MINUTOS);

  await cliente.tokenUsuario.updateMany({
    where: { id_usuario, tipo: TIPO_CONFIRMAR, usado_em: null },
    data: { usado_em: new Date() },
  });
  await cliente.tokenUsuario.create({
    data: { token_hash: hashDoToken(token), tipo: TIPO_CONFIRMAR, expira_em, id_usuario },
  });

  return { token, expira_em };
}

// Token da tela de espera. Os antigos NÃO são cancelados: a pessoa pode
// estar esperando em duas abas (ou ter entrado pelo login em outra), e
// todas devem continuar recebendo a resposta.
async function novoAcompanhamento(cliente, id_usuario) {
  const token = gerarToken();
  await cliente.tokenUsuario.create({
    data: {
      token_hash: hashDoToken(token),
      tipo: TIPO_ACOMPANHAR,
      expira_em: minutosAte(PRAZO_ACOMPANHAR_HORAS * 60),
      id_usuario,
    },
  });
  return token;
}

// Manda o e-mail SEM travar a resposta: o servidor de e-mail pode levar
// vários segundos (ver o comentário em emailController.js). Se falhar,
// marca a conta para a tela de espera avisar.
function enviarLinkDeConfirmacao(usuario, token) {
  falhasDeEnvio.delete(usuario.id_usuario);

  const link = `${urlDoSite()}/confirmar-cadastro?token=${token}`;

  enviarEmail({
    para: usuario.email,
    assunto: 'Verdanz — confirme seu e-mail para ativar a conta',
    texto:
      `Olá, ${usuario.nome_usuario}!\n\n` +
      `Falta só um passo para ativar sua conta no Verdanz.\n` +
      `Clique no link abaixo para confirmar seu e-mail. Ele vale por ${PRAZO_MINUTOS} minutos:\n\n` +
      `${link}\n\n` +
      `Se você não criou uma conta no Verdanz, ignore esta mensagem: ` +
      `sem a confirmação, ninguém consegue usar este endereço.`,
  }).catch((erro) => {
    falhasDeEnvio.add(usuario.id_usuario);
    console.error('Falha ao enviar o e-mail de confirmação do cadastro:', erro);
  });
}

// Quantos segundos faltam para poder reenviar. Mandar a CONTAGEM (e não a
// hora) evita depender do relógio do computador da pessoa estar certo.
async function segundosParaReenviar(id_usuario) {
  const ultimo = await prisma.tokenUsuario.findFirst({
    where: { id_usuario, tipo: TIPO_CONFIRMAR },
    orderBy: { data_criacao: 'desc' },
    select: { data_criacao: true },
  });
  if (!ultimo) return 0;
  const passados = (Date.now() - ultimo.data_criacao.getTime()) / 1000;
  return Math.max(0, Math.ceil(ESPERA_REENVIO_SEGUNDOS - passados));
}

// Busca a conta a partir do token da tela de espera. null = token inválido,
// vencido, ou a conta não existe mais (o cadastro foi refeito do zero).
async function contaAcompanhada(acompanhar) {
  const registro = await buscarTokenValido(prisma, acompanhar, TIPO_ACOMPANHAR);
  if (!registro) return null;
  return prisma.usuario.findUnique({
    where: { id_usuario: registro.id_usuario },
    select: { id_usuario: true, nome_usuario: true, email: true, email_confirmado_em: true },
  });
}

const cadastroPerdido = {
  situacao: 'invalido',
  erro: 'Este cadastro não está mais esperando confirmação. Se o link expirou há muito tempo, ou se você refez o cadastro, crie a conta de novo.',
};

// POST /api/usuario/cadastro/situacao   { acompanhar }
//
// A tela de espera chama a cada poucos segundos. Responde:
//   confirmado -> a pessoa clicou no link; a tela leva para o login
//   pendente   -> ainda não clicou (e diz se o envio falhou)
//   expirado   -> o link venceu sem ser usado; dá para pedir outro
//   invalido   -> não há mais o que esperar (404)
async function situacao(req, res) {
  try {
    const usuario = await contaAcompanhada(req.body?.acompanhar);
    if (!usuario) return res.status(404).json(cadastroPerdido);

    if (usuario.email_confirmado_em) {
      return res.json({ situacao: 'confirmado', email: usuario.email });
    }

    const link = await prisma.tokenUsuario.findFirst({
      where: { id_usuario: usuario.id_usuario, tipo: TIPO_CONFIRMAR, usado_em: null },
      orderBy: { data_criacao: 'desc' },
      select: { expira_em: true },
    });

    const reenviar_em_segundos = await segundosParaReenviar(usuario.id_usuario);

    if (!link || link.expira_em < new Date()) {
      return res.json({ situacao: 'expirado', email: usuario.email, reenviar_em_segundos });
    }

    res.json({
      situacao: 'pendente',
      email: usuario.email,
      expira_em: link.expira_em,
      falha_envio: falhasDeEnvio.has(usuario.id_usuario),
      reenviar_em_segundos,
    });
  } catch (erro) {
    console.error(erro);
    res.status(500).json({ erro: 'Erro ao consultar a confirmação do cadastro' });
  }
}

// POST /api/usuario/cadastro/reenviar   { acompanhar }
async function reenviar(req, res) {
  try {
    const usuario = await contaAcompanhada(req.body?.acompanhar);
    if (!usuario) return res.status(404).json(cadastroPerdido);

    if (usuario.email_confirmado_em) {
      return res.json({ situacao: 'confirmado', email: usuario.email });
    }

    const espera = await segundosParaReenviar(usuario.id_usuario);
    if (espera > 0) {
      return res.status(429).json({
        erro: `Aguarde ${espera} segundos para pedir outro e-mail.`,
        reenviar_em_segundos: espera,
      });
    }

    const { token, expira_em } = await prisma.$transaction((tx) => novoLinkDeConfirmacao(tx, usuario.id_usuario));
    enviarLinkDeConfirmacao(usuario, token);

    res.json({
      situacao: 'pendente',
      mensagem: `Enviamos um link novo para ${usuario.email}. Os links anteriores não valem mais.`,
      email: usuario.email,
      expira_em,
      reenviar_em_segundos: ESPERA_REENVIO_SEGUNDOS,
    });
  } catch (erro) {
    console.error(erro);
    res.status(500).json({ erro: 'Erro ao reenviar o e-mail de confirmação' });
  }
}

// POST /api/usuario/cadastro/confirmar   { token }
//
// Chamada pela tela que abre ao clicar no link do e-mail. Pública de
// propósito: o link pode ser aberto no celular, sem sessão nenhuma.
async function confirmar(req, res) {
  try {
    const token = req.body?.token;
    if (typeof token !== 'string' || token.length < 20) {
      return res.status(400).json({ erro: 'Link incompleto. Abra de novo o link do e-mail.' });
    }

    const resultado = await prisma.$transaction(async (tx) => {
      const registro = await tx.tokenUsuario.findUnique({
        where: { token_hash: hashDoToken(token) },
        include: { usuario: { select: { id_usuario: true, nome_usuario: true, email: true, email_confirmado_em: true } } },
      });

      if (!registro || registro.tipo !== TIPO_CONFIRMAR) return { ok: false };

      // Clicou duas vezes no mesmo link (ou o leitor de e-mail abriu antes)?
      // A conta já está confirmada: mostra sucesso de novo, sem erro.
      if (registro.usuario.email_confirmado_em) {
        return { ok: true, usuario: registro.usuario, jaConfirmada: true };
      }

      if (registro.usado_em) return { ok: false, motivo: 'substituido' };
      if (registro.expira_em < new Date()) return { ok: false, motivo: 'expirado' };

      // O `usado_em: null` no filtro é a trava contra dois cliques ao
      // mesmo tempo: só UMA das requisições consegue marcar o token.
      const marcado = await tx.tokenUsuario.updateMany({
        where: { id_token: registro.id_token, usado_em: null },
        data: { usado_em: new Date() },
      });
      if (marcado.count !== 1) return { ok: false, motivo: 'substituido' };

      await tx.usuario.update({
        where: { id_usuario: registro.id_usuario },
        data: { email_confirmado_em: new Date() },
      });

      return { ok: true, usuario: registro.usuario };
    });

    if (!resultado.ok) {
      const motivos = {
        expirado: 'Este link expirou. Volte à tela do cadastro e peça um novo e-mail, ou tente entrar com seu e-mail e senha para receber outro link.',
        substituido: 'Este link foi trocado por um mais novo. Use o link do e-mail mais recente que enviamos.',
      };
      return res.status(400).json({
        erro: motivos[resultado.motivo] || 'Este link de confirmação é inválido. Confira se copiou o endereço inteiro.',
      });
    }

    falhasDeEnvio.delete(resultado.usuario.id_usuario);

    res.json({
      mensagem: 'Conta criada com sucesso',
      nome: resultado.usuario.nome_usuario,
      email: resultado.usuario.email,
      ja_confirmada: Boolean(resultado.jaConfirmada),
    });
  } catch (erro) {
    console.error(erro);
    res.status(500).json({ erro: 'Erro ao confirmar o e-mail' });
  }
}

module.exports = {
  // Usados pelo usuarioController (cadastro e login)
  novoLinkDeConfirmacao,
  novoAcompanhamento,
  enviarLinkDeConfirmacao,
  ESPERA_REENVIO_SEGUNDOS,
  // Rotas
  situacao,
  reenviar,
  confirmar,
};
