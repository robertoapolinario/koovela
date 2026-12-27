# Alerta: ReviewVolumeSpike

Um estabelecimento recebeu, no mesmo dia, avaliações demais de agendamentos manuais pagos no local (spec 016, REQ-AVA-041). O pico exige o mínimo do dia, ajustável na G31 (inicial: 5), e mais de 3 vezes a média diária dos últimos 90 dias. As avaliações a partir desse ponto ficam retidas e não aparecem ao público.

1. Abrir a Gestão com o perfil Suporte, tela G30 (Suporte, Moderação): são as retidas com o motivo "Pico de avaliações".
2. Conferir se os atendimentos são plausíveis: um evento ou um dia de promoção pode explicar o volume. O pico sozinho não prova fraude.
3. Decidir cada uma em até 3 dias úteis, pelos critérios de `docs/legal/termos-moderacao-avaliacoes.md`. As do mesmo dia enviadas antes do pico não ficam retidas e são publicadas em 48 horas: se houver fraude, avaliar também essas.
4. Se o alerta dispara com volume normal, aumentar o mínimo do dia na G31.
