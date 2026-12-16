# Prompt: criar ou ajustar uma animação

> Troque `<NOME>` e a descrição, e envie junto com `00-estilo.md`.

Adicione a animação `<NOME>` (<descrição do movimento>) em `design/avatars-3d/kit/animations.py`. Ela precisa servir em
**qualquer** avatar do kit, então não pode depender de uma roupa ou de um cabelo.

## Como fazer

1. Se for uma pose do mapa, use o nome e o sentido que ela tem em `makeRig`, no
   `vendor/habblaud/client/src/art/character/render.ts`, e veja como o `renderer.js` da extensão `office-map` a usa.
2. Escreva uma função de `t` (0 a 1, em ciclo) que preenche a `Pose`:

```python
@clip("wait", 2.0)                       # nome e duração em segundos
def wait(p, t):
    breathe(p, t)
    p.head = rot(z=5 * wave(t)) @ p.head  # graus; x inclina para a frente, y para o lado, z gira
    p.hand("R", 0.3, -0.4, 1.1)           # distância do meio, frente (negativo), altura
    p.blink(t, 0.5)
```

   Você diz onde ficam mãos e pés; braço e perna se ajustam sozinhos e esticam se for preciso. Em `hand`, as posições
   acompanham o tronco. Para encostar num móvel, use `Limb(..., follow=False)`, que fixa no mundo.
3. Versão sentada: comece por `seated(p, t)` e dê o sufixo `_seated` se também existir em pé.
4. Objeto na mão: crie em `pieces/props.py`, preso a `hold.R` ou `hold.L`, e inclua em `HOLDS`, no `runtime/avatar.js`.
5. Gere o kit e a página de teste e siga a parte de animação do `03-revisao.md`.

## Medidas

| O quê | Altura |
| --- | --- |
| Assento da cadeira / sofá | 0,8 / 0,9 |
| Tampo da mesa / topo do teclado | 1,3 / 1,38 |
| Boca, em pé / ombro, em pé | 1,5 / 1,17 |

## Regras

- O começo e o fim precisam ser iguais: use `wave` com ciclos inteiros e `bump` que volta a zero.
- A cabeça é larga (0,86 para cada lado com gorro). Mão erguida precisa abrir para o lado, com `x` perto de 1.
- Quem move a pessoa pela sala é o mapa. A animação fica no lugar.
- Na caminhada, o pé no chão recua na velocidade do mapa (`WALK_SPEED`). Se mudar a duração, o alcance muda junto.
- Saia: `p.cloth` diz quantos graus a frente levanta.
- Movimento pequeno e contínuo. O mapa mostra muitas pessoas ao mesmo tempo, e exagero cansa.
- Uma animação curta, com piscada em momento diferente das outras, evita que todos pareçam sincronizados.
