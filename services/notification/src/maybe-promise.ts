/** As versões em memória respondem na hora; as do banco, com promessa. As rotas usam `await` nas duas. */
export type MaybePromise<T> = T | Promise<T>;
