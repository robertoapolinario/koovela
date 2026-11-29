// Código de plataforma (resolvedor, outbox, runtime) e o executor de migrações são os únicos que
// montam conexão, escolhem schema e falam direto com Redis e AMQP (REQ-TEN-040/043).
const EXEMPT = /[\\/](packages[\\/]platform|infra[\\/]migrations)[\\/]/;
export const isPlatformFile = (filename) => EXEMPT.test(filename ?? '');
