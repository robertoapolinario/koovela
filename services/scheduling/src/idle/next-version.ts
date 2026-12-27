/**
 * Repete a gravação quando outra pessoa salvou a mesma versão no meio. As tabelas de versões só aceitam inclusão, e o
 * banco recusa travar a última linha: quem decide a vez é a chave única do número.
 */
export async function retryOnTakenVersion<T>(save: () => Promise<T>, attempts = 5): Promise<T> {
  for (let i = 1; ; i += 1) {
    try {
      return await save();
    } catch (err) {
      if ((err as { code?: string }).code !== 'ER_DUP_ENTRY' || i === attempts) throw err;
    }
  }
}
