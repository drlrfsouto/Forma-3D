# Suporte de mesa para hub USB — primeira versão

Dimensões informadas pelo usuário: hub 111,2 × 33,2 × 21,3 mm; borda do tampo 27,5 mm.

O projeto põe o hub **sobre o tampo**, em bandeja de ajuste deslizante com folga nominal de 0,65 mm por lado (cavidade 112,5 × 34,5 mm). As extremidades curtas permanecem abertas para o RJ45 à esquerda e a saída do cabo USB à direita; confira a orientação no seu hub antes de colar os batentes.

## Fixação no tampo
A borda é presa pela face lateral com dois parafusos de pressão M5 × 40 mm e porcas M5 (ferragens não incluídas). A sapata superior repousa no tampo, portanto o conceito não requer espaço livre por baixo. Não aperte em excesso: proteja o laminado com pequenas almofadas de borracha nos pontos de contato. Verifique que a saia do grampo, de aproximadamente 31,5 mm abaixo do tampo, não colida com saia/estrutura da mesa.

## Arquivos
- `01-bandeja-cabecote-hub.stl` — base e cercas laterais / batentes; corpos separados dentro do STL, colar após confirmar a orientação.
- `02-mordaca-borda-mesa.stl` — mandíbula lateral furada para dois M5.
- `suporte-hub-usb-montagem-preview.stl` — preview de conjunto; não é o arquivo de fatiamento preferencial.
- Projeto paramétrico-fonte: `projects/build-usb-hub-desk-holder.mjs`.

Antes de imprimir em definitivo, confira o encaixe do hub, posição dos portos e espessura medida da mesa com um protótipo rápido. As dimensões fornecidas não incluem tolerâncias do invólucro e podem variar; o ajuste é propositalmente deslizante, não prensado.
