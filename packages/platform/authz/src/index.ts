/** Autenticação e autorização compartilhadas (spec 003): verificação do JWT, matriz e can(). */
export * from './jwt.ts';
export * from './stage.ts';
export * from './matrix.ts';
export * from './can.ts';
export { matrix, MATRIX_VERSION, type ActionId } from './generated/matrix.ts';
export { actionFor } from './routes.ts';
export { ROUTES } from './generated/routes.ts';
