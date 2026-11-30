# Terceiros que recebem dados (para a política de privacidade)

Registro dos serviços externos que recebem algum dado pela plataforma, com o mínimo enviado. Toda spec que
acrescentar um serviço externo atualiza esta lista (CONST IV).

| Serviço | Para quê | O que recebe | O que nunca recebe | Spec |
|---|---|---|---|---|
| Nominatim (OpenStreetMap) | Coordenadas do endereço da filial | Rua, bairro, cidade, UF e CEP; o número só quando o endereço é público | Complemento; o número quando "mostrar só o bairro"; nome ou telefone | 005 (research R6) |
| OpenFreeMap | Tiles do mapa na página pública e no painel | IP do visitante, ao baixar os tiles direto pelo navegador | Qualquer dado do negócio ou do visitante além do IP | 005 (research R6) |
| BrasilAPI | Preencher endereço pelo CEP e razão social pelo CNPJ | CEP; CNPJ (dado de empresa) | CPF; nome; telefone | 005 (research R7) |
| Cloudflare (API de cache) | Purge da página pública ao publicar ou editar | URLs públicas da página | Dado pessoal | 005 (research R5) |
| Cloudflare Turnstile | Desafio anti-robô no cadastro e no OTP | IP e token do desafio | Senha; e-mail; celular | 003 |
