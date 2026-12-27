import { sql, type Kysely } from 'kysely';

export const phase = 'expand';
export const space = 'koovela_platform';

const id = 'binary(16)';
const dt = sql`datetime(6)`;
const now = sql`CURRENT_TIMESTAMP(6)`;

const V1_TITLE = 'Permissão para anotações sobre seus atendimentos em [Nome do negócio]';
const V1_BODY = [
  'Quem pede. [Nome do negócio], [CNPJ / CPF mascarado], pede sua permissão e é responsável pelo uso das anotações. A Koovela guarda as anotações em nome do negócio e não lê o conteúdo.',
  '',
  'O que pode ser anotado. O que foi feito no seu atendimento, os produtos usados, como você reagiu, orientações para a próxima vez e até 5 fotos por anotação. Podem entrar dados de saúde, como alergias, sensibilidades e tratamentos, que a lei trata como dados sensíveis.',
  '',
  'Para que serve. Para atender você com segurança e continuidade. As anotações não são usadas para propaganda.',
  '',
  'Alertas de cuidado. O profissional pode criar um aviso curto, como "alergia a amônia". Quem for atender você nesse negócio vê esse aviso. A recepção vê só que existe um alerta, sem o conteúdo.',
  '',
  'Quem pode ler as anotações.',
  '- Você, no detalhe de cada atendimento.',
  '- O profissional que escreveu.',
  '- Os profissionais do negócio que têm um atendimento marcado com você ou que atenderam você nos últimos 12 meses.',
  '- O dono do negócio e, se ele autorizar, o gerente.',
  'A recepção, outros negócios e a equipe da Koovela não podem ler. Cada leitura fica registrada.',
  '',
  'Por quanto tempo. As anotações ficam guardadas por 5 anos depois do seu último atendimento no negócio.',
  '',
  'Você pode dizer não. Se você não permitir, ou não responder, o atendimento acontece normalmente. A equipe só não poderá escrever anotações nem alertas sobre você.',
  '',
  'Você pode mudar de ideia. Em Perfil › Anotações sobre mim, você deixa de permitir quando quiser. A partir daí, nada novo é anotado e o negócio é avisado. O que já foi anotado continua guardado pelo prazo acima, e você pode pedir a eliminação.',
  '',
  'Seus direitos. Você pode pedir acesso, correção, cópia ou eliminação dos seus dados em Perfil › Meus dados ou pelo e-mail privacidade@koovela.com.',
  '',
  'O que registramos desta resposta. O negócio, a versão deste texto, a data e a hora, o aparelho e o endereço de internet (IP), para comprovar sua escolha.',
  '',
  'Esta permissão vale só para [Nome do negócio] e é separada de qualquer outro aceite. As anotações não substituem o prontuário exigido pelos conselhos profissionais.',
].join('\n');

/**
 * Texto versionado de consentimento e índices de resolução consumidor/negócio → tenant em
 * `koovela_platform` (spec 020 US1, D69, D73). Nenhum conteúdo de anotação fica no espaço global.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .createTable('engagement_care_consent_text')
    .addColumn('version', 'varchar(32)', (c) => c.primaryKey())
    .addColumn('title', 'varchar(160)', (c) => c.notNull())
    .addColumn('body', 'text', (c) => c.notNull())
    .addColumn('broadens_use', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('published_at', dt, (c) => c.notNull().defaultTo(now))
    .execute();
  await db
    .insertInto('engagement_care_consent_text')
    .values({ version: '1', title: V1_TITLE, body: V1_BODY, broadens_use: false })
    .execute();

  await db.schema
    .createTable('engagement_care_consumer_tenant')
    .addColumn('consumer_id', id, (c) => c.notNull())
    .addColumn('tenant_id', id, (c) => c.notNull())
    .addColumn('updated_at', dt, (c) => c.notNull().defaultTo(now))
    .addPrimaryKeyConstraint('pk_ecct', ['consumer_id', 'tenant_id'])
    .execute();

  await db.schema
    .createTable('engagement_care_business_tenant')
    .addColumn('business_id', id, (c) => c.primaryKey())
    .addColumn('tenant_id', id, (c) => c.notNull())
    .execute();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.dropTable('engagement_care_business_tenant').execute();
  await db.schema.dropTable('engagement_care_consumer_tenant').execute();
  await db.schema.dropTable('engagement_care_consent_text').execute();
}
