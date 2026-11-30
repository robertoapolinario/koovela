# Geocodificação falhou (spec 005; research R6)

**Sintoma**: no onboarding ou na tela de filiais, o endereço não encontra o ponto no mapa
(`tenancy.geocode_manual_required`), ou a fila de geocodificação cresce no painel **Onboarding e páginas**.

## Primeiros 10 minutos

1. **É esperado em parte**: área rural, endereço sem número ou rua nova não estão no OpenStreetMap. A tela
   pede para o Proprietário marcar o ponto no mapa; nada a fazer.
2. **Muitas falhas seguidas**: o Nominatim público pode estar fora ou limitando (política de 1 req/s). Confira
   `https://nominatim.openstreetmap.org/status`. O `tenancy` respeita 1 requisição por segundo entre todos
   os processos (trava `geo:nominatim:lock` no Redis) e guarda cada resultado por 30 dias.
3. **CEP não preenche**: a BrasilAPI (`BRASILAPI_BASE_URL`) pode estar fora; o Proprietário preenche à mão.

## Envio mínimo (CONST IV)

- A consulta nunca leva o complemento; com "mostrar só o bairro", também não leva o número. Não mude isso
  para "melhorar a precisão": o ajuste fino é o ponto marcado no mapa pelo Proprietário.

## Se o volume crescer

- Plano B sem custo de licença: instância própria do Photon ou do Nominatim na OCI (research R6), trocando
  `NOMINATIM_BASE_URL`.
