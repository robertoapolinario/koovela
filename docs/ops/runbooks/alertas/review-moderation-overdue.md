# Alerta: ReviewModerationOverdue

Há avaliação retida pela triagem ou denunciada por um estabelecimento sem decisão depois de 3 dias úteis (spec 016, REQ-AVA-032, SC-004). A contagem pula sábado e domingo, mas não feriados, porque a plataforma ainda não tem calendário de feriados: perto de um feriado, o alerta pode disparar um dia antes.

1. Abrir a Gestão com o perfil Suporte, tela G30 (Suporte, Moderação). As de prazo mais curto vêm primeiro, e as vencidas aparecem como "Atrasada".
2. Decidir pelos critérios de `docs/legal/termos-moderacao-avaliacoes.md`. Nota baixa ou crítica ao serviço nunca é motivo de remoção. O motivo escrito vai aos dois lados: não repetir dado pessoal.
3. Se a fila cresceu de repente, conferir na G31 se um termo novo está retendo textos comuns e salvar uma versão sem ele.
4. Se a fila está vazia e o alerta continua, conferir a tarefa `review-moderation-queue` do worker `engagement`: ela corrige a fila e mede o atraso a cada 5 minutos.
