# Prompt: modelar uma peça nova

> Todas as opções atuais do editor já existem. Use este prompt quando o app ganhar uma opção nova ou para refazer uma
> peça. Troque `<CAMPO>` e `<VALOR>` (por exemplo `hairStyle` e `braids`) e envie junto com `00-estilo.md`.

Adicione a peça `<CAMPO> = <VALOR>` ao kit em `design/avatars-3d/kit/pieces/`.

## Como fazer

1. Gere a sprite de um avatar com essa peça (`sprite_reference.js`) e olhe as quatro vistas. O desenho original está em
   `vendor/habblaud/client/src/art/character/` (`hair.ts` para cabelos, `render.ts` para o resto).
2. Converta pixels em unidades com a fórmula do `00-estilo.md` e escreva **uma função** no arquivo do tipo da peça:

```python
@piece("accessory", "headphones")
def headphones():
    """Uma frase sobre o que é."""
    blob("cup.L", centro, raios, "accessory", rigid("head"), 300)
```

   O `@piece` já registra: nenhum outro arquivo muda. A peça não pode depender de qual outra peça está em uso.
3. Monte com as formas do `geometry.py`. Todas recebem o papel da cor, a ligação com o esqueleto e o limite de triângulos:

| Função | Serve para |
| --- | --- |
| `hair_shell` | cabelos: casca em volta da cabeça, recortada por `edge(ângulo)`; `extra` funde mechas e cachos nela |
| `horn`, `ball` + `clay` | mechas pontudas e bolas fundidas numa superfície macia |
| `head_band` | camada rente à pele: raspado, barba |
| `on_torso`, `wrap` | pano sobre o peito (gravata, bolso) e em volta do tronco, aberto na frente (jaqueta, gola) |
| `loop_tube` | arame: armação de óculos, arco do fone, cordão |
| `lathe` | peças em volta do corpo, por perfil `(z, raio x, raio y)` |
| `tube` | membros e mechas, com pontas redondas |
| `blob` | volumes soltos: coque, concha do fone |
| `on_face` | o que fica colado no rosto e acompanha a curva |

4. Escolha a ligação com o esqueleto (`rig.py`):

| Ligação | Para |
| --- | --- |
| `rigid("head")` | cabelo, chapéu, óculos, barba |
| `rigid("arm.L")` | manga curta |
| `limb("arm", "L")`, `limb("leg", "L")` | braço, manga longa, perna, calça: dobra no cotovelo ou no joelho |
| `torso` | camiseta, casaco |
| `skirt` | saia: a frente levanta ao sentar |

5. Gere o kit, a página de teste e os avatares prontos. Veja a peça **em todas as animações** e confirme que Larissa e
   Marcelinho não mudaram. Atualize a tabela de peças do `README.md`.

## Regras que evitam defeito

- **Cada peça traz a parte do corpo que ela mostra:** camiseta traz os braços nus, saia traz as pernas nuas, calça não
  traz perna. Manga longa não leva braço por baixo, para a pele não furar o tecido quando dobra.
- **Roupa sobre roupa:** a peça de baixo entra por dentro da de cima, com a mesma potência de seção. A barra da parte de
  cima tem raio `0,425 x 0,315` em `z 0,68`: a parte de baixo precisa ser menor que isso dali para cima.
- **Tecido tem espessura:** dobre a borda para dentro no perfil. Nunca deixe uma casca aberta aparecendo.
- **Cabelo:** barra reta em `z` constante, ou a inclinação leve vira degrau. Transições do recorte com pelo menos 14°.
- **Largura da cabeça:** modele na cabeça original (`HEAD_S`). No fim, `narrow_head` estreita para 88% da largura tudo o
  que está preso à cabeça (`HEAD_WIDTH`, em `kit/geometry.py`). As medidas do `fit.json` já são as finais.
- **Uma peça sobre a outra:** teste a peça nova com todas as que encostam nela. Se uma enterrar a outra, resolva no
  `kit/fit.json` (`squash` aperta o cabelo, `shift` muda um objeto de lugar). Não crie versão da peça para cada caso.
- **Punho:** prenda à mão (`hand.L`), não ao antebraço, que estica e engole a mão.
- **Cabelo comprido:** abaixo do queixo, divida o peso com o tronco (`hanging`), para as pontas não atravessarem as costas.
- **Pregas e tricô:** use `wave` no `lathe`, com pelo menos 6 pontos por onda.
- **Articulação:** ponha anéis perto do cotovelo (`z 0,98`) e do joelho (`z 0,37`), ou a dobra quebra.
- **Peso:** até 4.500 triângulos por peça.
- Nomes dos objetos em inglês, com `.L` / `.R` nos pares.

## O que cada peça precisa mostrar

**Cabelos**

- `short`: cobre o topo e a nuca, franja curta, orelhas livres.
- `buzz`: camada rente à cabeça, na cor da pele misturada com 42% da cor do cabelo.
- `spiky`: curto, com pontas para cima.
- `side_part`: curto, repartido de lado, com o risco visível.
- `curly`: curto, com superfície de cachos.
- `afro`: volume redondo, bem maior que a cabeça, com textura.
- `bob`: reto até o queixo, franja inclinada.
- `long`: como o bob, mas desce até os ombros e cobre as costas.
- `ponytail`: puxado para trás, com o rabo caindo do alto da nuca.
- `bun`: puxado para cima, com coque no topo.
- `pigtails`: risco no meio e duas mechas nas laterais.
- `mohawk`: faixa alta no centro, lados raspados como no `buzz`.
- `bald`: sem cabelo; só a sombra raspada na nuca e nos lados.
- `wavy`: até perto dos ombros, com ondas largas e textura.
- `saiyan`: pontas grandes para cima e para os lados, muito acima da cabeça.

**Parte de cima** (`top` é a cor principal, `topAccent` a do detalhe)

- `tshirt`: manga curta e quadradinho no peito, do lado direito do personagem.
- `hoodie`: capuz caído nas costas, dois cordões, bolso na frente.
- `shirt_tie`: colarinho e gravata na cor do detalhe.
- `sweater`: faixa horizontal na cor do detalhe no peito e nas costas.
- `jacket`: aberta na frente, com a blusa na cor do detalhe aparecendo no meio.
- `blouse`: gola clara aberta e botão.
- `polo`: gola e botões na cor do detalhe.

Confira o comprimento da manga na sprite.

**Parte de baixo**: `pants` até o sapato; `shorts` até o joelho; `skirt` aberta, com pregas.

**Acessórios** (na cor `accessoryColor`)

- `glasses`: armação fina na altura dos olhos, sem esconder os olhos.
- `sunglasses`: lentes escuras, cobrindo os olhos.
- `headphones`: arco por cima do cabelo e conchas nas orelhas.
- `cap`: copa e aba para a frente.
- `beanie`: barra canelada e pompom.
- `earrings`: bolinha em cada orelha, abaixo do cabelo.
- `bow`: laço no alto da cabeça, do lado esquerdo do personagem.

O app não permite `cap` nem `beanie` com `afro`, `bun`, `mohawk`, `pigtails` ou `saiyan`, nem `bow` com `bald` ou
`buzz`. Não precisa tratar essas combinações.

**Barba** (na cor do cabelo, rente ao rosto)

- `stubble`: só uma mancha leve, 30% da cor do cabelo sobre a pele.
- `beard`: contorna o queixo e sobe até o cabelo, com a boca visível.
- `mustache`: acima da boca.
- `goatee`: só no queixo.
