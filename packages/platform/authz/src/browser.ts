/**
 * Parte da autorização segura para o navegador (sem JWT nem erros do servidor): a matriz gerada e o
 * `can()`, usados para filtrar menus pela mesma regra da borda (spec 003, T067).
 */
export * from './matrix.ts';
export { can, type AuthzContext, type Decision, type Resource, type RoleGrant } from './can.ts';
export { matrix, MATRIX_VERSION, type ActionId } from './generated/matrix.ts';
