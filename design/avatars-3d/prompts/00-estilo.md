# Prompt: estilo dos avatares 3D

> Inclua este texto em todo pedido de modelo. A imagem de exemplo é `larissa/front.png`.

Você vai modelar no Blender, por script Python, a versão 3D de um avatar do Mini Office. O resultado deve parecer um
**bonequinho de vinil (toy art)**: formas cheias, lisas e arredondadas, poucos detalhes, cores chapadas do app. Não é
voxel, não é realista e não tem contorno preto.

## Escala e eixos

- 1 pixel da sprite = 0,1 unidade. Sola do pé em `z = 0`.
- Altura: `z = (31 - linha) * 0,1`. Lateral: `x = (coluna - 12) * 0,1`. A sprite tem 24 x 34 pixels.
- O personagem olha para `-Y`. A mão direita dele fica em `-X` (à esquerda de quem vê de frente).

## Proporções (chibi)

| Parte | Medida |
| --- | --- |
| Cabeça | centro `z 1,80`; raios `0,67 x 0,60 x 0,50`; superelipsoide de potência 2,4 |
| Olhos | `x ±0,25`, `z 1,72`; ovais em pé de `0,058 x 0,115` (raios), com um brilho branco no alto, à esquerda de quem vê |
| Nariz / boca | `z 1,64`, bolinha da cor da pele / `z 1,50`, oval deitada |
| Bochechas | `x ±0,385`, `z 1,555`; ovais rosadas rentes à pele |
| Tronco | `z 0,66` a `1,34`; raio de cerca de `0,42 x 0,31`; seção levemente quadrada (potência 2,5) |
| Braços | soltos ao lado do corpo, levemente abertos; mão em bola com polegar em `z 0,77` |
| Pernas | `x ±0,215`; curtas, raio de cerca de `0,13` |
| Sapatos | `z 0` a `0,25`; bico arredondado para a frente e sola mais escura |

A cabeça com o cabelo ocupa quase metade da altura. Essa proporção é o que deixa o avatar reconhecível.

## Cores

- Use exatamente os hex do `look.json`. View transform **Standard** (o AgX, padrão do Blender, desbota as cores).
- Cada material é um **papel** (`skin`, `hair`, `topDark`), não uma cor. A regra de cada papel fica em
  `kit/palette.json` e vale para o Blender e para o app. Tom derivado novo é uma linha nova ali.
- Uma cor por material, sem textura de imagem. Relevo (tricô, pregas, pompom) é geometria.
- Pele escura (luminância abaixo de 0,38): a sprite troca os olhos por um tom claro (`#ece8f2`) com a íris na cor de
  `eyes`. Siga a sprite para os olhos não sumirem no rosto.

## Acabamento: volume sem sombra

Não use luzes. Cada superfície clareia ou escurece **só pela direção para onde aponta**, e nenhuma peça projeta sombra
em outra:

```
d     = dot(normal no espaço da câmera, normalize(-0.45, 0.64, 0.62))   // x direita, y cima, z para quem vê
t     = smoothstep(-0.5, 1.0, d)
saída = cor_linear * mix(0.42, 1.12, t)
```

No Blender é um material Emission, e lá o `z` da câmera aponta para dentro da tela, por isso o sinal trocado em
`LIGHT_DIR`. O `kit/colors.py` já faz isso. Como a direção acompanha a câmera, o tom é o mesmo de
qualquer ângulo.

O `.glb` **não** leva esse acabamento: sai com material comum, só com a cor. No app, quem aplica a fórmula é o
`runtime/avatar.js`. Se mudar num lado, mude no outro.

Fundo liso `rgb(0.62, 0.72, 0.78)` linear e câmera ortográfica (`ortho_scale 3.4`).
