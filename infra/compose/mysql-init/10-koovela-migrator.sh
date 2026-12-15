#!/usr/bin/env bash
# Cria o usuário do executor de migrações (spec 002, T005; data-model §4 e research R3).
# Executado pelo entrypoint oficial do MySQL só no primeiro start de um volume vazio, contra o
# servidor temporário (socket local, como root). Num volume que já existe, rode o mesmo SQL como root.
set -euo pipefail
# A senha vem de KOOVELA_MIGRATOR_PASSWORD (local) ou de KOOVELA_MIGRATOR_PASSWORD_FILE (Docker secret).

koovela_migrator_password="${KOOVELA_MIGRATOR_PASSWORD:-}"
if [ -n "${KOOVELA_MIGRATOR_PASSWORD_FILE:-}" ]; then
  koovela_migrator_password="$(cat "$KOOVELA_MIGRATOR_PASSWORD_FILE")"
fi
if [ -z "$koovela_migrator_password" ]; then
  echo 'koovela_migrator: senha ausente (KOOVELA_MIGRATOR_PASSWORD ou KOOVELA_MIGRATOR_PASSWORD_FILE)' >&2
  exit 1
fi
koovela_migrator_password_sql="${koovela_migrator_password//\'/\'\'}"

# DDL (com GRANT OPTION, para conceder DML por tabela aos roles r_<domínio>) só nos schemas de tenant
# (t_), nas cópias da restauração (r_, o_) e nos espaços globais e de domínio (koovela_). Nunca em
# mysql, sys ou performance_schema. CREATE USER/ROLE e ROLE_ADMIN: credenciais svc_ e roles r_ (R3).
# Padrões sem escape de propósito: com o `_` escapado, o MySQL 8.4 aceita DDL, mas recusa GRANT e
# REVOKE no banco inteiro (ERROR 1044), que o executor faz ao provisionar cada domínio. O `_` passa a
# valer qualquer caractere; nenhum schema do sistema (mysql, sys, performance_schema) casa.
mysql --protocol=socket --socket=/var/run/mysqld/mysqld.sock -uroot -p"${MYSQL_ROOT_PASSWORD}" <<SQL
CREATE USER IF NOT EXISTS 'koovela_migrator'@'%' IDENTIFIED BY '${koovela_migrator_password_sql}';
GRANT ALL PRIVILEGES ON \`t_%\`.* TO 'koovela_migrator'@'%' WITH GRANT OPTION;
GRANT ALL PRIVILEGES ON \`r_%\`.* TO 'koovela_migrator'@'%' WITH GRANT OPTION;
GRANT ALL PRIVILEGES ON \`o_%\`.* TO 'koovela_migrator'@'%' WITH GRANT OPTION;
GRANT ALL PRIVILEGES ON \`koovela_%\`.* TO 'koovela_migrator'@'%' WITH GRANT OPTION;
GRANT CREATE USER, CREATE ROLE, DROP ROLE ON *.* TO 'koovela_migrator'@'%';
GRANT ROLE_ADMIN ON *.* TO 'koovela_migrator'@'%';
GRANT SELECT ON mysql.tables_priv TO 'koovela_migrator'@'%';
SQL
unset koovela_migrator_password koovela_migrator_password_sql
