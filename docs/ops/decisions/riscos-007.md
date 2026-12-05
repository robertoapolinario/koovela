# Riscos técnicos e jurídicos — spec 007 (`workforce`)

1. **Vínculo CLT e risco de vínculo empregatício em repasse (split — D53)**:
   - O sistema marca colaboradores `clt` com `recipient_state = 'split_risk'` até integração com PSP (spec 012) e restringe split automático a recebedores PJ/autônomos verificados, reduzindo risco de caracterização de subordinação/fraude trabalhista em pagamento fracionado.
2. **Sobreposição de horários entre filiais (D52)**:
   - Escalas por filial passam por validação síncrona cruzada em `workforce_schedule` × `workforce_schedule_interval`, retornando `409 workforce.schedule_overlap` antes de persistir qualquer intervalo conflitante.
3. **Transições de horário de verão e fuso IANA (`tz.ts`)**:
   - Horários semanais armazenados como parede local (`HH:mm:ss`) e convertidos em tempo de consulta por `Intl.DateTimeFormat` IANA com convergência em 3 passos; folgas e bloqueios são persistidos sempre em UTC.
4. **Privacidade de motivos de folga e vitrine pública**:
   - `reason` e `decision_reason` nunca saem em eventos de outbox (`workforce-events.asyncapi.yaml`), nunca aparecem na vitrine `/v1/public/{slug}/professionals` e são ocultados para `receptionist` e colegas.
5. **Regras de comissão e integridade financeira**:
   - Cálculos utilizam inteiros `BigInt` em centavos com arredondamento `floor` (fração restante para o negócio) via `@koovela/domain-commission`; alterações criam versões imutáveis com `valid_from`, preservando histórico passado.
