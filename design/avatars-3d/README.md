# Avatares 3D do Mini Office

Um kit modular: um esqueleto, peças que se combinam e animações que servem em qualquer combinação. O app não precisa de
um arquivo por pessoa: carrega `dist/kit.glb` uma vez e monta cada avatar a partir da aparência que já salva.

| Caminho | O que é |
| --- | --- |
| `dist/kit.glb` | O que o app usa: esqueleto, todas as peças e todas as animações |
| `runtime/avatar.js` | Monta, pinta e anima um avatar no three.js |
| `preview/index.html` | Página de teste: abra no navegador para ver as animações e trocar peças e cores |
| `kit/pieces/` | As peças, um arquivo por tipo (`hair.py`, `beards.py`, `tops.py`, `bottoms.py`, `accessories.py`, `body.py`, `props.py`) |
| `kit/rig.py` | Esqueleto e como cada peça se prende a ele |
| `kit/animations.py` | As animações |
| `kit/palette.json` | Regras de cor, usadas pelo Blender e pelo app |
| `kit/fit.json` | Como uma peça abre espaço para outra, também usado pelos dois |
| `kit/geometry.py`, `colors.py`, `scene.py` | Formas, acabamento, cena e exportação |
| `<avatar>/` | `look.json` (aparência), `.blend` e `.glb` animados, renders e a sprite de referência |
| `prompts/` | Prompts para uma AI continuar o trabalho no mesmo padrão |

## Gerar

Na raiz do repositório:

```sh
blender --background --python-exit-code 1 --python design/avatars-3d/build_kit.py
blender --background --python-exit-code 1 --python design/avatars-3d/build_avatar.py -- larissa
node design/avatars-3d/sprite_reference.js design/avatars-3d/larissa/reference.png design/avatars-3d/larissa/look.json
NODE_PATH=<pasta node_modules com three 0.187> node design/avatars-3d/preview/build.mjs
```

Os scripts **regravam** os arquivos. Ajuste feito à mão no `.blend` se perde: leve a mudança para o código ou salve com
outro nome.

## Qual prompt usar

1. [`00-estilo.md`](prompts/00-estilo.md): regras visuais. Vai junto com qualquer um dos outros.
2. [`01-novo-avatar.md`](prompts/01-novo-avatar.md): criar um personagem.
3. [`02-nova-peca.md`](prompts/02-nova-peca.md): modelar um cabelo, roupa ou acessório.
4. [`03-revisao.md`](prompts/03-revisao.md): conferir antes de entregar.
5. [`04-animacao.md`](prompts/04-animacao.md): criar ou ajustar uma animação.

## Peças

Todas as opções do editor de avatares do app estão no kit:

| Peça | Opções |
| --- | --- |
| `hairStyle` | short, buzz, spiky, side_part, curly, afro, bob, long, ponytail, bun, pigtails, mohawk, bald, wavy, saiyan |
| `topStyle` | tshirt, hoodie, shirt_tie, sweater, jacket, blouse, polo |
| `bottomStyle` | pants, shorts, skirt |
| `accessory` | none, glasses, sunglasses, headphones, cap, beanie, earrings, bow |
| `facialHair` | none, stubble, beard, mustache, goatee |

Quando duas peças disputam o mesmo lugar (gorro em cabelo espetado, fone em black power, barba e boca), quem resolve é o
`kit/fit.json`: o cabelo cede ao acessório e alguns objetos mudam de posição.

Se o editor do app ganhar uma opção nova, `kit.missing(look)` avisa que ela falta no kit. Até ela existir, o
mapa mostra a pessoa sem aquela peça.

## No mapa de escritórios

A extensão `office-map` (repositório `mini-office-extensions`) usa o kit desde a versão 3.0.0. Ela tem uma **cópia** de
`dist/kit.glb` e `runtime/avatar.js` em `office-map/avatars/`. Depois de mudar uma peça ou o runtime:

```sh
cp design/avatars-3d/dist/kit.glb design/avatars-3d/runtime/avatar.js ../mini-office-extensions/office-map/avatars/
```

Se o `avatar.js` passar a usar algo novo do three.js, inclua em `office-map/vendor/three-entry.js` e gere o pacote de novo
(o `README.md` daquela pasta explica).

O que o mapa espera do kit:

- **Escala:** 1 unidade do kit = 10 do mundo do mapa. O avatar olha para `+z`.
- **Nomes:** cada animação tem o nome da pose do mapa. As versões sentadas de `raise_hand` e `drink` terminam em `_seated`.
- **Andar:** feita para 42 unidades do mundo por segundo. Se a velocidade do mapa mudar, passe
  `play('walk', { speed: nova / 42 })`, ou o pé desliza.
- **Assentos:** na cadeira, 7,5 unidades à frente de `seatY`; no sofá, 4 à frente e 1 para cima.
- **Luz:** o acabamento ignora as luzes da cena. O mapa usa `tint()` à noite e `fade()` para entrar e sair.

Cada avatar tem de 9 a 17 mil triângulos e é desenhado de uma vez só (mais uma quando segura a caneca). Num Mac com
Apple Silicon, 60 pessoas animadas levaram 3,2 ms por quadro. Para medir em outra máquina, abra
`preview/index.html#crowd=60` e veja o resultado no console.
