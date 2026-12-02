// Telas de acesso: entrar, criar conta (e a espera da confirmação),
// confirmar o cadastro, esqueci a senha, redefinir a senha e confirmar e-mail. Cada tela diz quem é em <body data-pagina="...">, e
// este arquivo liga só a parte dela.
//
// A validação feita aqui é só conforto: responde na hora, sem ir até o
// servidor. A validação que VALE é a do servidor, porque o navegador pode
// ser burlado.

const el = (id) => document.getElementById(id);
const PAGINA_DE_ACESSO = document.body.dataset.pagina;

// Mesma regra do servidor (src/validacaoEmail.js): sem espaços, domínio com
// ponto e TLD de 2+ letras, sem pontos duplicados.
function emailValido(email) {
  return (
    /^[a-z0-9._%+-]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(email) &&
    !email.includes('..') &&
    !/^\.|\.@/.test(email) &&
    email.length <= 100
  );
}

// Recado fixo acima do formulário (erro ou sucesso).
function mostrarRecado(tipo, texto) {
  el('recado').innerHTML = texto ? recado(tipo, esc(texto)) : '';
}

// Botão do olho: mostra ou esconde a senha digitada. Quem digita devagar,
// ou no celular, erra menos quando pode conferir o que escreveu.
document.querySelectorAll('[data-olho]').forEach((botao) => {
  botao.addEventListener('click', () => {
    const campo = el(botao.dataset.olho);
    const mostrando = campo.type === 'text';
    campo.type = mostrando ? 'password' : 'text';
    botao.setAttribute('aria-label', mostrando ? 'Mostrar a senha' : 'Esconder a senha');
    botao.setAttribute('aria-pressed', String(!mostrando));
    botao.querySelector('i').className = mostrando ? 'fa-regular fa-eye' : 'fa-regular fa-eye-slash';
  });
});

// Depois de entrar: quem ainda não escolheu perfil passa pela pesquisa.
function irParaDentro() {
  window.location.href = PerfisSalvos.ler().length > 0 ? '/inicio' : '/perfil';
}

// ---- CADASTRO ESPERANDO CONFIRMAÇÃO ----
//
// Depois de criar a conta, a tela guarda o token de acompanhamento (o que
// pergunta "já confirmou?") no sessionStorage. Ele sobrevive a um F5, mas
// some ao fechar a aba — e quem fechar a aba ainda volta pelo login, que
// devolve um token novo.
const CadastroPendente = {
  chave: 'verdanz_cadastro_pendente',
  salvar(dados) {
    sessionStorage.setItem(this.chave, JSON.stringify(dados));
  },
  ler() {
    try {
      return JSON.parse(sessionStorage.getItem(this.chave));
    } catch (e) {
      return null;
    }
  },
  limpar() {
    sessionStorage.removeItem(this.chave);
  },
};

// A aba do link avisa as outras abas DESTE navegador na hora, por esses
// dois caminhos. Em outro aparelho (abriu o e-mail no celular), quem
// descobre é a consulta periódica ao servidor.
const CANAL_CADASTRO = 'verdanz-cadastro';
const AVISO_CONFIRMADO = 'verdanz_cadastro_confirmado';
// E-mail para já vir preenchido no login depois da confirmação.
const EMAIL_CONFIRMADO = 'verdanz_email_confirmado';

const horaCurta = (iso) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

// Mostra a etapa de espera da tela "Criar conta" e fica perguntando ao
// servidor até a confirmação chegar. Aí leva a pessoa para o login.
function esperarConfirmacao({ acompanhar, email, reenviar_em_segundos = 0, origem }) {
  const botaoReenviar = el('botaoReenviar');
  const CONSULTA_MS = 4000;
  const inicio = Date.now();
  let encerrado = false;
  let timerConsulta = null;
  let timerContagem = null;
  let falhasDeRede = 0;
  let avisoAtual = null;

  el('etapaFormulario').hidden = true;
  el('etapaAguardando').hidden = false;
  el('emailEnviado').textContent = email;
  document.title = 'Confirme seu e-mail | Verdanz';
  el('tituloAguardando').focus();

  // Recado da etapa. A `chave` evita que a consulta de 4 em 4 segundos
  // fique reescrevendo (e o leitor de tela relendo) o mesmo aviso.
  function aviso(chave, tipo, texto) {
    if (chave === avisoAtual) return;
    avisoAtual = chave;
    el('recadoAguardando').innerHTML = texto ? recado(tipo, esc(texto)) : '';
  }

  function estado(texto, { girando = true, parado = false } = {}) {
    el('textoEstado').textContent = texto;
    el('girando').hidden = !girando;
    el('iconeAguardando').classList.toggle('aguardando__icone--parado', parado);
  }

  // Botão de reenviar travado com contagem regressiva ("Reenviar (42s)").
  // O servidor também recusa antes do prazo: isto aqui é só para a pessoa
  // não clicar à toa.
  function liberarReenvioEm(segundos) {
    clearInterval(timerContagem);
    let restante = Math.max(0, Math.ceil(segundos || 0));
    const atualizar = () => {
      if (restante <= 0) {
        clearInterval(timerContagem);
        botaoReenviar.disabled = false;
        botaoReenviar.textContent = 'Reenviar o e-mail';
        return;
      }
      botaoReenviar.disabled = true;
      botaoReenviar.textContent = `Reenviar o e-mail (${restante}s)`;
      restante -= 1;
    };
    atualizar();
    if (restante > 0) timerContagem = setInterval(atualizar, 1000);
  }

  function parar() {
    encerrado = true;
    clearTimeout(timerConsulta);
    clearInterval(timerContagem);
  }

  // Aba em segundo plano pergunta menos: ninguém está olhando, e quando a
  // pessoa voltar o 'visibilitychange' faz uma consulta na hora.
  function agendar(ms = CONSULTA_MS) {
    if (encerrado) return;
    clearTimeout(timerConsulta);
    timerConsulta = setTimeout(consultar, document.hidden ? Math.max(ms, 15000) : ms);
  }

  function confirmado(emailConfirmado) {
    parar();
    CadastroPendente.limpar();
    sessionStorage.setItem(EMAIL_CONFIRMADO, emailConfirmado || email);

    el('iconeAguardando').innerHTML = '<i class="fa-solid fa-check"></i>';
    el('iconeAguardando').classList.add('aguardando__icone--ok');
    el('tituloAguardando').textContent = 'E-mail confirmado!';
    estado('Conta criada com sucesso. Levando você para o login...');
    ['prazoLink', 'ajudaNaoChegou', 'botaoReenviar', 'linkCorrigir'].forEach((id) => (el(id).hidden = true));
    aviso('confirmado', '', '');

    // Um instante para a pessoa ler antes da tela mudar.
    setTimeout(() => location.replace('/entrar?confirmado=1'), 1800);
  }

  // O servidor não reconhece mais este cadastro (refeito em outra aba,
  // ou o acompanhamento venceu). Não adianta continuar esperando.
  function perdido(texto) {
    parar();
    CadastroPendente.limpar();
    estado('Este cadastro não está mais esperando confirmação.', { girando: false, parado: true });
    el('prazoLink').hidden = true;
    botaoReenviar.hidden = true;
    el('linkCorrigir').textContent = 'Criar a conta de novo';
    aviso('perdido', 'perigo', texto || 'Crie a conta de novo para receber outro link.');
  }

  function aplicar(dados) {
    if (dados.situacao === 'confirmado') return confirmado(dados.email);

    if (dados.situacao === 'expirado') {
      estado('O link expirou sem ser usado.', { girando: false, parado: true });
      el('prazoLink').hidden = true;
      botaoReenviar.classList.remove('botao--linha');
      aviso('expirado', 'atencao', 'O link de confirmação venceu. Clique em "Reenviar o e-mail" para receber um novo.');
      liberarReenvioEm(dados.reenviar_em_segundos);
      // Continua perguntando, devagar: o link pode ser reenviado por outra aba.
      return agendar(15000);
    }

    // pendente
    estado('Esperando a confirmação...');
    botaoReenviar.classList.add('botao--linha');
    if (dados.expira_em) {
      el('prazoLink').textContent = `O link vale até ${horaCurta(dados.expira_em)}. Depois disso, é só pedir outro.`;
      el('prazoLink').hidden = false;
    }

    if (dados.falha_envio) {
      aviso('falha', 'perigo', 'Não conseguimos enviar o e-mail para este endereço. Confira se ele está certo e clique em "Reenviar o e-mail". Se o erro continuar, refaça o cadastro com outro e-mail.');
    } else if (avisoAtual === 'falha' || avisoAtual === 'expirado') {
      aviso(null, '', '');
    }

    // Passou um tempo e nada? Abre sozinha a ajuda de "não chegou".
    if (Date.now() - inicio > 2 * 60 * 1000) el('ajudaNaoChegou').open = true;

    agendar();
  }

  async function consultar() {
    if (encerrado) return;
    clearTimeout(timerConsulta);

    let resposta;
    try {
      resposta = await chamarApi('/api/usuario/cadastro/situacao', { method: 'POST', body: JSON.stringify({ acompanhar }) });
    } catch (erro) {
      // Sem internet ou servidor fora do ar: continua tentando, cada vez
      // com mais calma (4s, 8s, 16s... até 30s).
      falhasDeRede += 1;
      estado('Sem conexão com o servidor. Tentando de novo...');
      return agendar(Math.min(30000, CONSULTA_MS * 2 ** falhasDeRede));
    }
    if (encerrado) return;
    falhasDeRede = 0;

    if (resposta.status === 404) return perdido(resposta.dados.erro);
    if (!resposta.ok) {
      estado('Não conseguimos conferir agora. Tentando de novo...');
      return agendar(10000);
    }
    aplicar(resposta.dados);
  }

  botaoReenviar.addEventListener('click', async () => {
    const soltar = ocupar(botaoReenviar, 'Enviando...');
    let resposta;
    try {
      resposta = await chamarApi('/api/usuario/cadastro/reenviar', { method: 'POST', body: JSON.stringify({ acompanhar }) });
    } catch (erro) {
      soltar();
      return aviso('rede' + Date.now(), 'perigo', 'Sem conexão com o servidor. Tente de novo em instantes.');
    }
    soltar();

    const { ok, status, dados } = resposta;
    if (status === 404) return perdido(dados.erro);
    if (status === 429) {
      liberarReenvioEm(dados.reenviar_em_segundos);
      return aviso('espera' + Date.now(), 'atencao', dados.erro);
    }
    if (!ok) return aviso('erro' + Date.now(), 'perigo', dados.erro || 'Não foi possível reenviar o e-mail.');
    if (dados.situacao === 'confirmado') return confirmado(dados.email);

    aplicar(dados);
    liberarReenvioEm(dados.reenviar_em_segundos);
    aviso('reenviado' + Date.now(), 'ok', dados.mensagem);
  });

  // "Errei o e-mail": esquece este cadastro e volta ao formulário. O
  // cadastro novo apaga o antigo, que nunca foi confirmado.
  el('linkCorrigir').addEventListener('click', () => CadastroPendente.limpar());

  // Recados de outra aba (a do link) chegam na hora. A tela não acredita
  // neles cegamente: só pergunta ao servidor, que é quem sabe de verdade.
  if ('BroadcastChannel' in window) {
    new BroadcastChannel(CANAL_CADASTRO).addEventListener('message', () => consultar());
  }
  window.addEventListener('storage', (evento) => {
    if (evento.key === AVISO_CONFIRMADO) consultar();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) consultar();
  });

  if (origem === 'login') {
    aviso('login', 'atencao', 'Sua conta ainda não foi ativada. Abra o link que enviamos para o seu e-mail, ou peça um novo logo abaixo.');
  }
  liberarReenvioEm(reenviar_em_segundos);
  consultar();
}

async function entrar(email, senha) {
  const { ok, dados } = await chamarApi('/api/usuario/login', { method: 'POST', body: JSON.stringify({ email, senha }) });
  if (ok) Sessao.salvar(dados.token, dados.id_usuario);
  return { ok, dados };
}

const TELAS = {
  // ---- ENTRAR ----
  entrar() {
    // Quem já está com a sessão aberta não precisa ver o formulário.
    if (Sessao.token() && Sessao.idUsuario()) return irParaDentro();

    // Chegou aqui depois de confirmar o e-mail do cadastro.
    if (new URLSearchParams(location.search).has('confirmado')) {
      history.replaceState(null, '', location.pathname);
      mostrarRecado('ok', 'E-mail confirmado e conta criada! Agora é só entrar com seu e-mail e senha.');
      const emailConfirmado = sessionStorage.getItem(EMAIL_CONFIRMADO);
      sessionStorage.removeItem(EMAIL_CONFIRMADO);
      if (emailConfirmado) {
        el('email').value = emailConfirmado;
        el('senha').focus();
      }
    }

    el('formEntrar').addEventListener('submit', async (evento) => {
      evento.preventDefault();
      mostrarRecado();

      const email = el('email').value.trim();
      const senha = el('senha').value;
      erroNoCampo(el('email'), email ? '' : 'Digite o seu e-mail.');
      erroNoCampo(el('senha'), senha ? '' : 'Digite a sua senha.');
      if (!email) return el('email').focus();
      if (!senha) return el('senha').focus();

      const soltar = ocupar(el('botaoEntrar'), 'Entrando...');
      try {
        const { ok, dados } = await entrar(email, senha);
        // O servidor responde a mesma mensagem para e-mail que não existe e
        // para senha errada, de propósito: não conta a ninguém quais
        // e-mails têm conta.
        if (!ok) {
          // Senha certa, mas o e-mail ainda não foi confirmado: vai para a
          // tela de espera, onde dá para pedir o link de novo.
          if (dados.codigo === 'EMAIL_NAO_CONFIRMADO' && dados.acompanhar) {
            CadastroPendente.salvar({ acompanhar: dados.acompanhar, email: dados.email, origem: 'login' });
            return location.assign('/criar-conta');
          }
          return mostrarRecado('perigo', dados.erro || 'Não foi possível entrar.');
        }
        irParaDentro();
      } catch (erro) {
        mostrarRecado('perigo', 'Sem conexão com o servidor. Tente de novo em instantes.');
      } finally {
        soltar();
      }
    });
  },

  // ---- CRIAR CONTA ----
  'criar-conta'() {
    // Já criou a conta nesta aba (e deu F5, ou veio do login)? Continua
    // esperando a confirmação em vez de mostrar o formulário vazio.
    const pendente = CadastroPendente.ler();
    if (pendente?.acompanhar) return esperarConfirmacao(pendente);

    const campoDocumento = el('cpf_cnpj');
    const soDigitos = (valor) => valor.replace(/\D/g, '');

    // Põe os pontos e o traço enquanto a pessoa digita: 000.000.000-00
    function formatarDocumento(valor) {
      const d = soDigitos(valor).slice(0, 14);
      if (d.length <= 11) {
        return d.replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d)/, '$1.$2').replace(/(\d{3})(\d{1,2})$/, '$1-$2');
      }
      return d.replace(/^(\d{2})(\d)/, '$1.$2').replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3').replace(/\.(\d{3})(\d)/, '.$1/$2').replace(/(\d{4})(\d)/, '$1-$2');
    }
    campoDocumento.addEventListener('input', () => (campoDocumento.value = formatarDocumento(campoDocumento.value)));

    el('formCriar').addEventListener('submit', async (evento) => {
      evento.preventDefault();
      mostrarRecado();

      const dados = {
        nome_usuario: el('nome').value.trim(),
        cpf_cnpj: soDigitos(campoDocumento.value),
        email: el('email').value.trim(),
        senha: el('senha').value,
      };

      // Confere de cima para baixo e leva o cursor ao primeiro problema.
      const problemas = [
        [el('nome'), dados.nome_usuario ? '' : 'Digite o seu nome.'],
        [campoDocumento, [11, 14].includes(dados.cpf_cnpj.length) ? '' : 'O CPF tem 11 números (e o CNPJ, 14).'],
        [el('email'), emailValido(dados.email) ? '' : 'Digite um e-mail válido, como nome@exemplo.com.'],
        [el('senha'), dados.senha.length >= 6 ? '' : 'A senha precisa de pelo menos 6 caracteres.'],
      ];
      problemas.forEach(([campo, mensagem]) => erroNoCampo(campo, mensagem));
      const primeiro = problemas.find(([, mensagem]) => mensagem);
      if (primeiro) return primeiro[0].focus();

      const soltar = ocupar(el('botaoCriar'), 'Criando sua conta...');
      try {
        const { ok, dados: resposta } = await chamarApi('/api/usuario', { method: 'POST', body: JSON.stringify(dados) });
        // O servidor já devolve mensagens prontas ("Email já cadastrado").
        if (!ok) return mostrarRecado('perigo', resposta.erro || 'Não foi possível criar a conta.');

        // Um usuário novo começa sem perfis: limpa o que possa ter sobrado
        // no navegador de alguém que usou o mesmo número de id antes.
        PerfisSalvos.apagarTudo(resposta.id_usuario);

        // A conta existe, mas só entra depois de confirmar o e-mail.
        // Esta mesma tela vira a de espera e vai para o login sozinha.
        const pendenteNovo = { acompanhar: resposta.acompanhar, email: resposta.email };
        CadastroPendente.salvar(pendenteNovo);
        esperarConfirmacao({ ...pendenteNovo, reenviar_em_segundos: resposta.reenviar_em_segundos });
      } catch (erro) {
        mostrarRecado('perigo', 'Sem conexão com o servidor. Tente de novo em instantes.');
      } finally {
        soltar();
      }
    });
  },

  // ---- ESQUECI A SENHA ----
  'esqueci-senha'() {
    el('formEsqueci').addEventListener('submit', async (evento) => {
      evento.preventDefault();
      mostrarRecado();

      const email = el('email').value.trim();
      const valido = emailValido(email);
      erroNoCampo(el('email'), valido ? '' : 'Digite um e-mail válido, como nome@exemplo.com.');
      if (!valido) return el('email').focus();

      const soltar = ocupar(el('botaoEnviar'), 'Enviando...');
      try {
        const { ok, dados } = await chamarApi('/api/usuario/esqueci-senha', { method: 'POST', body: JSON.stringify({ email }) });
        if (!ok) return mostrarRecado('perigo', dados.erro || 'Não foi possível enviar o link.');
        mostrarRecado('ok', dados.mensagem);
        el('formEsqueci').hidden = true;
      } catch (erro) {
        mostrarRecado('perigo', 'Sem conexão com o servidor. Tente de novo em instantes.');
      } finally {
        soltar();
      }
    });
  },

  // ---- REDEFINIR A SENHA (chega pelo link do e-mail) ----
  'redefinir-senha'() {
    const token = new URLSearchParams(location.search).get('token');
    // Tira o token do endereço: ele não deve ficar no histórico do navegador.
    history.replaceState(null, '', location.pathname);

    function linkInvalido(texto) {
      el('formRedefinir').hidden = true;
      mostrarRecado('perigo', texto || 'Este link não vale mais. Peça um novo.');
      el('linkVoltar').href = '/esqueci-senha';
      el('linkVoltar').textContent = 'Pedir um link novo';
    }

    (async () => {
      if (!token) return linkInvalido('Link incompleto. Peça um link novo em "Esqueci minha senha".');
      const { ok, dados } = await chamarApi('/api/usuario/redefinir-senha/verificar', { method: 'POST', body: JSON.stringify({ token }) });
      if (!ok) return linkInvalido(dados.erro);
      el('formRedefinir').hidden = false;
      el('senha').focus();
    })();

    el('formRedefinir').addEventListener('submit', async (evento) => {
      evento.preventDefault();
      mostrarRecado();

      const senha = el('senha').value;
      const repetida = el('confirmarSenha').value;
      erroNoCampo(el('senha'), senha.length >= 6 ? '' : 'A senha precisa de pelo menos 6 caracteres.');
      erroNoCampo(el('confirmarSenha'), senha === repetida ? '' : 'As duas senhas não são iguais.');
      if (senha.length < 6) return el('senha').focus();
      if (senha !== repetida) return el('confirmarSenha').focus();

      const soltar = ocupar(el('botaoSalvar'), 'Salvando...');
      const { ok, dados } = await chamarApi('/api/usuario/redefinir-senha', { method: 'POST', body: JSON.stringify({ token, senha }) });
      soltar();

      if (!ok) {
        if (dados.erro && dados.erro.includes('link')) return linkInvalido(dados.erro);
        return mostrarRecado('perigo', dados.erro || 'Não foi possível trocar a senha.');
      }

      el('formRedefinir').hidden = true;
      mostrarRecado('ok', 'Senha trocada! Agora é só entrar com a senha nova.');
      el('linkVoltar').textContent = 'Entrar';
    });
  },

  // ---- CONFIRMAR A TROCA DE E-MAIL (chega pelo link do e-mail) ----
  'confirmar-email'() {
    const token = new URLSearchParams(location.search).get('token');
    const botao = el('botaoConfirmar');

    (async () => {
      if (!token) {
        el('subtitulo').textContent = 'Este endereço está incompleto.';
        return mostrarRecado('perigo', 'O link não trouxe o código de confirmação. Abra de novo o link do e-mail.');
      }

      const { ok, dados } = await chamarApi('/api/usuario/confirmar-email/verificar', { method: 'POST', body: JSON.stringify({ token }) });
      if (!ok) {
        el('subtitulo').textContent = 'Este link não vale mais.';
        return mostrarRecado('perigo', dados.erro || 'Peça a troca de novo em Configurações.');
      }

      el('subtitulo').textContent = 'Confirme para passar a usar este endereço:';
      el('emailNovo').textContent = dados.email_novo;
      el('emailNovo').hidden = false;
      botao.hidden = false;
    })();

    botao.addEventListener('click', async () => {
      const soltar = ocupar(botao, 'Confirmando...');
      const { ok, dados } = await chamarApi('/api/usuario/confirmar-email', { method: 'POST', body: JSON.stringify({ token }) });

      if (!ok) {
        soltar();
        return mostrarRecado('perigo', dados.erro || 'Não foi possível confirmar.');
      }

      botao.hidden = true;
      el('emailNovo').hidden = true;
      el('subtitulo').textContent = 'Pronto!';
      mostrarRecado('ok', `Seu e-mail agora é ${dados.email}. Use ele para entrar a partir de agora.`);
      // O e-mail mudou: a sessão antiga é encerrada.
      Sessao.limpar();
      el('linkVoltar').hidden = false;
    });
  },

  // ---- CONFIRMAR O CADASTRO (chega pelo link do e-mail de boas-vindas) ----
  //
  // Confirma sozinha ao abrir, sem botão: a pessoa só quer ouvir que deu
  // certo. Quem chama a API é o JavaScript da página, e não o simples
  // acesso ao endereço — os leitores de e-mail que "abrem" links para
  // checar vírus não rodam JavaScript, então não confirmam por engano.
  'confirmar-cadastro'() {
    const token = new URLSearchParams(location.search).get('token');
    // Tira o token do endereço: ele não deve ficar no histórico do navegador.
    history.replaceState(null, '', location.pathname);

    function falhou(texto, podeTentarDeNovo = false) {
      el('etapaConferindo').hidden = true;
      el('etapaErro').hidden = false;
      mostrarRecado('perigo', texto);
      el('botaoTentarDeNovo').hidden = !podeTentarDeNovo;
      el('tituloErro').focus();
    }

    async function confirmarCadastro() {
      el('etapaErro').hidden = true;
      el('etapaConferindo').hidden = false;

      if (!token) {
        return falhou('O link não trouxe o código de confirmação. Abra de novo o link do e-mail. Se ainda assim não funcionar, copie e cole no navegador o endereço inteiro.');
      }

      let resposta;
      try {
        resposta = await chamarApi('/api/usuario/cadastro/confirmar', { method: 'POST', body: JSON.stringify({ token }) });
      } catch (erro) {
        return falhou('Sem conexão com o servidor. Confira sua internet e tente de novo.', true);
      }

      const { ok, status, dados } = resposta;
      // Erro 500 pode ser passageiro: vale tentar de novo. Link vencido ou
      // inválido (400) não melhora tentando: o caminho é pedir outro.
      if (!ok) return falhou(dados.erro || 'Não foi possível confirmar o seu e-mail.', status >= 500);

      // Avisa a aba do cadastro, se ela estiver aberta neste navegador.
      try {
        new BroadcastChannel(CANAL_CADASTRO).postMessage({ tipo: 'confirmado' });
      } catch (e) {
        // Navegador sem BroadcastChannel: o aviso pelo localStorage cobre.
      }
      localStorage.setItem(AVISO_CONFIRMADO, String(Date.now()));
      localStorage.removeItem(AVISO_CONFIRMADO);

      sessionStorage.setItem(EMAIL_CONFIRMADO, dados.email);
      const primeiroNome = String(dados.nome || '').split(' ')[0];
      el('textoSucesso').textContent = dados.ja_confirmada
        ? `${primeiroNome ? primeiroNome + ', este' : 'Este'} e-mail já tinha sido confirmado. Sua conta está ativa.`
        : `${primeiroNome ? 'Olá, ' + primeiroNome + '! ' : ''}O e-mail ${dados.email} foi confirmado e sua conta no Verdanz está pronta.`;

      el('etapaConferindo').hidden = true;
      el('etapaSucesso').hidden = false;
      el('tituloSucesso').focus();
    }

    el('botaoTentarDeNovo').addEventListener('click', confirmarCadastro);
    confirmarCadastro();
  },

  // ---- EXCLUIR A CONTA (chega pelo link do e-mail) ----
  //
  // A página mostra o que some e o que fica, e só exclui depois que a
  // pessoa marca "Entendi" e clica. Nada é apagado só por abrir o link.
  'excluir-conta'() {
    const token = new URLSearchParams(location.search).get('token');
    const botao = el('botaoExcluir');
    let dadosDoLink = null;

    // "3 transações", ou nada se for zero: a lista mostra só o que existe.
    const item = (quantidade, um, varios, extra = '') =>
      quantidade > 0 ? `<li><strong>${plural(quantidade, um, varios)}</strong>${extra}</li>` : '';

    (async () => {
      if (!token) {
        el('subtitulo').textContent = 'Este endereço está incompleto.';
        return mostrarRecado('perigo', 'O link não trouxe o código de confirmação. Abra de novo o link do e-mail.');
      }

      const { ok, dados } = await chamarApi('/api/usuario/excluir-conta/verificar', { method: 'POST', body: JSON.stringify({ token }) });
      if (!ok) {
        el('subtitulo').textContent = 'Este link não vale mais.';
        mostrarRecado('perigo', dados.erro || 'Peça a exclusão de novo em Configurações.');
        el('linkVoltar').hidden = false;
        return;
      }

      dadosDoLink = dados;
      const r = dados.resumo;
      el('subtitulo').textContent = `Olá, ${dados.nome.split(' ')[0]}. Confira o que acontece se você continuar.`;
      el('listaSome').innerHTML =
        `<li><strong>Sua conta de acesso</strong>: nome, e-mail (${esc(dados.email)}), senha e CPF.</li>` +
        item(r.contas, 'conta', 'contas', ' com os saldos') +
        item(r.transacoes, 'gasto ou ganho registrado', 'gastos e ganhos registrados') +
        item(r.metas, 'meta', 'metas', ', com o que já foi guardado nelas') +
        item(r.limites, 'limite de gasto', 'limites de gasto') +
        item(r.categorias, 'categoria criada por você', 'categorias criadas por você') +
        item(r.bancos, 'banco conectado', 'bancos conectados', ' (só a conexão: nada muda no banco)') +
        '<li>Os perfis e o que você anotou nas ferramentas de Meu perfil, neste navegador.</li>';
      el('etapaDecidir').hidden = false;
    })();

    // O botão só acorda depois do "Entendi": um clique sem querer não basta.
    el('entendi').addEventListener('change', (evento) => {
      botao.disabled = !evento.target.checked;
    });

    botao.addEventListener('click', async () => {
      const soltar = ocupar(botao, 'Excluindo...');
      const { ok, dados } = await chamarApi('/api/usuario/excluir-conta', { method: 'POST', body: JSON.stringify({ token }) });

      if (!ok) {
        soltar();
        return mostrarRecado('perigo', dados.erro || 'Não foi possível excluir a conta.');
      }

      // O que a pessoa guardou neste navegador também sai. Se a sessão aberta
      // aqui era da conta excluída, ela é encerrada.
      const id = dadosDoLink.id_usuario;
      ['perfis_', 'perfil_ferramentas_', 'preferencias_', 'notificacoes_vistas_'].forEach((chave) => localStorage.removeItem(chave + id));
      if (String(Sessao.idUsuario()) === String(id)) Sessao.limpar();

      el('etapaConferindo').hidden = true;
      el('etapaDecidir').hidden = true;
      mostrarRecado('', '');
      el('textoFim').textContent = `Tudo o que era seu foi apagado do Verdanz, ${dados.nome.split(' ')[0]}. Obrigado por ter cuidado do seu dinheiro com a gente.`;
      el('ladoTexto').innerHTML = '<h2>Obrigado pela companhia.</h2>';
      el('etapaFim').hidden = false;
      el('tituloFim').focus();
    });
  },
};

TELAS[PAGINA_DE_ACESSO]?.();
