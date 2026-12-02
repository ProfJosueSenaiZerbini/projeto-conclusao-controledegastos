// Regras de e-mail compartilhadas por cadastro, login, troca de e-mail
// e "esqueci a senha". Ter uma única fonte evita que cada tela valide
// de um jeito e deixe passar o que a outra barrou.

// Espaços nas pontas e maiúsculas não mudam o endereço de verdade:
// " Teste@Gmail.com " e "teste@gmail.com" são a mesma caixa postal.
// Sem normalizar, o banco os trataria como valores diferentes e a
// regra de e-mail único seria burlada.
function normalizarEmail(valor) {
  return String(valor ?? '').trim().toLowerCase();
}

// Formato: parte local, "@", domínio com ao menos um ponto e TLD de 2+
// letras. Não aceita espaços, "@" duplicado, pontos consecutivos nem
// domínio começando/terminando com ponto ou hífen ("a@b", "a@b.", "a@.com").
const FORMATO = /^[a-z0-9._%+-]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;

function emailValido(email) {
  if (email.length > 100) return false;
  if (email.includes('..')) return false;

  const [local] = email.split('@');
  if (local.startsWith('.') || local.endsWith('.')) return false;

  return FORMATO.test(email);
}

module.exports = { normalizarEmail, emailValido };
