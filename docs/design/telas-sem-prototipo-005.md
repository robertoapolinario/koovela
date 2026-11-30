# Telas da spec 005 sem frame no protótipo

Protótipo: Figma `uHnkbY8CjhyvGU31WrpKN0`. As telas abaixo não têm frame próprio (ou só parte dele) e foram
montadas com os componentes da página **01 · Fundamentos** e os tokens, com um código provisório. Precisam
de desenho antes da revisão final da interface.

| Tela | Código | Base no protótipo | Onde está no código |
|---|---|---|---|
| Faixa do sinal de saúde (back-office) | `G-health-deposit` | Nenhuma (DF v0.9 `[D48]`) | `apps/admin-web/app/routes/health-deposit-range.tsx` |
| Troca de slug publicado (back-office) | `G-slug-change` | "Tenants" da G03, ação mínima | `apps/admin-web/app/routes/slug-change.tsx` |
| Aceite dos termos (bloqueio do painel) | `P-terms` | Cartão de entrada da W05 | `apps/tenant-web/app/routes/terms.tsx` |
| Dados cadastrais do Cliente | `P26-client-profile` | Formulários da P26 | `apps/tenant-web/app/routes/settings-client-profile.tsx` |
| Sinal de saúde na página pública | `W04-deposit` | W04 sem preço | `apps/consumer-web/app/routes/public-slug.tsx` |
