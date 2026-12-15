// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { describe, expect, it } from 'vitest';
import OnboardingPayeePage from './onboarding-payee.tsx';
import ProfilePayeePage from './pro/profile-payee.tsx';

describe('Payee screens (O05 e KD5)', () => {
  it('O05: renderiza com flag ligada e sem violações de acessibilidade (axe)', async () => {
    const { container } = render(<OnboardingPayeePage />);
    expect(screen.getByText(/Dados bancários/i)).toBeTruthy();
    const results = await axe(container);
    expect(results.violations).toEqual([]);
  });

  it('KD5: renderiza com flag ligada e sem violações de acessibilidade (axe)', async () => {
    const { container } = render(<ProfilePayeePage />);
    expect(screen.getByText(/Conta para recebimento/i)).toBeTruthy();
    const results = await axe(container);
    expect(results.violations).toEqual([]);
  });
});
