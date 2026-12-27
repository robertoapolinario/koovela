import { expect, it } from 'vitest';
import { slugOf } from './tenant-resolution.ts';

/** Spec 014 (REQ-FIL-041): o descadastro de ofertas não tem slug; o tenant vem do link assinado. */
it('o link de descadastro não é tratado como página de estabelecimento', () => {
  expect(slugOf('/v1/public/offer-optins/unsubscribe/abc_DEF-1')).toBeUndefined();
  expect(slugOf('/v1/public/offer-optins/services')).toBe('offer-optins');
  expect(slugOf('/v1/public/offer-optins')).toBe('offer-optins');
});
