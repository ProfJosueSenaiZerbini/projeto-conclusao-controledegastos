-- Confirmação do e-mail no cadastro.
--
-- Contas novas nascem com email_confirmado_em vazio e só podem entrar
-- depois que a pessoa clica no link enviado ao e-mail.

-- AlterTable
ALTER TABLE `usuario` ADD COLUMN `email_confirmado_em` DATETIME(3) NULL;

-- Quem já tinha conta antes desta mudança não fica trancado do lado de
-- fora: essas contas contam como confirmadas desde o dia do cadastro.
UPDATE `usuario` SET `email_confirmado_em` = `data_cadastro` WHERE `email_confirmado_em` IS NULL;
